// test_gps_uart.c — Host-side test for the GPS code's NMEA parsing and RX
// framing, run against the REAL production files (not a copy of their
// logic) — unmodified from what ships in the Flipper build: the shared
// logic in core/gps_uart.c, through its Flipper side,
// flipper/gps_uart_flipper.c. The Flipper side calls the real Flipper SDK
// directly (furi_hal_serial_*, furi_mutex_*, furi_stream_buffer_*, ...);
// this test compiles it against tests/shims/ (a minimal Furi-core +
// furi_hal shim, plus a fake USART1 peripheral in furi_hal_mock.c that
// lets us inject bytes as if they'd arrived from the ISR).
//
// Coverage: every NMEA sentence type gps_uart_parse_line() dispatches on
// (RMC, GGA, GSA, GLL, PUBX 00), the RX-buffer-full and NMEA-watchdog reinit
// paths, hot start, port open/close + sleep, and malformed input.
//
// Build: ./run_tests.sh (or see that script for the raw gcc invocation).

#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "core/biomap_types.h"
#include "flipper/gps_uart_flipper.h"
#include "furi_hal.h"

// minmea.c defines its own static timegm(), which clashes with the
// libc-declared one when compiled standalone on a host toolchain — same
// workaround test_firmware.c uses: rename it away before pulling the
// implementation in textually (so core/gps_uart.c can link against real
// minmea_parse_* without a separate, conflicting minmea.c translation unit).
#include "minmea.h"
#define timegm mock_timegm
#include "minmea.c"

// Declared in tests/shims/furi.h; lets watchdog/timeout logic be exercised
// without a real clock.
extern _Atomic uint32_t furi_test_tick;
_Atomic uint32_t furi_test_tick = 1;
_Atomic uint32_t furi_test_delay_ms_total = 0;

// ── Fixtures ─────────────────────────────────────────────────────────────
// Every checksum below was verified against minmea_checksum() before use
// (see the GGA note) — hand-computed NMEA checksums are exactly how the
// test_firmware.c fixture ended up wrong in the first place.

// Coordinates verified against minmea by test_firmware.c's test_nmea_parsing
// (5133.34438 N -> 51.5557397, 00004.28757 W -> -0.0714595), but that test
// calls minmea_parse_gga() directly and never validates the checksum field.
// gps_uart_parse_line()'s dispatch goes through minmea_sentence_id(), which
// does check it — test_firmware.c's "*50" is actually invalid (XOR is 6C).
// Caught here because this test drives the real dispatch path, not just
// the parser.
static const char* GGA_LINE =
    "$GNGGA,203337.00,5133.34438,N,00004.28757,W,1,16,0.9,123.4,M,45.6,M,,*6C\r\n";

// Documented worked example from minmea.c itself.
static const char* RMC_LINE =
    "$GPRMC,081836,A,3751.65,S,14507.36,E,000.0,360.0,130998,011.3,E*62\r\n";

// The receiver's own estimate after losing the satellites (GGA quality 6,
// RMC status A with mode E), ~60 m from GGA_LINE — must not count as a fix
// or move the position. Checksums computed by script, not by hand.
static const char* GGA_ESTIMATED_LINE =
    "$GNGGA,203338.00,5133.40000,N,00004.30000,W,6,16,0.9,123.4,M,45.6,M,,*64\r\n";
static const char* RMC_ESTIMATED_LINE =
    "$GNRMC,203338.00,A,5133.40000,N,00004.30000,W,0.500,90.0,250926,,,E,V*14\r\n";

// Near-still: speed reported, course left empty (course freezing).
static const char* RMC_NO_COURSE_LINE =
    "$GNRMC,203339.00,A,5133.34438,N,00004.28757,W,0.050,,250926,,,A,V*06\r\n";

// Documented worked example from minmea.c ($GNGSA variant, SystemID=1/GPS
// appended). 4 satellites (10,13,15,20), fix_type=3 (3D), pdop=2.5,
// hdop=2.0, vdop=1.5 — all GPS numbers (1-32), so no SBAS.
static const char* GSA_LINE =
    "$GNGSA,A,3,10,13,15,20,,,,,,,,,2.5,2.0,1.5,1*35\r\n";

// Same shape as GSA_LINE with sats[0]=33 — an SBAS satellite, as the M10Q
// numbers them at its NMEA 4.11 strict defaults (SystemID 1, 33-64).
static const char* GSA_SBAS_LINE =
    "$GNGSA,A,3,33,13,15,20,,,,,,,,,2.5,2.0,1.5,1*34\r\n";

// Other constellations' GSAs reusing the same numbers: BeiDou (SystemID 4)
// 33 and 10, QZSS (5) 10. Neither is SBAS.
static const char* GSA_BEIDOU_LINE =
    "$GNGSA,A,3,33,10,,,,,,,,,,,2.5,2.0,1.5,4*34\r\n";
static const char* GSA_QZSS_LINE =
    "$GNGSA,A,3,10,,,,,,,,,,,,2.5,2.0,1.5,5*35\r\n";

// Three RMCs one second apart, for the whole-second SBAS window.
static const char* RMC_SECOND_40_LINE =
    "$GNRMC,203340.00,A,5133.34438,N,00004.28757,W,0.500,90.0,250926,,,A,V*1F\r\n";
static const char* RMC_SECOND_41_LINE =
    "$GNRMC,203341.00,A,5133.34438,N,00004.28757,W,0.500,90.0,250926,,,A,V*1E\r\n";
static const char* RMC_SECOND_42_LINE =
    "$GNRMC,203342.00,A,5133.34438,N,00004.28757,W,0.500,90.0,250926,,,A,V*1D\r\n";

// Documented worked example from minmea.c, status='A' (valid) — GLL only
// updates position when status is DATA_VALID.
static const char* GLL_VALID_LINE =
    "$GPGLL,3723.2475,N,12158.3416,W,161229.487,A,A*41\r\n";

// Same fixture with status='V' (void) — must NOT update position.
static const char* GLL_INVALID_LINE =
    "$GPGLL,3723.2475,N,12158.3416,W,161229.487,V,A*56\r\n";

// USART1 is held from gps_uart_port_open() (main()) to gps_uart_port_close();
// a GPS session borrows it and never releases it.
static void test_alloc_lifecycle(void) {
    printf("Running test_alloc_lifecycle...\n");
    FuriMessageQueue queue = {0};
    assert(furi_hal_mock_acquire_count() == 1);

    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(gps_uart_is_ready(g));
    assert(furi_hal_mock_acquire_count() == 1);

    // Before any sentence, every reading says "unknown".
    GpsStatus st = gps_uart_get_status(g);
    assert(isnan(st.latitude) && isnan(st.longitude) && isnan(st.speed) && isnan(st.course));
    assert(st.hdop == 99.9f && st.hacc == 99.9f && st.pdop == 99.9f);
    assert(st.fix_type == 1 && st.fix_quality == 0 && st.satellites_tracked == 0);
    assert(!st.fix_valid && !st.sbas_active && !gps_status_has_fix(&st));
    assert(gps_uart_get_nmea_fail_count(g) == 0 && gps_uart_get_reinit_count(g) == 0);

    gps_uart_free(g);
    assert(furi_hal_mock_acquire_count() == 1); // still held — releasing lets the line float
    printf("  -> Pass\n");
}

// Port not open (acquire failed at app start): a session gets a GpsUart that
// is never ready rather than crashing.
static void test_alloc_without_port(void) {
    printf("Running test_alloc_without_port...\n");
    gps_uart_port_close();
    assert(furi_hal_mock_acquire_count() == 0);

    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(!gps_uart_is_ready(g));
    gps_uart_free(g);
    assert(furi_hal_mock_acquire_count() == 0);

    gps_uart_port_open();
    assert(furi_hal_mock_acquire_count() == 1);
    printf("  -> Pass\n");
}

// While asleep (gps_uart_sleep()) the held port counts what the module sends —
// the on-hardware proof that it stayed asleep. Bytes arriving during a session
// go to the NMEA parser, not the count.
static void test_idle_bytes_counted(void) {
    printf("Running test_idle_bytes_counted...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    gps_uart_free(g);
    gps_uart_sleep();
    assert(gps_uart_get_idle_rx_count() == 0);

    furi_test_tick += 1000; // past the settle window (see the next test)
    furi_hal_mock_feed_string("$GN");
    assert(gps_uart_get_idle_rx_count() == 3);

    g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    furi_hal_mock_feed_string("$GN");
    assert(gps_uart_get_idle_rx_count() == 3);
    gps_uart_free(g);
    gps_uart_sleep();
    assert(gps_uart_get_idle_rx_count() == 0); // reset for the new idle stretch
    printf("  -> Pass\n");
}

// Stray bytes in the first second after a sleep command are leftovers from
// going to sleep (hardware: exactly 9 every sleep), so they don't count.
// Anything after that does.
static void test_idle_count_ignores_settle_window(void) {
    printf("Running test_idle_count_ignores_settle_window...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    gps_uart_free(g);
    gps_uart_sleep();

    furi_hal_mock_feed_string("123456789");
    furi_test_tick += 999;
    furi_hal_mock_feed_string("x");
    assert(gps_uart_get_idle_rx_count() == 0);

    furi_test_tick += 1;
    furi_hal_mock_feed_string("x");
    assert(gps_uart_get_idle_rx_count() == 1);
    printf("  -> Pass\n");
}

// gps_uart_configure() sends its UBX-CFG packets (rate, NMEA output rates,
// dynamic model, Super-S, AssistNow) and waits for each one's
// UBX-ACK-ACK/NAK. This mock never feeds any bytes back during that
// window (furi_hal_serial_tx() is a no-op — see furi_hal_mock.c), so every
// packet times out waiting for a reply that never arrives (logged via
// FURI_LOG_W, which never prints under this host harness — see furi.h). This
// proves the failure path is bounded and doesn't hang or crash the host
// test's fake clock (tests/shims/furi.h's furi_get_tick() never advances
// on its own) — the exact risk a wall-clock-deadline design would have
// hit — and that a fully-unanswered configure() still leaves the module
// usable rather than failing alloc() outright. The ACK-received path is
// covered by test_cfg_ack_reply_checked().
static void test_cfg_ack_timeout_is_bounded(void) {
    printf("Running test_cfg_ack_timeout_is_bounded...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(gps_uart_is_ready(g)); // config failures are logged, not fatal

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_gga_updates_status(void) {
    printf("Running test_gga_updates_status...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(GGA_LINE);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  lat=%.7f lon=%.7f hdop=%.2f fix_quality=%d\n",
           s.latitude, s.longitude, (double)s.hdop, s.fix_quality);
    assert(fabs(s.latitude - 51.5557397) < 1e-6);
    assert(fabs(s.longitude - (-0.0714595)) < 1e-6);
    assert(fabs((double)s.hdop - 0.9) < 1e-3);
    assert(s.fix_quality == 1);
    assert(queue.put_count >= 1); // UART event was posted to the app queue

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_rmc_updates_status(void) {
    printf("Running test_rmc_updates_status...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(RMC_LINE);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  lat=%.7f lon=%.7f speed=%.1f course=%.1f fix_valid=%d\n",
           s.latitude, s.longitude, (double)s.speed, (double)s.course, s.fix_valid);
    assert(s.fix_valid == true);
    assert(fabs(s.latitude - (-37.860833)) < 1e-4);   // 3751.65 S
    assert(fabs(s.longitude - 145.122667) < 1e-4);    // 14507.36 E
    assert(fabs((double)s.course - 360.0) < 1e-3);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_gsa_updates_status(void) {
    printf("Running test_gsa_updates_status...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(GSA_LINE);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  fix_type=%d hdop=%.2f pdop=%.2f sbas=%d\n",
           s.fix_type, (double)s.hdop, (double)s.pdop, s.sbas_active);
    assert(s.fix_type == 3);
    assert(fabs((double)s.hdop - 2.0) < 1e-3);
    assert(fabs((double)s.pdop - 2.5) < 1e-3);
    assert(s.sbas_active == false);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_gsa_sbas_detection(void) {
    printf("Running test_gsa_sbas_detection...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(GSA_SBAS_LINE);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  sbas_active=%d (SystemID 1, sats[0]=33)\n", s.sbas_active);
    assert(s.sbas_active == true);

    // The M10Q follows the GPS GSA with one per other constellation; those
    // must not switch the flag back off.
    furi_hal_mock_feed_string(GSA_BEIDOU_LINE);
    furi_hal_mock_feed_string(GSA_QZSS_LINE);
    gps_uart_process_rx(g);
    s = gps_uart_get_status(g);
    printf("  sbas_active=%d after BeiDou + QZSS GSAs\n", s.sbas_active);
    assert(s.sbas_active == true);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// BeiDou also has a satellite 33; only SystemID 1 numbers 33-64 are SBAS.
static void test_gsa_beidou_33_is_not_sbas(void) {
    printf("Running test_gsa_beidou_33_is_not_sbas...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(GSA_BEIDOU_LINE);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  sbas_active=%d (SystemID 4, sats[0]=33)\n", s.sbas_active);
    assert(s.sbas_active == false);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// SBAS stays on for the rest of the second it was seen in and the next,
// then goes off once a whole second passes without it.
static void test_sbas_clears_after_a_second_without(void) {
    printf("Running test_sbas_clears_after_a_second_without...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(RMC_SECOND_40_LINE);
    furi_hal_mock_feed_string(GSA_SBAS_LINE);
    gps_uart_process_rx(g);
    assert(gps_uart_get_status(g).sbas_active == true);

    furi_hal_mock_feed_string(RMC_SECOND_41_LINE);
    gps_uart_process_rx(g);
    assert(gps_uart_get_status(g).sbas_active == true);
    furi_hal_mock_feed_string(GSA_LINE); // second 41: no SBAS
    gps_uart_process_rx(g);
    assert(gps_uart_get_status(g).sbas_active == true);

    furi_hal_mock_feed_string(RMC_SECOND_42_LINE);
    gps_uart_process_rx(g);
    GpsStatus s = gps_uart_get_status(g);
    printf("  sbas_active=%d after a whole second without SBAS\n", s.sbas_active);
    assert(s.sbas_active == false);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_gll_updates_when_valid(void) {
    printf("Running test_gll_updates_when_valid...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(GLL_VALID_LINE);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    double expect_lat = 37.0 + 23.2475 / 60.0;
    double expect_lon = -(121.0 + 58.3416 / 60.0);
    printf("  lat=%.6f lon=%.6f (expect %.6f, %.6f)\n", s.latitude, s.longitude, expect_lat, expect_lon);
    assert(fabs(s.latitude - expect_lat) < 1e-5);
    assert(fabs(s.longitude - expect_lon) < 1e-5);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_estimated_fix_ignored(void) {
    printf("Running test_estimated_fix_ignored...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(GGA_LINE);
    gps_uart_process_rx(g);
    GpsStatus before = gps_uart_get_status(g);
    assert(gps_status_has_fix(&before));

    furi_hal_mock_feed_string(GGA_ESTIMATED_LINE);
    furi_hal_mock_feed_string(RMC_ESTIMATED_LINE);
    gps_uart_process_rx(g);
    GpsStatus after = gps_uart_get_status(g);

    printf("  lat before=%.7f after=%.7f quality=%d fix_valid=%d\n",
           before.latitude, after.latitude, after.fix_quality, after.fix_valid);
    assert(after.fix_quality == 6);
    assert(after.fix_valid == false);
    assert(!gps_status_has_fix(&after));
    assert(fabs(after.latitude - before.latitude) < 1e-9);
    assert(fabs(after.longitude - before.longitude) < 1e-9);

    // Either sentence arriving first in a new epoch (GGA before RMC, or RMC
    // before GGA) must immediately clear gps_status_has_fix() without
    // waiting for the other sentence of the pair.
    furi_hal_mock_feed_string(RMC_LINE);
    furi_hal_mock_feed_string(GGA_LINE);
    gps_uart_process_rx(g);
    after = gps_uart_get_status(g);
    assert(after.fix_valid && gps_quality_is_gnss_fix(after.fix_quality));
    assert(gps_status_has_fix(&after));

    // GGA arrives first with a non-GNSS quality while RMC's fix_valid was true:
    furi_hal_mock_feed_string(GGA_ESTIMATED_LINE);
    gps_uart_process_rx(g);
    after = gps_uart_get_status(g);
    assert(after.fix_quality == 6 && !after.fix_valid && !gps_status_has_fix(&after));

    // Restore both, then RMC arrives first with a non-GNSS mode while GGA's
    // fix_quality was 1:
    furi_hal_mock_feed_string(RMC_LINE);
    furi_hal_mock_feed_string(GGA_LINE);
    gps_uart_process_rx(g);
    after = gps_uart_get_status(g);
    assert(gps_status_has_fix(&after));
    furi_hal_mock_feed_string(RMC_ESTIMATED_LINE);
    gps_uart_process_rx(g);
    after = gps_uart_get_status(g);
    assert(!after.fix_valid && !gps_quality_is_gnss_fix(after.fix_quality) && !gps_status_has_fix(&after));

    // Quality 1–5 (GPS, DGPS, PPS, RTK) are satellite fixes; 0 (none) and
    // 6 (estimated) are not.
    for(int q = 1; q <= 5; q++) assert(gps_quality_is_gnss_fix(q));
    assert(!gps_quality_is_gnss_fix(0));
    assert(!gps_quality_is_gnss_fix(6));

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_rmc_speed_without_course(void) {
    printf("Running test_rmc_speed_without_course...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(RMC_NO_COURSE_LINE);
    gps_uart_process_rx(g);
    GpsStatus s = gps_uart_get_status(g);

    printf("  speed=%.3f course=%f fix_valid=%d\n", (double)s.speed, (double)s.course, s.fix_valid);
    assert(s.fix_valid == true);
    assert(fabs((double)s.speed - 0.05) < 1e-4);
    assert(isnan(s.course));

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_gll_ignored_when_invalid(void) {
    printf("Running test_gll_ignored_when_invalid...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    // Establish a known-good position first via GGA, then feed a
    // void-status GLL and confirm it does NOT clobber it.
    furi_hal_mock_feed_string(GGA_LINE);
    gps_uart_process_rx(g);
    GpsStatus before = gps_uart_get_status(g);

    furi_hal_mock_feed_string(GLL_INVALID_LINE);
    gps_uart_process_rx(g);
    GpsStatus after = gps_uart_get_status(g);

    printf("  lat before=%.7f after=%.7f (GLL status=V must not overwrite)\n",
           before.latitude, after.latitude);
    assert(fabs(after.latitude - before.latitude) < 1e-9);
    assert(fabs(after.longitude - before.longitude) < 1e-9);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Bytes trickling in split across two ISR/process_rx cycles (the normal
// case on real hardware — process_rx drains whatever has arrived so far)
// must not be parsed until the terminating '\n' actually shows up.
static void test_split_line_buffering(void) {
    printf("Running test_split_line_buffering...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    size_t split = strlen(GGA_LINE) / 2;
    for(size_t i = 0; i < split; i++) furi_hal_mock_feed_byte((uint8_t)GGA_LINE[i]);
    gps_uart_process_rx(g);

    GpsStatus mid = gps_uart_get_status(g);
    assert(mid.fix_quality == 0); // nothing complete yet — line held in rx_buf

    for(size_t i = split; GGA_LINE[i]; i++) furi_hal_mock_feed_byte((uint8_t)GGA_LINE[i]);
    gps_uart_process_rx(g);

    GpsStatus done = gps_uart_get_status(g);
    assert(fabs(done.latitude - 51.5557397) < 1e-6);
    assert(done.fix_quality == 1);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// A run of bytes with no '\n' long enough to fill rx_buf (RX_LINE_BUF-1 =
// 1023 bytes) must trigger the "RX buffer full" reinit path in
// gps_uart_process_rx() — observed indirectly via TX activity, since
// reinit re-runs the full module configure() sequence.
static void test_rx_buffer_overflow_reconfigures(void) {
    printf("Running test_rx_buffer_overflow_reconfigures...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    furi_hal_mock_reset_tx_count();

    for(int i = 0; i < 1023; i++) furi_hal_mock_feed_byte('A');
    for(int i = 0; i < 8 && furi_hal_mock_tx_count() == 0; i++) {
        gps_uart_process_rx(g);
    }

    int tx_after_overflow = furi_hal_mock_tx_count();
    printf("  tx_count after 1023 bytes with no newline (chunked drains) = %d\n",
           tx_after_overflow);
    assert(tx_after_overflow > 0); // configure() re-ran
    assert(gps_uart_get_reinit_count(g) == 1); // real, measured — not just TX activity

    // Confirm the reinit left it in a working state, not just "did something".
    furi_hal_mock_feed_string(GGA_LINE);
    gps_uart_process_rx(g);
    GpsStatus s = gps_uart_get_status(g);
    assert(fabs(s.latitude - 51.5557397) < 1e-6);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// ── GPS chip ID capture (ubx_poll_chip_id()) ─────────────────
// gps_uart_get_chip_id()'s cache AND the "have we tried" gate
// (g_chip_id_poll_attempted) are both file-scope statics with no reset
// hook — deliberately: production behaviour is that the poll is attempted
// at MOST ONCE per process lifetime, success or failure, never retried on
// a later reinit (see ubx_poll_chip_id()'s doc comment for why — it used
// to retry on every RX-buffer-full/NMEA-watchdog reinit, which could
// block the main thread for seconds on a module that never answers
// cleanly). That one-shot-ever behaviour is exactly what this test needs
// to prove — which also means it's not just this function's own two
// phases that must stay ordered: ANY gps_uart_alloc() call anywhere in
// this binary, in ANY test, spends the one lifetime attempt. This test
// MUST run first in main(), before every other test that (like almost
// all of them) calls gps_uart_alloc() without arming a chip-id response —
// see the comment at its call site in main().
//
// The exact bytes here are ubx_poll_uniqid[] (the poll gps_uart.c actually
// sends) and hand-verified UBX-SEC-UNIQID response frames — class 0x27 id
// 0x03, 10-byte payload (version=0x02, reserved[3], then a 6-byte
// uniqueId), Fletcher-8 checksum computed the same way ubx_calc_checksum()
// does. furi_hal_mock_arm_response_for_tx() matches on the poll's exact
// bytes rather than "whichever TX comes next", since gps_uart_alloc() has
// already sent several unrelated packets (wake byte, baud switch, CFG-
// VALSET x5) by the time the poll itself goes out.
static const uint8_t k_uniqid_poll[] = {0xB5, 0x62, 0x27, 0x03, 0x00, 0x00, 0x2A, 0xA5};

static void test_chipid_capture(void) {
    printf("Running test_chipid_capture...\n");

    // Phase 1: the overall poll attempt FAILS — this is the scenario the
    // fix actually matters for. A corrupted response is queued for
    // attempt 1 (must be rejected); attempt 2 gets nothing armed and
    // times out on its own (bounded by iteration count, not wall clock —
    // see test_cfg_ack_timeout_is_bounded for the same property exercised
    // directly). Deliberately NOT testing "corrupted then a valid retry
    // succeeds" here: that scenario's overall outcome is success, and a
    // reverted, pre-fix version of ubx_poll_chip_id() (guarded only by
    // "stop once found") behaves IDENTICALLY to the fixed version whenever
    // the very first alloc's attempt happens to succeed — checked this by
    // literally reverting the fix in a scratch copy and confirming a
    // success-first test still passed. Only a FAILED first attempt can
    // tell the two behaviours apart, which is exactly what phase 2 below
    // does. (Checksum-rejection itself is unchanged code, already covered
    // by this phase, and the corrupted-then-valid-succeeds parse path is
    // unchanged from before this fix and was verified separately, both by
    // an earlier version of this test and on real hardware.)
    // Phase 2: Within the SAME session, a mid-session reinit (e.g.
    // RX-buffer-full or the 5 s NMEA watchdog) must NOT retry the poll just
    // because phase 1's attempt failed. A valid response is queued for the
    // same trigger; if the old "stop once found" guard were still in place,
    // this reinit WOULD poll again and succeed. It must not: chip_id staying
    // empty across a mid-session reinit is only possible if the poll never
    // fired on reinit.
    //
    // Phase 3: A NEW session (gps_uart_alloc() after the user backed out to
    // the menu and powered the GPS on) DOES get a fresh shot if no previous
    // session captured the chip ID yet, and once captured it is cached for
    // the rest of the app run without re-polling.
    GpsUart* g;
    {
        static const uint8_t corrupted_response[] = {
            0xB5, 0x62, 0x27, 0x03, 0x0A, 0x00,             // header, len=10
            0x02, 0x00, 0x00, 0x00,                          // version, reserved
            0x11, 0x22, 0x33, 0x44, 0x55, 0x66,              // uniqueId
            0x9B, 0x8E,                                      // checksum: should be 9B 8D
        };
        static const uint8_t valid_response[] = {
            0xB5, 0x62, 0x27, 0x03, 0x0A, 0x00,             // header, len=10
            0x02, 0x00, 0x00, 0x00,                          // version, reserved
            0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF,              // uniqueId
            0x31, 0x1A,                                      // valid checksum
        };
        FuriMessageQueue queue = {0};
        furi_hal_mock_arm_response_for_tx(
            k_uniqid_poll, sizeof(k_uniqid_poll),
            corrupted_response, sizeof(corrupted_response));
        g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
        assert(g != NULL);

        printf("  phase 1: chip_id after corrupted response + timed-out retry = \"%s\" (expect empty)\n",
               gps_uart_get_chip_id(g));
        assert(gps_uart_get_chip_id(g)[0] == '\0');

        // Phase 2: trigger a mid-session NMEA-watchdog reinit on `g` with a
        // valid response armed — must NOT re-poll mid-session.
        furi_hal_mock_arm_response_for_tx(
            k_uniqid_poll, sizeof(k_uniqid_poll),
            valid_response, sizeof(valid_response));
        furi_test_advance_tick(5001);
        gps_uart_process_rx(g);
        assert(gps_uart_get_reinit_count(g) == 1);
        printf("  phase 2: chip_id after mid-session reinit = \"%s\" (expect still empty)\n",
               gps_uart_get_chip_id(g));
        assert(gps_uart_get_chip_id(g)[0] == '\0');
        assert(furi_hal_mock_tx_responses_pending() == 1); // poll was never sent on reinit
        gps_uart_free(g);

        // Phase 3: a fresh session DOES try again and captures the chip ID;
        // once captured, subsequent sessions keep it without polling again.
        g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
        assert(g != NULL);
        printf("  phase 3: chip_id on fresh session = \"%s\" (expect \"baker mute aloha fable poet\")\n",
               gps_uart_get_chip_id(g));
        assert(strcmp(gps_uart_get_chip_id(g), "baker mute aloha fable poet") == 0);
        assert(furi_hal_mock_tx_responses_pending() == 0);
        gps_uart_free(g);
    }

    printf("  -> Pass\n");
}

// No valid NMEA sentence for > 5 s (furi_kernel_get_tick_frequency() * 5
// ticks) must trigger the watchdog reinit path.
static void test_nmea_watchdog_reconfigures(void) {
    printf("Running test_nmea_watchdog_reconfigures...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    furi_hal_mock_reset_tx_count();

    furi_test_advance_tick(5001); // > 5000 ticks @ 1000 Hz shim frequency
    gps_uart_process_rx(g);       // no bytes queued — just runs the watchdog check

    int tx_after_watchdog = furi_hal_mock_tx_count();
    printf("  tx_count after 5.001s idle = %d\n", tx_after_watchdog);
    assert(tx_after_watchdog > 0); // configure() re-ran
    assert(gps_uart_get_reinit_count(g) == 1); // real, measured — not just TX activity

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Options > Cold Reset GPS must send UBX-CFG-RST with navBbrMask=0xFFFF
// (cold start) and resetMode=0x02 (GNSS-only software reset) — checks the
// bytes actually transmitted, field by field.
static void test_cold_start_sends_command(void) {
    printf("Running test_cold_start_sends_command...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    furi_hal_mock_tx_log_reset();

    gps_uart_send_cold_start(g);
    assert(furi_hal_mock_tx_log_count() == 1);
    size_t len;
    const uint8_t* d = furi_hal_mock_tx_log_get(0, &len, NULL);
    assert(len == 12);
    assert(d[0] == 0xB5 && d[1] == 0x62);
    assert(d[2] == 0x06 && d[3] == 0x04);      // CFG-RST
    assert((d[4] | (d[5] << 8)) == 4);         // payload length
    assert((d[6] | (d[7] << 8)) == 0xFFFF);    // navBbrMask: cold start
    assert(d[8] == 0x02);                      // resetMode: GNSS-only software reset
    assert(d[9] == 0x00);                      // reserved
    uint8_t a = 0, b = 0;
    for(size_t k = 2; k < len - 2; k++) {
        a = (uint8_t)(a + d[k]);
        b = (uint8_t)(b + a);
    }
    assert(d[len - 2] == a && d[len - 1] == b);
    printf("  CFG-RST navBbrMask=0x%04X resetMode=0x%02X\n", d[6] | (d[7] << 8), d[8]);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Port open/close at app start/exit: takes USART1, sends the sleep/stop
// command while holding it, and gives it back on close.
static void test_port_open_and_close(void) {
    printf("Running test_port_open_and_close...\n");
    gps_uart_port_close();
    assert(furi_hal_mock_acquire_count() == 0);
    gps_uart_port_close(); // second close is harmless
    furi_hal_mock_tx_log_reset();
    gps_uart_port_open();
    assert(furi_hal_mock_acquire_count() == 1);
    printf("  commands sent = %d\n", furi_hal_mock_tx_log_count());
    assert(furi_hal_mock_tx_log_count() > 0);
    gps_uart_port_open(); // second open is harmless
    assert(furi_hal_mock_acquire_count() == 1);
    printf("  -> Pass\n");
}

// ── UBX-RXM-PMREQ sleep command vs the u-blox M10 spec ──────────────────
// Checks the bytes gps_uart.c actually transmits, field by field, against
// docs/datasheets/u-blox-M10-SPG-5.10_InterfaceDescription_UBX-21035062.pdf
// §3.16.6 and the SAM-M10Q integration manual §3.5.3.3 ("The 'force' flag
// must be set in UBX-RXM-PMREQ to enter software standby mode"). Meshtastic's
// M10 driver sends the same flags/wakeupSources (src/gps/ubx.h,
// _message_PMREQ_10). This proves the packet is what the spec asks for; it
// can NOT prove the real module sleeps — that needs a current measurement.
#define PMREQ_FLAG_BACKUP      0x02u
#define PMREQ_FLAG_FORCE       0x04u
#define PMREQ_WAKE_UARTRX      0x08u
#define PMREQ_WAKE_DEFINED     (0x08u | 0x20u | 0x40u | 0x80u) // uartrx/extint0/extint1/spics

static uint32_t le32(const uint8_t* p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

// Returns the TX-log index of the last UBX-RXM-PMREQ (class 0x02, id 0x41)
// packet, or -1 if none was sent.
static int find_last_pmreq(void) {
    int found = -1;
    for(int i = 0; i < furi_hal_mock_tx_log_count(); i++) {
        size_t len;
        const uint8_t* d = furi_hal_mock_tx_log_get(i, &len, NULL);
        if(len >= 4 && d[0] == 0xB5 && d[1] == 0x62 && d[2] == 0x02 && d[3] == 0x41) found = i;
    }
    return found;
}

// Asserts every field of the PMREQ at TX-log index `idx` against the spec.
static void assert_pmreq_matches_m10_spec(int idx) {
    size_t len;
    const uint8_t* d = furi_hal_mock_tx_log_get(idx, &len, NULL);

    // Frame: 6-byte header + 16-byte payload (version-0 form) + 2 checksum.
    assert(len == 24);
    assert((d[4] | (d[5] << 8)) == 16);

    // Fletcher-8 over class..payload, computed independently of gps_uart.c.
    uint8_t a = 0, b = 0;
    for(size_t i = 2; i < len - 2; i++) {
        a = (uint8_t)(a + d[i]);
        b = (uint8_t)(b + a);
    }
    assert(d[len - 2] == a && d[len - 1] == b);

    const uint8_t* p = d + 6;
    uint32_t duration = le32(p + 4);
    uint32_t flags    = le32(p + 8);
    uint32_t wake     = le32(p + 12);
    printf("  PMREQ: version=%u duration=%u flags=0x%02X wakeupSources=0x%02X\n",
           (unsigned)p[0], (unsigned)duration, (unsigned)flags, (unsigned)wake);

    assert(p[0] == 0x00);                        // message version
    assert(p[1] == 0 && p[2] == 0 && p[3] == 0); // reserved
    assert(duration == 0);                       // 0 = sleep until a wake pin fires
    assert(flags & PMREQ_FLAG_BACKUP);           // enter backup/standby
    assert(flags & PMREQ_FLAG_FORCE);            // required on M10 (integration manual §3.5.3.3)
    // duration 0 needs a real wake source, or only RESET_N/power-off wakes it.
    assert(wake & PMREQ_WAKE_UARTRX);
    assert((wake & ~PMREQ_WAKE_DEFINED) == 0);   // no undefined bits
}

// gps_uart_free() leaves the module awake at 115200 so the next GPS session
// keeps its lock. gps_uart_sleep() (called when entering non-GPS modes or on
// app exit) sends the spec-correct standby command at 115200 as the last byte
// sent; a second gps_uart_sleep() is a no-op.
static void test_sleep_sends_spec_correct_sleep_command(void) {
    printf("Running test_sleep_sends_spec_correct_sleep_command...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_tx_log_reset();
    gps_uart_free(g);
    assert(furi_hal_mock_acquire_count() == 1);
    assert(find_last_pmreq() == -1); // free leaves the module awake

    gps_uart_sleep();
    int idx = find_last_pmreq();
    assert(idx >= 0);
    assert(idx == furi_hal_mock_tx_log_count() - 1); // nothing sent after it

    uint32_t baud;
    furi_hal_mock_tx_log_get(idx, NULL, &baud);
    printf("  sent at %u baud\n", (unsigned)baud);
    assert(baud == GPS_BAUD_RATE_FAST);

    assert_pmreq_matches_m10_spec(idx);

    int count_after_first = furi_hal_mock_tx_log_count();
    gps_uart_sleep(); // already asleep -> no-op
    assert(furi_hal_mock_tx_log_count() == count_after_first);
    printf("  -> Pass\n");
}

// gps_uart_port_open() (app start) finds the module in an unknown state. It
// wakes it and waits for it to answer (ubx_wake() in gps_uart.c), moves it
// to 115200 with $PUBX,41 at 9600, and leaves it awake at 115200 acquiring
// satellites (no standby command). The mock module answers the wake byte
// (0xFF) with `reply` — NULL for silence.
static void run_port_open_case(const uint8_t* reply, size_t reply_len) {
    static const uint8_t wake_byte[] = {0xFF};
    gps_uart_port_close();
    furi_hal_mock_clear_tx_responses(); // test_chipid_capture leaves one unconsumed by design
    if(reply) furi_hal_mock_arm_response_for_tx(wake_byte, sizeof(wake_byte), reply, reply_len);

    furi_hal_mock_tx_log_reset();
    gps_uart_port_open();
    assert(furi_hal_mock_acquire_count() == 1);
    assert(furi_hal_mock_tx_responses_pending() == 0); // the reply really was delivered
    assert(furi_hal_mock_tx_log_count() == 2);

    size_t len;
    uint32_t baud;
    const uint8_t* d = furi_hal_mock_tx_log_get(0, &len, &baud);
    assert(len == 1 && d[0] == 0xFF && baud == GPS_BAUD_RATE);
    d = furi_hal_mock_tx_log_get(1, &len, &baud);
    // outProto=0003 keeps both UBX and NMEA enabled so polled UBX-NAV-TIMEUTC
    // replies are not suppressed, with valid NMEA checksum.
    static const char want_pubx[] = "$PUBX,41,1,0007,0003,115200,0*18\r\n";
    assert(len == sizeof(want_pubx) - 1 && memcmp(d, want_pubx, len) == 0 && baud == GPS_BAUD_RATE);
    assert(minmea_check(want_pubx, true));
    assert(find_last_pmreq() == -1); // left awake at 115200
}

// Module asleep (or freshly powered on): it restarts at its 9600 default
// and starts sending NMEA.
static void test_port_open_module_answers(void) {
    printf("Running test_port_open_module_answers...\n");
    static const char boot[] = "$GNTXT,01,01,02,u-blox AG - www.u-blox.com*4E\r\n";
    run_port_open_case((const uint8_t*)boot, sizeof(boot) - 1);
    printf("  -> Pass\n");
}

// No reply (no module attached, or slower to boot than the timeout): the
// wait must still end and the commands still go out.
static void test_port_open_no_reply(void) {
    printf("Running test_port_open_no_reply...\n");
    run_port_open_case(NULL, 0);
    printf("  -> Pass\n");
}

// Session start: when already awake at 115200, alloc configures directly at
// 115200 without sending a wake byte or $PUBX,41. After gps_uart_sleep(),
// the next alloc sends 0xFF and $PUBX,41 at 9600, and bytes sent during the
// wake wait must not leak into the NMEA parser as a failed sentence.
static void test_alloc_wakes_before_configuring(void) {
    printf("Running test_alloc_wakes_before_configuring...\n");
    static const uint8_t wake_byte[] = {0xFF};
    static const char boot[] = "$GNTXT,01,01,02,u-blox AG - www.u-blox.com*4E\r\n";
    FuriMessageQueue queue = {0};

    // 1. Module is already awake from port_open: no wake byte, no $PUBX,41,
    //    and no redundant USART1 deinit+reinit (which would float TX).
    furi_hal_mock_clear_tx_responses();
    furi_hal_mock_tx_log_reset();
    furi_hal_mock_reset_deinit_count();
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(furi_hal_mock_deinit_count() == 0);
    size_t len;
    uint32_t baud;
    const uint8_t* d = furi_hal_mock_tx_log_get(0, &len, &baud);
    assert(baud == GPS_BAUD_RATE_FAST && len >= 4 && d[0] == 0xB5 && d[1] == 0x62);
    gps_uart_free(g);

    // 2. After gps_uart_sleep(), alloc wakes at 9600 before configuring.
    gps_uart_sleep();
    furi_hal_mock_arm_response_for_tx(wake_byte, sizeof(wake_byte),
                                      (const uint8_t*)boot, sizeof(boot) - 1);
    furi_hal_mock_tx_log_reset();

    g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(furi_hal_mock_tx_responses_pending() == 0);

    d = furi_hal_mock_tx_log_get(0, &len, &baud);
    assert(len == 1 && d[0] == 0xFF && baud == GPS_BAUD_RATE);
    d = furi_hal_mock_tx_log_get(1, &len, &baud);
    assert(len > 9 && memcmp(d, "$PUBX,41,", 9) == 0 && baud == GPS_BAUD_RATE);

    gps_uart_process_rx(g);
    assert(gps_uart_get_nmea_fail_count(g) == 0);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// The real RX callback's `event` is a bitmask: a byte can be reported as
// Data together with an error flag. Such a byte must still be read and
// kept — an equality test against Data alone would drop it, splitting the
// sentence it belongs to.
static void test_rx_byte_with_error_flag_is_kept(void) {
    printf("Running test_rx_byte_with_error_flag_is_kept...\n");
    FuriMessageQueue queue = {0};
    furi_hal_mock_clear_tx_responses();
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    const char* line = GGA_LINE;
    furi_hal_mock_feed_byte_event((uint8_t)line[0],
        (FuriHalSerialRxEvent)(FuriHalSerialRxEventData | FuriHalSerialRxEventFrameError));
    furi_hal_mock_feed_string(line + 1);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    assert(fabs(s.latitude - 51.5557397) < 1e-6);
    assert(gps_uart_get_nmea_fail_count(g) == 0);
    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Unrecognised/garbage input must not crash and must not corrupt status —
// gps_uart_parse_line()'s dispatch switch defaults to a no-op.
static void test_malformed_line_ignored(void) {
    printf("Running test_malformed_line_ignored...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string("this is not NMEA at all\r\n");
    furi_hal_mock_feed_string("$GPXYZ,1,2,3*50\r\n"); // well-formed but unknown sentence id
    gps_uart_process_rx(g);

    // Only the garbage line counts as a failure; a valid sentence of a type
    // we don't handle is MINMEA_UNKNOWN, which isn't a lost byte.
    assert(gps_uart_get_nmea_fail_count(g) == 1);

    GpsStatus s = gps_uart_get_status(g);
    printf("  fix_quality=%d hdop=%.1f (both should be untouched defaults)\n",
           s.fix_quality, (double)s.hdop);
    assert(s.fix_quality == 0);
    assert(fabs((double)s.hdop - 99.9) < 1e-3);
    assert(isnan(s.latitude));

    gps_uart_free(g);
    printf("  -> Pass\n");
}

static void test_nav_model_allocation(void) {
    printf("Running test_nav_model_allocation...\n");
    FuriMessageQueue queue = {0};

    GpsNavModel models[] = {
        GpsNavModelPedestrian,
        GpsNavModelWrist,
        GpsNavModelVehicle,
        GpsNavModelStationary,
        GpsNavModelSea,
        GpsNavModelBike,
        GpsNavModelFlight
    };
    uint8_t expected_dyn[] = {
        3, // Pedestrian
        9, // Wrist
        4, // Vehicle
        2, // Stationary
        5, // Sea
        0, // Bike (Portable)
        7, // Flight (Airborne <2g)
    };

    for(size_t i = 0; i < sizeof(models)/sizeof(models[0]); i++) {
        furi_hal_mock_tx_log_reset();
        GpsUart* g = gps_uart_alloc(&queue, models[i], true);
        assert(g != NULL);
        // CFG-VALSET pair for CFG-NAVSPG-DYNMODEL (0x20110021 little-endian: 21 00 11 20)
        // followed by the 1-byte dynModel value.
        static const uint8_t key[] = {0x21, 0x00, 0x11, 0x20};
        bool found = false;
        for(int t = 0; t < furi_hal_mock_tx_log_count(); t++) {
            size_t len = 0;
            const uint8_t* d = furi_hal_mock_tx_log_get(t, &len, NULL);
            if(len >= 16 && d[0] == 0xB5 && d[1] == 0x62 &&
               d[2] == 0x06 && d[3] == 0x8A &&
               memcmp(d + 10, key, sizeof(key)) == 0) {
                assert(d[14] == expected_dyn[i]);
                found = true;
                break;
            }
        }
        assert(found);
        gps_uart_free(g);
    }

    printf("  -> Pass\n");
}

// Options > Super-S must reach the module as CFG-NAVSPG-SIGATTCOMP
// (key 0x201100d6, interface description Table 24): 255 = automatic,
// 0 = disabled. Checks the bytes actually transmitted, field by field.
static void assert_super_s_sent(bool super_s, uint8_t want_mode) {
    FuriMessageQueue queue = {0};
    furi_hal_mock_tx_log_reset();
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, super_s);
    assert(g != NULL);

    int found = 0;
    for(int i = 0; i < furi_hal_mock_tx_log_count(); i++) {
        size_t len;
        const uint8_t* d = furi_hal_mock_tx_log_get(i, &len, NULL);
        // CFG-VALSET (0x06 0x8A) carrying exactly one U1 item: 4-byte
        // header (version, layers, reserved) + 4-byte key + 1-byte value.
        if(len != 17 || d[0] != 0xB5 || d[1] != 0x62 || d[2] != 0x06 || d[3] != 0x8A) continue;
        if(le32(d + 10) != 0x201100d6) continue;
        found++;
        assert((d[4] | (d[5] << 8)) == 9);
        assert(d[6] == 0x00); // version
        assert(d[7] == 0x01); // layer: RAM
        uint8_t a = 0, b = 0;
        for(size_t k = 2; k < len - 2; k++) {
            a = (uint8_t)(a + d[k]);
            b = (uint8_t)(b + a);
        }
        assert(d[len - 2] == a && d[len - 1] == b);
        printf("  super_s=%d -> SIGATTCOMP=%u\n", super_s, (unsigned)d[14]);
        assert(d[14] == want_mode);
    }
    // This mock never ACKs, so ubx_send_and_confirm()'s one retry sends it
    // twice; every copy was checked above.
    assert(found == 2);
    gps_uart_free(g);
}

// The ACK-received path, which test_cfg_ack_timeout_is_bounded() can't
// reach: the mock replies to the Super-S CFG-VALSET packet itself. How many
// times that packet goes out shows how ubx_wait_ack() read the reply — once
// for a clean ACK or a NAK (no retry), twice for an ACK whose checksum is
// wrong (rejected as corrupt, so it retries). Checksums below were computed
// independently, not with ubx_calc_checksum().
static const uint8_t k_super_s_auto_valset[] = {
    0xB5, 0x62, 0x06, 0x8A, 0x09, 0x00,             // CFG-VALSET, len=9
    0x00, 0x01, 0x00, 0x00,                          // version, RAM layer, reserved
    0xD6, 0x00, 0x11, 0x20, 0xFF,                    // CFG-NAVSPG-SIGATTCOMP = 255
    0xA0, 0xD1,
};

static int count_super_s_sends_with_reply(const uint8_t* reply, size_t reply_len) {
    FuriMessageQueue queue = {0};
    furi_hal_mock_tx_log_reset();
    furi_hal_mock_arm_response_for_tx(
        k_super_s_auto_valset, sizeof(k_super_s_auto_valset), reply, reply_len);
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(furi_hal_mock_tx_responses_pending() == 0); // reply was delivered

    int sends = 0;
    for(int i = 0; i < furi_hal_mock_tx_log_count(); i++) {
        size_t len;
        const uint8_t* d = furi_hal_mock_tx_log_get(i, &len, NULL);
        if(len == sizeof(k_super_s_auto_valset) &&
           memcmp(d, k_super_s_auto_valset, len) == 0) {
            sends++;
        }
    }
    gps_uart_free(g);
    return sends;
}

static void test_cfg_ack_reply_checked(void) {
    printf("Running test_cfg_ack_reply_checked...\n");
    static const uint8_t ack[]     = {0xB5, 0x62, 0x05, 0x01, 0x02, 0x00, 0x06, 0x8A, 0x98, 0xC1};
    static const uint8_t nak[]     = {0xB5, 0x62, 0x05, 0x00, 0x02, 0x00, 0x06, 0x8A, 0x97, 0xBC};
    static const uint8_t bad_ack[] = {0xB5, 0x62, 0x05, 0x01, 0x02, 0x00, 0x06, 0x8A, 0x98, 0xC2};

    int with_ack = count_super_s_sends_with_reply(ack, sizeof(ack));
    int with_nak = count_super_s_sends_with_reply(nak, sizeof(nak));
    int with_bad = count_super_s_sends_with_reply(bad_ack, sizeof(bad_ack));
    printf("  sends: ACK=%d (expect 1) NAK=%d (expect 1) bad-checksum ACK=%d (expect 2)\n",
           with_ack, with_nak, with_bad);
    assert(with_ack == 1);
    assert(with_nak == 1);
    assert(with_bad == 2);
    printf("  -> Pass\n");
}

static void test_super_s_setting_sent(void) {
    printf("Running test_super_s_setting_sent...\n");
    assert_super_s_sent(true, 255);
    assert_super_s_sent(false, 0);
    printf("  -> Pass\n");
}

static void test_pubx_hacc_parsing(void) {
    printf("Running test_pubx_hacc_parsing...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    static const char* pubx_line =
        "$PUBX,00,081350.00,4717.113210,N,00833.915187,E,546.589,G3,2.4,2.0,0.007,77.52,0.007,,0.92,1.16,1.08,12,0,0*66\r\n";
    furi_hal_mock_feed_string(pubx_line);
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  parsed hacc = %.1f m (expect 2.4 m)\n", (double)s.hacc);
    assert(fabs((double)s.hacc - 2.4) < 1e-3);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// hAcc 2.4 m, numSvs 18.
static const char* PUBX_18_SATS_LINE =
    "$PUBX,00,081350.00,4717.113210,N,00833.915187,E,546.589,G3,2.4,2.0,0.007,77.52,0.007,,0.92,1.16,1.08,18,0,0*6C\r\n";

// The satellite count comes from PUBX 00 numSvs (field 18): satellites used
// in the fix, not capped at 12. GSV's total (satellites in view, heard or
// not) must not raise it, and GGA's capped 12 must not lower it.
static void test_pubx_numsvs_is_sat_count(void) {
    printf("Running test_pubx_numsvs_is_sat_count...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    static const char* gsv_25_in_view =
        "$GPGSV,4,1,25,10,63,137,17,07,61,098,15,05,59,290,20,08,54,157,30*70\r\n";
    static const char* gga_capped_12 =
        "$GNGGA,081350.00,4717.11321,N,00833.91519,E,1,12,0.9,546.6,M,48.0,M,,*72\r\n";

    furi_hal_mock_feed_string(gsv_25_in_view);
    furi_hal_mock_feed_string(PUBX_18_SATS_LINE);
    gps_uart_process_rx(g);
    GpsStatus s = gps_uart_get_status(g);
    printf("  after GSV(25 in view) + PUBX(18 used): sats=%d (expect 18)\n",
           s.satellites_tracked);
    assert(s.satellites_tracked == 18);

    furi_hal_mock_feed_string(gga_capped_12);
    gps_uart_process_rx(g);
    s = gps_uart_get_status(g);
    printf("  after GGA(12): sats=%d (expect 18)\n", s.satellites_tracked);
    assert(s.satellites_tracked == 18);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// hAcc feeds the visualiser's Kalman filter as measurement noise, so a PUBX
// line garbled in transit must be dropped and counted like any other
// corrupted sentence, not half-read. The first line is PUBX_18_SATS_LINE
// with hAcc 2.4 -> 0.4 and numSvs 18 -> 13 but the original checksum; the
// second is cut off before its checksum.
static void test_pubx_corrupted_line_ignored(void) {
    printf("Running test_pubx_corrupted_line_ignored...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(PUBX_18_SATS_LINE);
    gps_uart_process_rx(g);
    assert(gps_uart_get_nmea_fail_count(g) == 0);

    furi_hal_mock_feed_string(
        "$PUBX,00,081350.00,4717.113210,N,00833.915187,E,546.589,G3,0.4,2.0,0.007,77.52,0.007,,0.92,1.16,1.08,13,0,0*6C\r\n");
    furi_hal_mock_feed_string(
        "$PUBX,00,081350.00,4717.113210,N,00833.915187,E,546.589,G3,0.4,2.0,0.007,77.52,0.007,,0.92,1.16,1.08,1\r\n");
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  hacc=%.1f sats=%d fails=%u (expect 2.4, 18, 2)\n",
           (double)s.hacc, s.satellites_tracked,
           (unsigned)gps_uart_get_nmea_fail_count(g));
    assert(fabs((double)s.hacc - 2.4) < 1e-3);
    assert(s.satellites_tracked == 18);
    assert(gps_uart_get_nmea_fail_count(g) == 2);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// An empty numSvs field leaves the last count in place, as an empty HDOP
// field does, while the rest of the line is still used.
static void test_pubx_empty_numsvs_keeps_count(void) {
    printf("Running test_pubx_empty_numsvs_keeps_count...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    furi_hal_mock_feed_string(PUBX_18_SATS_LINE);
    furi_hal_mock_feed_string(
        "$PUBX,00,081350.00,4717.113210,N,00833.915187,E,546.589,G3,3.1,2.0,0.007,77.52,0.007,,0.92,1.16,1.08,,0,0*61\r\n");
    gps_uart_process_rx(g);

    GpsStatus s = gps_uart_get_status(g);
    printf("  hacc=%.1f sats=%d (expect 3.1, 18)\n", (double)s.hacc, s.satellites_tracked);
    assert(fabs((double)s.hacc - 3.1) < 1e-3);
    assert(s.satellites_tracked == 18);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// ── Contention diagnostics (2026-07-31) — see research/archive/gps_rf_mutex_status.md ──

// A checksum/format failure must count; a well-formed sentence (even one
// PUBX doesn't act on data from) must not — nmea_fail_count is specifically
// a corruption proxy, not a count of "unhandled sentence types".
static void test_nmea_fail_counter(void) {
    printf("Running test_nmea_fail_counter...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(gps_uart_get_nmea_fail_count(g) == 0);

    furi_hal_mock_feed_string("this is not NMEA at all\r\n");
    gps_uart_process_rx(g);
    printf("  fail count after garbage line = %u (expect 1)\n",
           (unsigned)gps_uart_get_nmea_fail_count(g));
    assert(gps_uart_get_nmea_fail_count(g) == 1);

    furi_hal_mock_feed_string(GGA_LINE); // well-formed, valid checksum
    gps_uart_process_rx(g);
    assert(gps_uart_get_nmea_fail_count(g) == 1); // unchanged

    // GGA_LINE cut off before its "*6C" checksum: rejected and counted,
    // and its position never reaches the status.
    gps_uart_free(g);
    g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    furi_hal_mock_feed_string(
        "$GNGGA,203337.00,5133.34438,N,00004.28757,W,1,16,0.9,123.4,M,45.6,M,,\r\n");
    gps_uart_process_rx(g);
    GpsStatus s = gps_uart_get_status(g);
    printf("  fail count after unchecksummed GGA = %u (expect 1), fix_quality=%d\n",
           (unsigned)gps_uart_get_nmea_fail_count(g), s.fix_quality);
    assert(gps_uart_get_nmea_fail_count(g) == 1);
    assert(s.fix_quality == 0);
    assert(isnan(s.latitude));

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Filling rx_stream (GPS_RX_BUF_SIZE bytes) without ever draining it via
// gps_uart_process_rx() must not silently lose data — every byte beyond
// capacity has to be counted. furi_hal_mock_feed_byte() calls the real ISR
// callback synchronously (see furi_hal_mock.c), so this exercises the exact
// gps_uart_irq_cb() code path a real overrun would hit.
static void test_rx_stream_drop_counter(void) {
    printf("Running test_rx_stream_drop_counter...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(gps_uart_get_rx_drop_count(g) == 0);

    for(int i = 0; i < GPS_RX_BUF_SIZE; i++) furi_hal_mock_feed_byte('A');
    assert(gps_uart_get_rx_drop_count(g) == 0);

    furi_hal_mock_feed_byte('A'); // one byte past capacity
    printf("  drop count after 1 byte past capacity = %u (expect 1)\n",
           (unsigned)gps_uart_get_rx_drop_count(g));
    assert(gps_uart_get_rx_drop_count(g) == 1);

    furi_hal_mock_feed_byte('A');
    assert(gps_uart_get_rx_drop_count(g) == 2);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// The SD write-failure ride-out (core/biomap_session.c / core/sd_logger.c)
// blocks the single event-loop thread inside sd_logger_batch_flush() while
// it retries a failing card, and that same thread is what drains this UART.
// A realistic worst case is a few hundred ms of stall (a normal flush is
// 20-60 ms; a marginal-card retry or the ~2x-size recovery write pushes
// into the low hundreds). At 115200 8N1 the ISR can deliver at most
// ~14.4 KB/s, and rx_stream holds GPS_RX_BUF_SIZE (5 KB) — ~355 ms of
// line-saturated headroom, and well over a second at the M10Q's real NMEA
// rate. So a ride-out stall must cost zero GPS bytes: fill most of the
// buffer without draining, then confirm nothing was dropped and the
// retained sentences still parse. (test_rx_stream_drop_counter covers the
// opposite end — a multi-second stall, which the ride-out's streak limit
// ends the recording long before reaching.)
static void test_rx_stream_survives_sd_flush_ride_out_stall(void) {
    printf("Running test_rx_stream_survives_sd_flush_ride_out_stall...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);
    assert(gps_uart_get_rx_drop_count(g) == 0);

    // ~4.8 KB of valid GGA — just under the 5 KB stream buffer, i.e. more
    // than a full line-saturated second of UART with the drain thread stuck.
    const size_t stall_bytes = 4800;
    size_t fed = 0;
    int lines_fed = 0;
    while(fed + strlen(GGA_LINE) <= stall_bytes) {
        furi_hal_mock_feed_string(GGA_LINE);
        fed += strlen(GGA_LINE);
        lines_fed++;
    }
    printf("  fed %d GGA lines (%zu bytes) with the drain thread \"stalled\"\n", lines_fed, fed);
    assert(gps_uart_get_rx_drop_count(g) == 0);   // nothing lost while stalled

    // Drain resumes once the flush returns.
    for(int i = 0; i < 60 && isnan(gps_uart_get_status(g).latitude); i++) {
        gps_uart_process_rx(g);
    }
    GpsStatus s = gps_uart_get_status(g);
    assert(fabs(s.latitude - 51.5557397) < 1e-6);   // retained bytes parsed fine
    assert(gps_uart_get_rx_drop_count(g) == 0);      // still zero after catch-up

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Backlog should be drained across multiple process_rx() calls, not all in
// one monopolizing pass. Feed many malformed lines at once and verify the
// first call parses only a subset, with later calls finishing the rest.
static void test_rx_drain_is_chunked_not_monolithic(void) {
    printf("Running test_rx_drain_is_chunked_not_monolithic...\n");
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    enum { Lines = 30 };
    for(int i = 0; i < Lines; i++) {
        furi_hal_mock_feed_string("garbage line\r\n");
    }

    gps_uart_process_rx(g);
    uint32_t after_first = gps_uart_get_nmea_fail_count(g);
    printf("  nmea_fail after first drain = %u (expect partial, not all %d)\n",
           (unsigned)after_first, Lines);
    assert(after_first > 0);
    assert(after_first < Lines);

    for(int i = 0; i < 40 && gps_uart_get_nmea_fail_count(g) < Lines; i++) {
        gps_uart_process_rx(g);
    }
    uint32_t final = gps_uart_get_nmea_fail_count(g);
    printf("  nmea_fail after follow-up drains = %u (expect %d)\n",
           (unsigned)final, Lines);
    assert(final == Lines);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// Tighter host-side mock-up: drive the real gps_uart_process_rx() in a
// synthetic 10 Hz scheduler. Incoming UART load scales with the measured
// tick_dt (long tick => more bytes accrued before the app returns), and
// every 5th tick adds a heavy redraw cost. This couples redraw stalls to
// bigger UART drains on the next iterations, reproducing the same
// stall-and-catch-up shape seen on-device.
static void test_scheduler_mock_with_real_uart_drain_feedback(void) {
    printf("Running test_scheduler_mock_with_real_uart_drain_feedback...\n");

    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    enum { SimTicks = 15 };
    uint32_t tick_dt_ms[SimTicks] = {0};
    uint32_t drained_lines[SimTicks] = {0};

    uint32_t now_ms = 0;
    uint32_t next_tick_due_ms = 100;
    uint32_t last_tick_start_ms = 0;

    for(int i = 0; i < SimTicks; i++) {
        if(now_ms < next_tick_due_ms) now_ms = next_tick_due_ms;

        uint32_t tick_start = now_ms;
        uint32_t dt = last_tick_start_ms ? (tick_start - last_tick_start_ms) : 0;
        tick_dt_ms[i] = dt;
        last_tick_start_ms = tick_start;

        // Input load model: two malformed lines per 100 ms of elapsed time.
        // A long dt therefore creates proportionally larger backlog.
        uint32_t lines_to_feed = (dt == 0) ? 2 : ((dt * 2 + 99) / 100);
        for(uint32_t n = 0; n < lines_to_feed; n++) {
            furi_hal_mock_feed_string("not nmea\r\n");
        }

        uint32_t before = gps_uart_get_nmea_fail_count(g);
        gps_uart_process_rx(g);
        uint32_t after = gps_uart_get_nmea_fail_count(g);
        drained_lines[i] = after - before;

        // Synthetic app-thread work budget: base per tick + cost per drained
        // line + heavy redraw every 5th tick (2 Hz at 10 Hz tick rate).
        uint32_t work_ms = 12 + drained_lines[i] * 18;
        if(((uint32_t)(i + 1) % 5) == 0) work_ms += 220;

        now_ms += work_ms;
        next_tick_due_ms += 100;
    }

    printf("  dt:");
    for(int i = 0; i < SimTicks; i++) printf(" %u", (unsigned)tick_dt_ms[i]);
    printf("\n  drained:");
    for(int i = 0; i < SimTicks; i++) printf(" %u", (unsigned)drained_lines[i]);
    printf("\n");

    // 2 Hz redraw produces a clear overrun burst at/after the 5th tick.
    assert(tick_dt_ms[5] >= 200);
    // Drain work should rise after the overrun because more input accrued.
    assert(drained_lines[5] > drained_lines[4]);
    // Post-overrun window should show at least two elevated dt values,
    // indicating a smeared disturbance rather than a single spike.
    int elevated = 0;
    for(int i = 5; i <= 8; i++) {
        if(tick_dt_ms[i] >= 120) elevated++;
    }
    assert(elevated >= 2);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

// ── Boot-time UBX-NAV-TIMEUTC poll + sleep (Cardputer backup RTC) ───────
typedef struct {
    uint32_t baud;
    bool     rx_on;
    GpsRxMode rx_mode;
    bool     wake_answers;
    bool     wake_seen;
    uint32_t now;
    uint8_t  tx_buf[8][64];
    size_t   tx_len[8];
    uint32_t tx_baud[8];
    int      tx_count;
    // Per-poll canned replies queued for UBX-NAV-TIMEUTC polls (class 0x01, id 0x21).
    uint8_t  poll_reply[2][128];
    size_t   poll_reply_len[2];
    int      poll_count;
    uint8_t  rx_buf[256];
    size_t   rx_len;
    size_t   rx_pos;
} BootPollMock;

static void bp_set_baud(void* ctx, uint32_t baud) { ((BootPollMock*)ctx)->baud = baud; }
static void bp_rx_start(void* ctx, GpsRxMode mode) {
    BootPollMock* m = (BootPollMock*)ctx;
    m->rx_on = true;
    m->rx_mode = mode;
    m->rx_pos = m->rx_len = 0;
    if(mode == GpsRxWakeWatch) m->wake_seen = false;
}
static void bp_rx_stop(void* ctx) { ((BootPollMock*)ctx)->rx_on = false; }
static void bp_rx_clear(void* ctx) {
    BootPollMock* m = (BootPollMock*)ctx;
    m->rx_pos = m->rx_len = 0;
}
static size_t bp_rx_read(void* ctx, uint8_t* buf, size_t len) {
    BootPollMock* m = (BootPollMock*)ctx;
    if(!m->rx_on || m->rx_mode != GpsRxStream || m->rx_pos >= m->rx_len) return 0;
    size_t avail = m->rx_len - m->rx_pos;
    if(len > avail) len = avail;
    memcpy(buf, m->rx_buf + m->rx_pos, len);
    m->rx_pos += len;
    return len;
}
static bool bp_rx_wake_seen(void* ctx, uint32_t* first_ms) {
    BootPollMock* m = (BootPollMock*)ctx;
    if(!m->wake_seen) return false;
    *first_ms = m->now;
    return true;
}
static uint32_t bp_now_ms(void* ctx) { return ((BootPollMock*)ctx)->now; }
static void bp_delay_ms(void* ctx, uint32_t ms) { ((BootPollMock*)ctx)->now += ms; }
static void bp_tx(void* ctx, const uint8_t* data, size_t len) {
    BootPollMock* m = (BootPollMock*)ctx;
    if(m->tx_count < 8) {
        size_t n = len < 64 ? len : 64;
        memcpy(m->tx_buf[m->tx_count], data, n);
        m->tx_len[m->tx_count] = len;
        m->tx_baud[m->tx_count] = m->baud;
        m->tx_count++;
    }
    if(len == 1 && data[0] == 0xFF && m->wake_answers) {
        m->wake_seen = true;
    }
    // Deliver queued response when UBX-NAV-TIMEUTC poll is sent.
    if(len == 8 && data[0] == 0xB5 && data[1] == 0x62 && data[2] == 0x01 && data[3] == 0x21) {
        int idx = m->poll_count++;
        if(idx < 2 && m->poll_reply_len[idx] > 0) {
            memcpy(m->rx_buf, m->poll_reply[idx], m->poll_reply_len[idx]);
            m->rx_len = m->poll_reply_len[idx];
            m->rx_pos = 0;
        }
    }
}

static size_t build_timeutc_frame(uint8_t* out, uint16_t year, uint8_t month, uint8_t day,
                                  uint8_t hour, uint8_t minute, uint8_t second,
                                  int32_t nano, uint32_t t_acc_ns, uint8_t valid) {
    out[0] = 0xB5; out[1] = 0x62;
    out[2] = 0x01; out[3] = 0x21;
    out[4] = 20;   out[5] = 0;
    uint8_t* p = out + 6;
    memset(p, 0, 20);
    p[4] = (uint8_t)(t_acc_ns);       p[5] = (uint8_t)(t_acc_ns >> 8);
    p[6] = (uint8_t)(t_acc_ns >> 16); p[7] = (uint8_t)(t_acc_ns >> 24);
    uint32_t nu = (uint32_t)nano;
    p[8]  = (uint8_t)(nu);       p[9]  = (uint8_t)(nu >> 8);
    p[10] = (uint8_t)(nu >> 16); p[11] = (uint8_t)(nu >> 24);
    p[12] = (uint8_t)(year);     p[13] = (uint8_t)(year >> 8);
    p[14] = month; p[15] = day; p[16] = hour; p[17] = minute; p[18] = second;
    p[19] = valid;
    uint8_t a = 0, b = 0;
    for(int i = 2; i < 26; i++) { a = (uint8_t)(a + out[i]); b = (uint8_t)(b + a); }
    out[26] = a; out[27] = b;
    return 28;
}

static GpsPlatform bp_platform(BootPollMock* m) {
    GpsPlatform p = {0};
    p.ctx = m;
    p.set_baud = bp_set_baud;
    p.tx = bp_tx;
    p.rx_start = bp_rx_start;
    p.rx_stop = bp_rx_stop;
    p.rx_read = bp_rx_read;
    p.rx_clear = bp_rx_clear;
    p.rx_wake_seen = bp_rx_wake_seen;
    p.now_ms = bp_now_ms;
    p.delay_ms = bp_delay_ms;
    return p;
}

static void assert_left_awake_at_fast(const BootPollMock* m) {
    assert(m->tx_count >= 3);
    assert(m->baud == GPS_BAUD_RATE_FAST);
    assert(!m->rx_on);
    // Must not have sent standby (UBX-RXM-PMREQ, 0x02 0x41).
    int last = m->tx_count - 1;
    assert(!(m->tx_len[last] == 24 && m->tx_buf[last][2] == 0x02 && m->tx_buf[last][3] == 0x41));
}

static void test_wake_to_fast_and_standby(void) {
    printf("Running test_wake_to_fast_and_standby...\n");

    // 1. Valid backup UTC reply preceded by NMEA noise, with negative nano.
    BootPollMock m = {0};
    m.wake_answers = true;
    static const char noise[] = "$GNRMC,,V,,,,,,,,,,N,V*37\r\n";
    memcpy(m.poll_reply[0], noise, sizeof(noise) - 1);
    size_t flen = build_timeutc_frame(m.poll_reply[0] + sizeof(noise) - 1,
                                      2026, 11, 24, 18, 25, 30, -250000000, 12000000U, 0x07);
    m.poll_reply_len[0] = (sizeof(noise) - 1) + flen;

    GpsPlatform p = bp_platform(&m);
    GpsUtcTime utc = {0};
    assert(gps_uart_wake_to_fast(&p, &utc));
    assert(m.poll_count == 1);
    assert(utc.year == 2026 && utc.month == 11 && utc.day == 24);
    assert(utc.hour == 18 && utc.minute == 25 && utc.second == 30);
    assert(utc.nano == -250000000);
    assert(utc.read_at_ms == m.now);
    // Verify poll packet bytes & checksum (M10 SPG 5.10 §3.15.24).
    assert(m.tx_baud[2] == GPS_BAUD_RATE_FAST && m.tx_len[2] == 8);
    assert(m.tx_buf[2][6] == 0x22 && m.tx_buf[2][7] == 0x67);
    assert_left_awake_at_fast(&m);

    // Explicit standby afterwards sends PMREQ at 115200 and waits 100 ms.
    uint32_t before_standby = m.now;
    gps_uart_standby(&p);
    assert(m.now == before_standby + 100);
    int last = m.tx_count - 1;
    assert(m.tx_baud[last] == GPS_BAUD_RATE_FAST && m.tx_len[last] == 24);
    assert(m.tx_buf[last][0] == 0xB5 && m.tx_buf[last][1] == 0x62 &&
           m.tx_buf[last][2] == 0x02 && m.tx_buf[last][3] == 0x41);

    // 2. Valid UBX frame with valid=0x00 (backup cell flat) or impossible
    //    calendar date (e.g. non-leap 2026-02-29): returns false immediately
    //    on attempt 1 without wasting a retry, stays awake.
    memset(&m, 0, sizeof(m));
    m.wake_answers = true;
    m.poll_reply_len[0] = build_timeutc_frame(m.poll_reply[0], 2015, 10, 18, 0, 0, 0, 0, 0, 0x00);
    assert(!gps_uart_wake_to_fast(&p, &utc));
    assert(m.poll_count == 1);
    assert_left_awake_at_fast(&m);

    memset(&m, 0, sizeof(m));
    m.wake_answers = true;
    m.poll_reply_len[0] = build_timeutc_frame(m.poll_reply[0], 2026, 2, 29, 12, 0, 0, 0, 5000000U, 0x07);
    assert(!gps_uart_wake_to_fast(&p, &utc));
    assert(m.poll_count == 1);
    assert_left_awake_at_fast(&m);

    // 3. First attempt times out (or corrupt checksum), second attempt succeeds.
    memset(&m, 0, sizeof(m));
    m.wake_answers = true;
    m.poll_reply_len[0] = build_timeutc_frame(m.poll_reply[0], 2026, 11, 24, 18, 25, 30, 0, 5000000U, 0x07);
    m.poll_reply[0][27] ^= 0xFF; // corrupt checksum on attempt 1
    m.poll_reply_len[1] = build_timeutc_frame(m.poll_reply[1], 2026, 11, 24, 18, 25, 31, 0, 5000000U, 0x07);
    memset(&utc, 0, sizeof(utc));
    assert(gps_uart_wake_to_fast(&p, &utc));
    assert(m.poll_count == 2 && utc.second == 31);
    assert_left_awake_at_fast(&m);

    // 4. Complete silence (no module attached): bounded 2 retries, returns false.
    memset(&m, 0, sizeof(m));
    assert(!gps_uart_wake_to_fast(&p, &utc));
    assert(m.poll_count == 2);
    assert_left_awake_at_fast(&m);

    printf("  -> Pass\n");
}

static void test_rate_4hz_and_fix_seq(void) {
    printf("Running test_rate_4hz_and_fix_seq...\n");
    furi_hal_mock_tx_log_reset();
    FuriMessageQueue queue = {0};
    GpsUart* g = gps_uart_alloc(&queue, GpsNavModelPedestrian, true);
    assert(g != NULL);

    // CFG-VALSET must ask the M10Q for 250 ms (4 Hz): key 0x30210001 LE + 0x00FA LE,
    // and disable TIMEPULSE (CFG-TP-TP1_ENA = 0): key 0x10050007 LE + 0x00.
    static const uint8_t want_meas[] = {0x01, 0x00, 0x21, 0x30, 0xFA, 0x00};
    static const uint8_t want_tp_off[] = {0x07, 0x00, 0x05, 0x10, 0x00};
    bool found_rate = false;
    bool found_tp_off = false;
    for(int i = 0; i < furi_hal_mock_tx_log_count(); i++) {
        size_t len;
        const uint8_t* d = furi_hal_mock_tx_log_get(i, &len, NULL);
        for(size_t k = 0; k + sizeof(want_meas) <= len; k++) {
            if(memcmp(d + k, want_meas, sizeof(want_meas)) == 0) {
                found_rate = true;
                break;
            }
        }
        for(size_t k = 0; k + sizeof(want_tp_off) <= len; k++) {
            if(memcmp(d + k, want_tp_off, sizeof(want_tp_off)) == 0) {
                found_tp_off = true;
                break;
            }
        }
    }
    assert(found_rate);
    assert(found_tp_off);

    // fix_seq starts at 0, bumps once for RMC+GGA in the same epoch, and bumps
    // again on the next 250 ms epoch.
    assert(gps_uart_get_status(g).fix_seq == 0);
    furi_hal_mock_feed_string(
        "$GNRMC,120000.00,A,5130.0000,N,00007.5000,W,2.5,90.0,071226,,,A*6A\r\n");
    gps_uart_process_rx(g);
    assert(gps_uart_get_status(g).fix_seq == 1);

    // Same epoch GGA must not double-count.
    furi_hal_mock_feed_string(
        "$GNGGA,120000.00,5130.0000,N,00007.5000,W,1,10,1.0,45.0,M,47.0,M,,*54\r\n");
    gps_uart_process_rx(g);
    assert(gps_uart_get_status(g).fix_seq == 1);

    // Next 250 ms epoch bumps fix_seq to 2.
    furi_hal_mock_feed_string(
        "$GNRMC,120000.25,A,5130.0001,N,00007.5000,W,2.5,90.0,071226,,,A*6C\r\n");
    gps_uart_process_rx(g);
    assert(gps_uart_get_status(g).fix_seq == 2);

    gps_uart_free(g);
    printf("  -> Pass\n");
}

typedef struct {
    uint32_t    now_ms;
    bool        slow_configure;
    bool        did_stall;
    const char* rx_bytes;
    size_t      rx_pos;
    size_t      rx_len;
    uint32_t    noise_gap_ms;  // a stray byte this often, 0 for none
    uint32_t    next_noise_ms;
    uint32_t    settled_ms;    // answers settings from then on, 0 for never
    int         settings_sent;
    int         settings_answered;
    uint8_t     ack[10];
    size_t      ack_left;
} FakeGpsPlat;

static void fake_gps_set_baud(void* ctx, uint32_t baud) { (void)ctx; (void)baud; }
static void fake_gps_tx(void* ctx, const uint8_t* data, size_t len) {
    FakeGpsPlat* p = ctx;
    if(len >= 4 && data[0] == 0xB5 && data[2] == 0x06 && data[3] == 0x8A) {
        p->settings_sent++;
        if(p->settled_ms && p->now_ms >= p->settled_ms) {
            static const uint8_t ack[] = {0xB5, 0x62, 0x05, 0x01, 0x02, 0x00, 0x06, 0x8A, 0x98, 0xC1};
            memcpy(p->ack, ack, sizeof(ack));
            p->ack_left = sizeof(ack);
            p->settings_answered++;
        }
    }
    if(p->slow_configure && !p->did_stall) {
        p->did_stall = true;
        p->now_ms += 6000;  // simulate > 5 s wake/configure sequence
    }
}
static void fake_gps_rx_start(void* ctx, GpsRxMode mode) { (void)ctx; (void)mode; }
static void fake_gps_rx_stop(void* ctx) { (void)ctx; }
static size_t fake_gps_rx_read(void* ctx, uint8_t* buf, size_t len) {
    FakeGpsPlat* p = ctx;
    if(p->ack_left) {
        *buf = p->ack[sizeof(p->ack) - p->ack_left--];
        return 1;
    }
    if(p->noise_gap_ms) {
        if(p->now_ms < p->next_noise_ms) return 0;
        p->next_noise_ms = p->now_ms + p->noise_gap_ms;
        *buf = 'A';
        return 1;
    }
    size_t left = p->rx_len - p->rx_pos;
    if(left == 0) return 0;
    size_t n = left < len ? left : len;
    memcpy(buf, p->rx_bytes + p->rx_pos, n);
    p->rx_pos += n;
    return n;
}
static void fake_gps_rx_clear(void* ctx) { (void)ctx; }
static bool fake_gps_wake_seen(void* ctx, uint32_t* first_ms) {
    *first_ms = ((FakeGpsPlat*)ctx)->now_ms;
    return true;
}
static uint32_t fake_gps_drops(void* ctx) { (void)ctx; return 0; }
static void fake_gps_rx_again(void* ctx) { (void)ctx; }
static uint32_t fake_gps_now(void* ctx) { return ((FakeGpsPlat*)ctx)->now_ms; }
static void fake_gps_delay(void* ctx, uint32_t ms) { ((FakeGpsPlat*)ctx)->now_ms += ms; }
static void fake_gps_lock(void* ctx) { (void)ctx; }
static void fake_gps_unlock(void* ctx) { (void)ctx; }

static GpsPlatform fake_gps_platform(FakeGpsPlat* fp) {
    return (GpsPlatform){
        .ctx = fp, .set_baud = fake_gps_set_baud, .tx = fake_gps_tx,
        .rx_start = fake_gps_rx_start, .rx_stop = fake_gps_rx_stop,
        .rx_read = fake_gps_rx_read, .rx_clear = fake_gps_rx_clear,
        .rx_wake_seen = fake_gps_wake_seen, .rx_drop_count = fake_gps_drops,
        .rx_again = fake_gps_rx_again, .now_ms = fake_gps_now,
        .delay_ms = fake_gps_delay, .lock = fake_gps_lock, .unlock = fake_gps_unlock,
    };
}

static void test_watchdog_armed_after_create(void) {
    printf("Running test_watchdog_armed_after_create...\n");
    const char* partial = "$GNRMC,12";
    FakeGpsPlat fp = {
        .now_ms = 100,
        .slow_configure = true,
    };
    GpsPlatform plat = fake_gps_platform(&fp);
    GpsUart* g = gps_uart_create(&plat, true, true, GpsNavModelPedestrian, true);
    assert(fp.did_stall);
    // Partial chunk right after slow configure must NOT trigger watchdog reinit.
    fp.rx_bytes = partial;
    fp.rx_pos = 0;
    fp.rx_len = strlen(partial);
    gps_uart_handle_rx(g);
    assert(fp.rx_pos == fp.rx_len);
    assert(gps_uart_get_reinit_count(g) == 0);
    // Past the 5 s window, the armed watchdog must fire on incoming bytes.
    fp.now_ms += 5001;
    fp.rx_pos = 0;
    gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 1);
    // If no valid NMEA arrives after the first reinit, it tries again 5 s
    // later. Not sooner: the module needs that long to start.
    fp.now_ms += 4000;
    fp.rx_pos = 0;
    gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 1);
    fp.now_ms += 1001;
    fp.rx_pos = 0;
    gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 2);

    // Still no valid NMEA: from now on once a minute, so that a bad GPS line
    // holds up the recording as little as possible but the GPS is never given
    // up on (the plug may make contact again at any time).
    for(uint32_t restarts = 2; restarts < 5; restarts++) {
        fp.now_ms += 59000;
        fp.rx_pos = 0;
        gps_uart_handle_rx(g);
        assert(gps_uart_get_reinit_count(g) == restarts);
        fp.now_ms += 1001;
        fp.rx_pos = 0;
        gps_uart_handle_rx(g);
        assert(gps_uart_get_reinit_count(g) == restarts + 1);
    }

    // After a valid NMEA sentence it is back to 5 s. Prefix with "\r\n" to
    // terminate `partial`.
    char valid_after_partial[256];
    snprintf(valid_after_partial, sizeof(valid_after_partial), "\r\n%s", GGA_LINE);
    fp.rx_bytes = valid_after_partial;
    fp.rx_len = strlen(valid_after_partial);
    fp.rx_pos = 0;
    gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 5);
    fp.rx_bytes = partial;
    fp.rx_len = strlen(partial);
    fp.rx_pos = 0;
    fp.now_ms += 5001;
    gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 6);
    gps_uart_destroy(g);
    printf("  -> Pass\n");
}

static void feed_after(GpsUart* g, FakeGpsPlat* fp, uint32_t wait_ms, const char* bytes) {
    fp->now_ms += wait_ms;
    fp->rx_bytes = bytes;
    fp->rx_len = strlen(bytes);
    fp->rx_pos = 0;
    gps_uart_handle_rx(g);
}

// A working GPS is never restarted: any one kind of sentence is enough. When
// the line then goes bad, both quick restarts are there to be used.
static void test_a_working_gps_is_left_alone(void) {
    printf("Running test_a_working_gps_is_left_alone...\n");
    const char* sentences[] = {RMC_LINE, GGA_LINE, GSA_LINE, PUBX_18_SATS_LINE};
    for(size_t i = 0; i < sizeof(sentences) / sizeof(sentences[0]); i++) {
        FakeGpsPlat fp = {.now_ms = 1000};
        GpsPlatform plat = fake_gps_platform(&fp);
        GpsUart* g = gps_uart_create(&plat, true, true, GpsNavModelPedestrian, true);
        // Once with both quick restarts used up before it.
        for(uint32_t before = 0; before <= 2; before += 2) {
            for(int n = 0; n < 15; n++) feed_after(g, &fp, 4000, sentences[i]);
            assert(gps_uart_get_reinit_count(g) == before);
            feed_after(g, &fp, 5001, "x");
            feed_after(g, &fp, 5001, "x");
            assert(gps_uart_get_reinit_count(g) == before + 2);
            feed_after(g, &fp, 0, "\n");  // ends the line of "x"s
        }
        gps_uart_destroy(g);
    }
    printf("  -> Pass\n");
}

static void test_rx_overflow_reinit_is_bounded(void) {
    printf("Running test_rx_overflow_reinit_is_bounded...\n");
    FakeGpsPlat fp = {0};
    fp.now_ms = 1000;
    GpsPlatform plat = fake_gps_platform(&fp);
    GpsUart* g = gps_uart_create(&plat, true, true, GpsNavModelPedestrian, true);
    char garbage[1024];
    memset(garbage, 'A', sizeof(garbage));

    // Feed 5 consecutive full-buffer garbage bursts without newlines.
    for(int burst = 0; burst < 5; burst++) {
        fp.rx_bytes = garbage;
        fp.rx_len = sizeof(garbage);
        fp.rx_pos = 0;
        for(int i = 0; i < 8; i++) gps_uart_handle_rx(g);
    }
    assert(gps_uart_get_reinit_count(g) == 2);

    // A valid NMEA sentence resets recovery so a later overflow can reinit again.
    char valid_line[256];
    snprintf(valid_line, sizeof(valid_line), "\r\n%s", GGA_LINE);
    fp.rx_bytes = valid_line;
    fp.rx_len = strlen(valid_line);
    fp.rx_pos = 0;
    gps_uart_handle_rx(g);

    fp.rx_bytes = garbage;
    fp.rx_len = sizeof(garbage);
    fp.rx_pos = 0;
    for(int i = 0; i < 8; i++) gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 3);
    gps_uart_destroy(g);
    printf("  -> Pass\n");
}

// A restart in the middle of a recording, on a line that crackles steadily:
// over before the recording starts to lose rows, whatever the crackle's speed.
static void test_restart_on_a_noisy_line_is_short(void) {
    printf("Running test_restart_on_a_noisy_line_is_short...\n");
    const uint32_t catches_up_ms = EVENT_QUEUE_DEPTH * 1000u / TICK_HZ;
    const uint32_t gaps_ms[] = {1, 5, 50, 240, 1000};
    for(size_t i = 0; i < sizeof(gaps_ms) / sizeof(gaps_ms[0]); i++) {
        FakeGpsPlat fp = {.now_ms = 1000};
        GpsPlatform plat = fake_gps_platform(&fp);
        GpsUart* g = gps_uart_create(&plat, true, true, GpsNavModelPedestrian, true);
        fp.noise_gap_ms = gaps_ms[i];
        fp.settings_sent = 0;
        fp.now_ms += 5001;
        uint32_t before_ms = fp.now_ms;
        gps_uart_handle_rx(g);
        uint32_t took_ms = fp.now_ms - before_ms;
        assert(gps_uart_get_reinit_count(g) == 1);
        printf("  a stray byte every %u ms: %u ms\n", (unsigned)gaps_ms[i], (unsigned)took_ms);
        assert(took_ms < catches_up_ms - 900);  // 900: a slow card write as well
        // Every setting is still sent, and once more as nothing answered.
        assert(fp.settings_sent == 12);
        gps_uart_destroy(g);
    }
    printf("  -> Pass\n");
}

// A healthy module can ignore the first 2.2 s of settings after a speed
// change, while its sentences keep coming. It must still get all of them.
static void test_slow_to_answer_module_gets_every_setting(void) {
    printf("Running test_slow_to_answer_module_gets_every_setting...\n");
    FakeGpsPlat fp = {.now_ms = 1000};
    GpsPlatform plat = fake_gps_platform(&fp);
    GpsUart* g = gps_uart_create(&plat, true, true, GpsNavModelPedestrian, true);
    fp.noise_gap_ms = 1;
    fp.settings_sent = 0;
    fp.now_ms += 5001;
    fp.settled_ms = fp.now_ms + 350 + 2200;  // 350: the speed change itself
    gps_uart_handle_rx(g);
    assert(gps_uart_get_reinit_count(g) == 1);
    // Six settings, all answered, and only the first one sent twice.
    assert(fp.settings_answered == 6);
    assert(fp.settings_sent == 7);
    gps_uart_destroy(g);
    printf("  -> Pass\n");
}

static void test_wake_watch_ignores_frame_error_bytes(void) {
    printf("Running test_wake_watch_ignores_frame_error_bytes...\n");
    static const uint8_t wake_byte[] = {0xFF};
    static const uint8_t reply[]     = {0xFC};

    // Baseline: a clean byte wakes the module (no GPS_AFTER_SILENT_WAKE_MS wait).
    gps_uart_port_close();
    furi_hal_mock_clear_tx_responses();
    furi_hal_mock_arm_response_for_tx_event(
        wake_byte, sizeof(wake_byte),
        reply, sizeof(reply),
        FuriHalSerialRxEventData);
    furi_test_delay_ms_total = 0;
    gps_uart_port_open();
    uint32_t clean_delay_ms = furi_test_delay_ms_total;

    // With FrameError set, wake watch must ignore the byte and wait the full
    // GPS_AFTER_SILENT_WAKE_MS (1000 ms).
    gps_uart_port_close();
    furi_hal_mock_clear_tx_responses();
    furi_hal_mock_arm_response_for_tx_event(
        wake_byte, sizeof(wake_byte),
        reply, sizeof(reply),
        (FuriHalSerialRxEvent)(FuriHalSerialRxEventData | FuriHalSerialRxEventFrameError));
    furi_test_delay_ms_total = 0;
    gps_uart_port_open();
    uint32_t err_delay_ms = furi_test_delay_ms_total;

    assert(furi_hal_mock_tx_responses_pending() == 0);
    assert(err_delay_ms >= clean_delay_ms + 1000);
    printf("  clean_delay=%u ms, frame_err_delay=%u ms -> Pass\n",
           (unsigned)clean_delay_ms, (unsigned)err_delay_ms);
}

int main(void) {
    // As at app start (biomap.c) — every GpsUart borrows the held port.
    gps_uart_port_open();

    // Must run before any other test: ubx_poll_chip_id() now attempts its
    // UBX-SEC-UNIQID poll at most ONCE per process, on the first
    // gps_uart_configure() call from ANY test's gps_uart_alloc() — not
    // just this one. Every other test below also calls gps_uart_alloc()
    // without arming a chip-id response, so if this ran anywhere else,
    // the one lifetime attempt would already be spent by the time it got
    // here and every assertion in it would silently fail against an
    // empty chip_id instead of testing what it claims to.
    test_chipid_capture();
    test_alloc_lifecycle();
    test_alloc_without_port();
    test_idle_bytes_counted();
    test_idle_count_ignores_settle_window();
    test_cfg_ack_timeout_is_bounded();
    test_gga_updates_status();
    test_rmc_updates_status();
    test_gsa_updates_status();
    test_gsa_sbas_detection();
    test_gsa_beidou_33_is_not_sbas();
    test_sbas_clears_after_a_second_without();
    test_gll_updates_when_valid();
    test_gll_ignored_when_invalid();
    test_estimated_fix_ignored();
    test_rmc_speed_without_course();
    test_split_line_buffering();
    test_rx_buffer_overflow_reconfigures();
    test_nmea_watchdog_reconfigures();
    test_cold_start_sends_command();
    test_port_open_and_close();
    test_sleep_sends_spec_correct_sleep_command();
    test_port_open_module_answers();
    test_port_open_no_reply();
    test_wake_to_fast_and_standby();
    test_alloc_wakes_before_configuring();
    test_rx_byte_with_error_flag_is_kept();
    test_malformed_line_ignored();
    test_nav_model_allocation();
    test_super_s_setting_sent();
    test_cfg_ack_reply_checked();
    test_pubx_hacc_parsing();
    test_pubx_numsvs_is_sat_count();
    test_pubx_corrupted_line_ignored();
    test_pubx_empty_numsvs_keeps_count();
    test_nmea_fail_counter();
    test_rx_stream_drop_counter();
    test_rx_stream_survives_sd_flush_ride_out_stall();
    test_rx_drain_is_chunked_not_monolithic();
    test_scheduler_mock_with_real_uart_drain_feedback();
    test_rate_4hz_and_fix_seq();
    test_watchdog_armed_after_create();
    test_a_working_gps_is_left_alone();
    test_rx_overflow_reinit_is_bounded();
    test_restart_on_a_noisy_line_is_short();
    test_slow_to_answer_module_gets_every_setting();
    test_wake_watch_ignores_frame_error_bytes();

    gps_uart_port_close();
    assert(furi_hal_mock_acquire_count() == 0);
    printf("\nAll gps_uart host tests passed successfully!\n");
    return 0;
}
