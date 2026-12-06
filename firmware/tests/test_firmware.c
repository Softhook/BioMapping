#include <stdio.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <math.h>
#include <string.h>
#include <assert.h>
#include <stdarg.h>

#include "core/biomap_pipeline.h"
#include "core/biomap_format.h"
#include "core/gsr_sensor.h" // gsr_tia_counts_to_ns()

#include "minmea.h"
#define timegm mock_timegm
#include "minmea.c"

// ── Test-only Session struct — embeds Pipeline, adds a mock logger ────
// The real Session (biomap.h) has Flipper-specific fields we can't use
// on a host compiler, so we define a minimal one for testing.
typedef struct {
    Pipeline       pipeline;
    void*          logger;
    bool           debug_fields_enabled;
} Session;

// --- Mock Logger ---
// Holds the last row produced by the format_gps_csv_row() or
// format_gsr_csv_row() adapters below.
char mock_logger_buf[BIOMAP_ROW_MAX];

// --- Functions Under Test ---

// The pure functions are linked, not mirrored: pipeline_* from
// biomap_pipeline.c, and cycle_selection() / biomap_format_gps_row() /
// calibration_wizard_compute_fit() from biomap_format.c. Only host-only
// glue (mock logger, the Session shim) lives here.

// Thin adapter over the REAL formatter (biomap_format.c) so the existing
// golden-string assertions below exercise shipping code. Writes the row
// into mock_logger_buf exactly as the production caller
// (append_gps_csv_row in core/biomap_session.c) would hand it to the SD batch.
// `motion` is NULL for a device without a motion sensor.
static bool format_gps_csv_row_motion(Session* s, const GpsPosition* pos,
                                      double rel, float raw, const float* rf_rssi,
                                      const MotionRow* motion, const RowDiag* diag) {
    char row[BIOMAP_ROW_MAX];  // the session's row buffer
    int n = biomap_format_gps_row(row, sizeof(row), s->debug_fields_enabled,
                                  pos, rel, raw, rf_rssi, motion, diag);
    if(n < 0) return false;
    memcpy(mock_logger_buf, row, (size_t)n + 1);  // include the NUL
    return true;
}

static bool format_gps_csv_row(Session* s, const GpsPosition* pos,
                               double rel, float raw,
                               const float* rf_rssi, const RowDiag* diag) {
    return format_gps_csv_row_motion(s, pos, rel, raw, rf_rssi, NULL, diag);
}

// Same adapter over the REAL GSR-only formatter (biomap_format.c), matching
// how batch_csv_row() in core/biomap_session.c hands the row to the SD batch.
static bool format_gsr_csv_row_motion(Session* s, double rel, float raw,
                                      const MotionRow* motion, const RowDiag* diag) {
    char row[BIOMAP_ROW_MAX];
    int n = biomap_format_gsr_row(row, sizeof(row), s->debug_fields_enabled,
                                  rel, raw, motion, diag);
    if(n < 0) return false;
    memcpy(mock_logger_buf, row, (size_t)n + 1);  // include the NUL
    return true;
}

static bool format_gsr_csv_row(Session* s, double rel, float raw,
                               const RowDiag* diag) {
    return format_gsr_csv_row_motion(s, rel, raw, NULL, diag);
}


// --- Test Suites ---

void test_smooth_iir_filter() {
    printf("Running test_smooth_iir_filter...\n");
    DisplayState d = {0};
    
    // Initial call primes the filter
    float raw1 = 100.0f;
    float out1 = pipeline_smooth_iir(&d, raw1);
    assert(out1 == raw1);
    assert(d.smooth_iir == raw1);
    assert(d.smooth_iir_primed == true);

    // Subsequent calls apply IIR filter: out = 0.848 * raw + 0.152 * prev
    float raw2 = 120.0f;
    float out2 = pipeline_smooth_iir(&d, raw2);
    float expected = 0.848f * raw2 + 0.152f * raw1;
    assert(fabsf(out2 - expected) < 1e-4f);
    printf("  -> Pass\n");
}

void test_update_display_pipeline() {
    printf("Running test_update_display_pipeline...\n");
    Session s = {0};
    s.pipeline.display.refresh_counter = 0;

    // Tick 1
    pipeline_update_display(&s.pipeline, 10.0f);
    assert(s.pipeline.display.primed == true);
    assert(s.pipeline.display.smoothed == 10.0f);
    assert(s.pipeline.graph.ring[0].last_smoothed == 10.0f);
    assert(s.pipeline.display.refresh_counter == 1);

    // Tick 2 to 5 to trigger display refresh
    pipeline_update_display(&s.pipeline, 10.0f);
    pipeline_update_display(&s.pipeline, 10.0f);
    pipeline_update_display(&s.pipeline, 10.0f);
    pipeline_update_display(&s.pipeline, 10.0f); // refresh_counter reaches 5
    assert(s.pipeline.display.refresh_counter == 0);
    printf("  -> Pass\n");
}

// Every GPS profile has its own short name for the Options screens, and a
// value that isn't a profile gets "?" rather than reading past the list.
static void test_nav_model_labels(void) {
    printf("Running test_nav_model_labels...\n");
    static const char* const WANT[GpsNavModelCount] = {
        "PED", "WRIST", "VEHICLE", "STATION", "SEA", "BIKE", "FLIGHT",
    };
    for(int m = 0; m < GpsNavModelCount; m++) {
        assert(strcmp(biomap_nav_model_label((GpsNavModel)m), WANT[m]) == 0);
        for(int k = 0; k < m; k++) {
            assert(strcmp(biomap_nav_model_label((GpsNavModel)m),
                          biomap_nav_model_label((GpsNavModel)k)) != 0);
        }
    }
    assert(strcmp(biomap_nav_model_label(GpsNavModelCount), "?") == 0);
    assert(strcmp(biomap_nav_model_label((GpsNavModel)-1), "?") == 0);
    printf("  -> Pass\n");
}

// Each mode's "# Mode:" header name is the main menu's wording, and a value
// that isn't a mode gets "?".
static void test_mode_names(void) {
    printf("Running test_mode_names...\n");
    assert(strcmp(biomap_mode_name(BioMapModeGpsGsrRf), "GPS + GSR + RF") == 0);
    assert(strcmp(biomap_mode_name(BioMapModeGpsGsr), "GPS + GSR") == 0);
    assert(strcmp(biomap_mode_name(BioMapModeGpsOnly), "GPS + RF") == 0);
    assert(strcmp(biomap_mode_name(BioMapModeGsrOnly), "GSR Only") == 0);
    assert(strcmp(biomap_mode_name(BioMapModeDiagnostics), "Diagnostics") == 0);
    assert(strcmp(biomap_mode_name(BioMapModeLiveStream), "Live Stream") == 0);
    assert(strcmp(biomap_mode_name((BioMapMode)99), "?") == 0);
    printf("  -> Pass\n");
}

void test_cycle_selection_wraparound() {
    printf("Running test_cycle_selection_wraparound...\n");

    // Up from the first item wraps to the last item.
    assert(cycle_selection(0, 5, false) == 4);
    // Down from the last item wraps to the first item.
    assert(cycle_selection(4, 5, true) == 0);

    // Normal (non-wrapping) steps in the middle of the list still work.
    assert(cycle_selection(2, 5, false) == 1);
    assert(cycle_selection(2, 5, true) == 3);

    // Single-item list: both directions stay put (wrap to itself).
    assert(cycle_selection(0, 1, false) == 0);
    assert(cycle_selection(0, 1, true) == 0);

    // Two-item list (GSR Calibration submenu): Up/Down just flip-flop.
    assert(cycle_selection(0, 2, false) == 1);
    assert(cycle_selection(1, 2, true) == 0);

    // Four-item list: boundaries at both ends.
    assert(cycle_selection(0, 4, false) == 3);
    assert(cycle_selection(3, 4, true) == 0);
    for(int i = 0; i < 3; i++) assert(cycle_selection(i, 4, true) == i + 1);
    for(int i = 3; i > 0; i--) assert(cycle_selection(i, 4, false) == i - 1);

    // Seven-item list: boundaries at both ends.
    assert(cycle_selection(0, 7, false) == 6);
    assert(cycle_selection(6, 7, true) == 0);
    for(int i = 0; i < 6; i++) assert(cycle_selection(i, 7, true) == i + 1);
    for(int i = 6; i > 0; i--) assert(cycle_selection(i, 7, false) == i - 1);

    // Scroll window top: stays at 0 while the list fits or selection is inside
    // the top window, then slides down by one row per step past max_visible.
    assert(scroll_window_top(0, 3, 4) == 0);
    assert(scroll_window_top(2, 3, 4) == 0);
    assert(scroll_window_top(0, 6, 4) == 0);
    assert(scroll_window_top(3, 6, 4) == 0);
    assert(scroll_window_top(4, 6, 4) == 1);
    assert(scroll_window_top(5, 6, 4) == 2);

    printf("  -> Pass\n");
}

void test_unix_epoch_conversion() {
    printf("Running test_unix_epoch_conversion...\n");

    // Reference values cross-checked with Python's calendar.timegm().
    assert(pipeline_unix_epoch(2020, 1, 1, 0, 0, 0) == 1577836800u);
    assert(pipeline_unix_epoch(2021, 1, 1, 0, 0, 0) == 1609459200u);
    assert(pipeline_unix_epoch(2026, 7, 24, 12, 30, 15) == 1784896215u);

    // Leap-day handling: 2020 and 2024 are leap years.
    assert(pipeline_unix_epoch(2020, 2, 29, 0, 0, 0) == 1582934400u);
    assert(pipeline_unix_epoch(2020, 3, 1, 0, 0, 0) == 1583020800u);
    assert(pipeline_unix_epoch(2024, 2, 29, 0, 0, 0) == 1709164800u);

    // Century non-leap-year rule: 2100 is divisible by 100 but not 400,
    // so Feb 29 doesn't exist — the day-count arithmetic must still land
    // on the correct Mar 1 epoch (not off by the extra day 2020/2024 got).
    assert(pipeline_unix_epoch(2100, 3, 1, 0, 0, 0) == 4107542400u);

    // End-of-day / rollover.
    assert(pipeline_unix_epoch(2023, 12, 31, 23, 59, 59) == 1704067199u);

    // RTC-unset sentinel: year < 2020 returns 0, regardless of month/day.
    assert(pipeline_unix_epoch(2019, 12, 31, 23, 59, 59) == 0u);
    assert(pipeline_unix_epoch(2000, 1, 1, 0, 0, 0) == 0u);

    // Out-of-range month/day/time and impossible calendar dates (non-leap
    // Feb 29, century non-leap 2100-02-29, 30-day month day=31) return 0;
    // leap second (second=60) is accepted.
    assert(pipeline_unix_epoch(2026, 0, 15, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 13, 15, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 6, 0, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 6, 32, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 2, 29, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2100, 2, 29, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 4, 31, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 6, 15, 24, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 6, 15, 12, 60, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 6, 15, 12, 0, 61) == 0u);
    assert(pipeline_unix_epoch(2106, 3, 1, 0, 0, 0) == 0u);
    assert(pipeline_unix_epoch(2026, 6, 30, 23, 59, 60) != 0u);
    printf("  -> Pass\n");
}

void test_rel_seconds_conversion() {
    printf("Running test_rel_seconds_conversion...\n");
    // TICK_HZ=10 -> each tick is 100 ms.
    assert(pipeline_rel_seconds(0) == 0.0);
    assert(fabs(pipeline_rel_seconds(1) - 0.1) < 1e-9);
    assert(fabs(pipeline_rel_seconds(10) - 1.0) < 1e-9);
    assert(fabs(pipeline_rel_seconds(12345) - 1234.5) < 1e-9);
    printf("  -> Pass\n");
}

void test_update_graph_rings_step_at_their_own_rate() {
    printf("Running test_update_graph_rings_step_at_their_own_rate...\n");
    Pipeline p = {0};
    p.display.smoothed = 6.0f;   // constant signal; rate only depends on last write

    // Ring k takes a sample every 2^k ticks.
    for(int t = 1; t <= 16; t++) {
        pipeline_update_graph(&p);
        for(int k = 0; k < GRAPH_LEVELS; k++) {
            assert(p.graph.ring[k].head == t >> k);
        }
    }

    // Each ring's first sample: rate = 6.0 - 0 (last_smoothed primed at 0)
    // over 2^k ticks -> (6.0 / 2^k) * GRAPH_RATE_SCALE.
    for(int k = 0; k < GRAPH_LEVELS; k++) {
        float expected = (6.0f / (float)(1 << k)) * GRAPH_RATE_SCALE;
        assert(fabsf(p.graph.ring[k].buf[0] - expected) < 1e-5f);
        assert(p.graph.ring[k].last_smoothed == 6.0f);
    }
    printf("  -> Pass\n");
}

void test_update_graph_zoomed_out_ring_has_history() {
    printf("Running test_update_graph_zoomed_out_ring_has_history...\n");
    // A steady rise for longer than the 1-tick ring can hold: switching
    // to a slower ring must show real data across the whole width, not a
    // half-empty graph.
    Pipeline p = {0};
    for(int t = 0; t < GRAPH_N * 16; t++) {
        p.display.smoothed += 1.0f;
        pipeline_update_graph(&p);
    }
    for(int k = 0; k < GRAPH_LEVELS; k++) {
        const GraphRing* r = &p.graph.ring[k];
        for(int i = 1; i < GRAPH_N; i++) {   // [0] of ring 0 has the step from 0 to 1
            int idx = (r->head + i) % GRAPH_N;
            assert(fabsf(r->buf[idx] - 1.0f * GRAPH_RATE_SCALE) < 1e-4f);
        }
    }
    printf("  -> Pass\n");
}

void test_update_graph_buffer_wraparound() {
    printf("Running test_update_graph_buffer_wraparound...\n");
    Pipeline p = {0};
    p.graph.ring[0].head = GRAPH_N - 1;

    pipeline_update_graph(&p);
    assert(p.graph.ring[0].head == 0);   // wrapped past the end of the ring buffer
    printf("  -> Pass\n");
}

void test_update_graph_manual_zoom_suppresses_auto_tracking() {
    printf("Running test_update_graph_manual_zoom_suppresses_auto_tracking...\n");
    Pipeline p = {0};
    p.display.smoothed = 5.0f;
    p.graph.ring[0].last_smoothed = 5.0f;   // rate = 0, isolates the zoom logic
    p.zoom.enabled = true;
    p.zoom.manual_timeout = 5;      // still counting down after this tick (->4)
    p.zoom.level = 3.0f;
    p.zoom.peak = 10.0f;

    pipeline_update_graph(&p);

    // manual_timeout > 0 after decrement -> auto_active is false: peak and
    // level must be left completely untouched (no decay, no lerp).
    assert(p.zoom.manual_timeout == 4);
    assert(p.zoom.level == 3.0f);
    assert(p.zoom.peak == 10.0f);
    printf("  -> Pass\n");
}

void test_update_graph_manual_timeout_expiry_resets_peak() {
    printf("Running test_update_graph_manual_timeout_expiry_resets_peak...\n");
    Pipeline p = {0};
    p.display.smoothed = 0.0f;
    p.graph.ring[0].last_smoothed = 0.0f;   // rate = 0 -> isolates the zoom math
    p.zoom.enabled = true;
    p.zoom.manual_timeout = 1;      // expires on this very tick
    p.zoom.level = 2.0f;
    p.zoom.peak = 999.0f;           // stale value must be overwritten, not decayed

    pipeline_update_graph(&p);

    // Expiry resets peak so target == current level (no visual jump):
    // peak = ZOOM_TARGET_DIV / level = 80/2 = 40, then decayed once
    // (auto-zoom re-engages the same tick) -> 40 * 0.997 = 39.88.
    assert(p.zoom.manual_timeout == 0);
    assert(fabsf(p.zoom.peak - 39.88f) < 1e-2f);

    // Lerp target = 80/39.88 ~= 2.00602 -> level nudges up from 2.0.
    float expected_target = 80.0f / 39.88f;
    float expected_level = 2.0f + (expected_target - 2.0f) * ZOOM_LERP_RATE;
    assert(fabsf(p.zoom.level - expected_level) < 1e-4f);
    printf("  -> Pass\n");
}

void test_update_graph_peak_floor_clamp_and_lerp() {
    printf("Running test_update_graph_peak_floor_clamp_and_lerp...\n");
    Pipeline p = {0};
    p.display.smoothed = 0.0f;
    p.graph.ring[0].last_smoothed = 0.0f;   // rate = 0 -> newest sample is 0
    p.zoom.enabled = true;
    p.zoom.manual_timeout = 0;      // auto-zoom already active
    p.zoom.level = 2.0f;
    p.zoom.peak = ZOOM_PEAK_FLOOR;  // sitting right at the floor

    pipeline_update_graph(&p);

    // Decay (0.5 * 0.997 = 0.4985) would push peak below the floor, and
    // the newest sample (0) doesn't raise it back up -> must clamp back
    // to the floor rather than let auto-zoom over-magnify a quiet signal.
    assert(fabsf(p.zoom.peak - ZOOM_PEAK_FLOOR) < 1e-6f);

    // Target = 80/0.5 = 160, clamped to ZOOM_MAX (16) before the lerp.
    float expected_level = 2.0f + (ZOOM_MAX - 2.0f) * ZOOM_LERP_RATE;
    assert(fabsf(p.zoom.level - expected_level) < 1e-4f);

    // Same floor clamp and lerp must still advance on non-sample ticks when
    // zoomed out horizontally (graph.level > 0, where ring[level] only writes
    // every 2^level ticks).
    Pipeline p_slow = {0};
    p_slow.graph.level = 1;  // ring[1] writes on even tick counts only
    p_slow.zoom.enabled = true;
    p_slow.zoom.level = 2.0f;
    p_slow.zoom.peak = ZOOM_PEAK_FLOOR;
    pipeline_update_graph(&p_slow);  // tick 1: ring[1] does not step
    assert(fabsf(p_slow.zoom.peak - ZOOM_PEAK_FLOOR) < 1e-6f);
    assert(fabsf(p_slow.zoom.level - expected_level) < 1e-4f);

    printf("  -> Pass\n");
}

void test_update_graph_peak_tracks_rising_signal() {
    printf("Running test_update_graph_peak_tracks_rising_signal...\n");
    Pipeline p = {0};
    p.zoom.enabled = true;
    p.zoom.manual_timeout = 0;
    p.zoom.level = 1.0f;
    p.zoom.peak = 1.0f;
    p.display.smoothed = 5.0f;   // rate = 5 - 0 = 5 -> buf = 1.0 (positive)

    pipeline_update_graph(&p);

    // Decay first: 1.0 * 0.997 = 0.997. The fresh sample's magnitude (1.0)
    // exceeds that decayed value, so it replaces peak rather than the
    // decay value winning.
    assert(fabsf(p.graph.ring[0].buf[0] - 1.0f) < 1e-5f);
    assert(fabsf(p.zoom.peak - 1.0f) < 1e-5f);
    assert(p.graph.ring[0].head == 1);

    // Lerp target = 80/1.0 = 80, clamped to ZOOM_MAX (16).
    float expected_level = 1.0f + (ZOOM_MAX - 1.0f) * ZOOM_LERP_RATE;
    assert(fabsf(p.zoom.level - expected_level) < 1e-4f);
    printf("  -> Pass\n");
}

void test_conductance_conversion() {
    printf("Running test_conductance_conversion...\n");
    // $0 counts -> 0 nS
    assert(gsr_tia_counts_to_ns(0.0f) == 0.0f);
    assert(gsr_tia_counts_to_ns(-100.0f) == 0.0f);

    // Plug in clamped = 25000 -> G should be approx 9015.5 nS
    float g1 = gsr_tia_counts_to_ns(25000.0f);
    assert(fabsf(g1 - 9015.5f) < 1.0f);

    // Over-saturation clamp check (clamped to 319000 counts)
    float gMax = gsr_tia_counts_to_ns(500000.0f);
    float gExpectedMax = (319000.0f * 5000000.0f) / (15040000.0f - 319000.0f * 47.0f);
    assert(fabsf(gMax - gExpectedMax) < 1e-2f);
    printf("  -> Pass\n");
}

void test_calibration_calculations() {
    printf("Running test_calibration_calculations...\n");
    // Gain-only fit on the real calibration_wizard_compute_fit(): a device
    // (zero already removed) that reads ~4 % low across all three resistors.
    // Targets are true physical conductance: 1e9 / R_ohms.
    float measured[3]  = { 2050.0f, 9600.0f, 20500.0f };  // 470k, 100k, 47k
    float targets[3]   = { 2127.66f, 10000.0f, 21276.6f };

    float gain, r2;
    assert(calibration_wizard_compute_fit(measured, targets, &gain, &r2));
    assert(gain >= 1.03f && gain <= 1.05f);
    for(int i = 0; i < 3; i++) {
        assert(fabsf(gain * measured[i] - targets[i]) < 100.0f);
    }
    assert(r2 > 0.999f);
    printf("  gain=%.4f R²=%.6f -> Pass\n", (double)gain, (double)r2);
}

void test_csv_formatting() {
    printf("Running test_csv_formatting...\n");
    Session s = {0};
    GpsPosition pos = {0};
    // Fixed, recognizable diagnostic values (RowDiag, biomap_types.h) so
    // the expected strings below actually exercise the new columns'
    // formatting, not just leave them at zero. Distinct values across all
    // fields (3, 4, 5, 6, ... 14) so a column-order mistake in the
    // formatter would show up as a wrong-order match failure here, not a
    // false pass.
    RowDiag diag = {.tick_dt_ms = 100, .gps_rx_drops = 2, .nmea_fail = 1,
                     .gps_reinit_count = 11, .gsr_hz = 987.6f,
                     .i2c_peak_ms = 3, .rf_rssi_peak_ms = 4, .rf_retune_peak_ms = 5,
                     .flush_peak_ms = 6, .log_fill_bytes = 7, .log_fill_peak_bytes = 8,
                     .log_overflow_count = 9, .log_flush_fail_count = 10,
                     .pga_change_count = 12, .i2c_consec_fail = 13, .prealloc_ms = 14,
                     .gsr_spread_ns = 15.25f};

    // Case 1: Valid 3D GPS fix with speed and course — RF OFF (rf_rssi = NULL)
    pos.valid = true;
    pos.lat = 51.5557397;
    pos.lon = -0.0714595;
    pos.hdop = 0.9f;
    pos.pdop = 1.3f;
    pos.sats = 16;
    pos.fix_type = 3;
    pos.speed_kts = 5.25f;
    pos.course_deg = 330.2f;
    pos.hacc = 2.4f;

    // debug_fields_enabled is now a runtime Session field (Options > Debug
    // Fields, 2026-08-05), not a compile-time BIOMAP_DEBUG_FIELDS switch —
    // every case below exercises BOTH states directly, rather than only
    // whichever one the build happened to be compiled with.
    s.debug_fields_enabled = true;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 1.25, 8345.3f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4,100,2,1,11,987.6,3,4,5,6,7,8,9,10,12,13,14,15.25\n") == 0);

    s.debug_fields_enabled = false;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 1.25, 8345.3f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4\n") == 0);

    // Case 2a: nearly still — speed reported, course empty (the receiver
    // freezes course below ~0.1 m/s). The speed must still be logged.
    pos.speed_kts = 0.05f;
    pos.course_deg = NAN;

    s.debug_fields_enabled = false;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 2.50, 8350.0f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "2.50,51.5557397,-0.0714595,0.9,1.3,16,3,0.05,,8350.0,2.4\n") == 0);

    // Case 2b: Valid GPS fix but no speed/course at all — RF OFF
    pos.speed_kts = NAN;
    pos.course_deg = NAN;

    s.debug_fields_enabled = true;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 2.50, 8350.0f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "2.50,51.5557397,-0.0714595,0.9,1.3,16,3,,,8350.0,2.4,100,2,1,11,987.6,3,4,5,6,7,8,9,10,12,13,14,15.25\n") == 0);

    s.debug_fields_enabled = false;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 2.50, 8350.0f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "2.50,51.5557397,-0.0714595,0.9,1.3,16,3,,,8350.0,2.4\n") == 0);

    // Case 3: Invalid GPS fix (e.g. startup, or no fix) — RF OFF
    pos.valid = false;
    pos.hdop = 6.0f;

    s.debug_fields_enabled = true;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 3.75, 8400.0f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "3.75,,,,,,,,,8400.0,,100,2,1,11,987.6,3,4,5,6,7,8,9,10,12,13,14,15.25\n") == 0);

    s.debug_fields_enabled = false;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 3.75, 8400.0f, NULL, &diag);
    assert(strcmp(mock_logger_buf, "3.75,,,,,,,,,8400.0,\n") == 0);

    // Case 4: Valid GPS fix — RF ON (3 extra columns: raw RSSI per band)
    pos.valid = true;
    pos.hdop = 0.9f;
    pos.speed_kts = 5.25f;
    pos.course_deg = 330.2f;
    float rf_rssi[3] = {-91.5f, -88.0f, -90.5f};

    s.debug_fields_enabled = true;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 1.25, 8345.3f, rf_rssi, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4,-91.5,-88.0,-90.5,100,2,1,11,987.6,3,4,5,6,7,8,9,10,12,13,14,15.25\n") == 0);

    s.debug_fields_enabled = false;
    mock_logger_buf[0] = '\0';
    format_gps_csv_row(&s, &pos, 1.25, 8345.3f, rf_rssi, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4,-91.5,-88.0,-90.5\n") == 0);

    printf("  -> Pass\n");
}

// GSR-only mode (BioMapModeGsrOnly) has no GPS/RF pipeline, so its row is
// biomap_format_gsr_row(): two columns (timestamp,gsr_raw), plus the seven
// SD/I2C contention columns and the GSR window spread when Debug Fields is
// on. Golden strings for both states — the debug column values are the
// same distinct RowDiag markers test_csv_formatting() uses, so a
// wrong-order emit fails the match.
void test_gsr_csv_formatting() {
    printf("Running test_gsr_csv_formatting...\n");
    Session s = {0};
    RowDiag diag = {.tick_dt_ms = 100, .gps_rx_drops = 2, .nmea_fail = 1,
                     .gps_reinit_count = 11, .gsr_hz = 987.6f,
                     .i2c_peak_ms = 3, .rf_rssi_peak_ms = 4, .rf_retune_peak_ms = 5,
                     .flush_peak_ms = 6, .log_fill_bytes = 7, .log_fill_peak_bytes = 8,
                     .log_overflow_count = 9, .log_flush_fail_count = 10,
                     .pga_change_count = 12, .i2c_consec_fail = 13, .prealloc_ms = 14,
                     .gsr_spread_ns = 15.25f};

    s.debug_fields_enabled = true;
    mock_logger_buf[0] = '\0';
    format_gsr_csv_row(&s, 1.25, 8345.3f, &diag);
    assert(strcmp(mock_logger_buf, "1.25,8345.3,7,8,9,10,12,13,14,15.25\n") == 0);

    s.debug_fields_enabled = false;
    mock_logger_buf[0] = '\0';
    format_gsr_csv_row(&s, 2.50, 8350.0f, &diag);
    assert(strcmp(mock_logger_buf, "2.50,8350.0\n") == 0);

    // Buffer too small -> -1, never a truncated row.
    char tiny[8];
    assert(biomap_format_gsr_row(tiny, sizeof(tiny), true, 1.25, 8345.3f, NULL, &diag) == -1);

    printf("  -> Pass\n");
}

// "# GSR Bias" header line (biomap_format_gsr_bias_line): golden strings
// for an accepted reading, an out-of-range one (measured and used differ),
// a failed check ("none"), and a buffer too small.
void test_gsr_bias_line_formatting() {
    printf("Running test_gsr_bias_line_formatting...\n");
    char buf[64];
    assert(biomap_format_gsr_bias_line(buf, sizeof(buf), 0.4975f, 0.4975f) > 0);
    assert(strcmp(buf, "# GSR Bias: measured_mv:497.5,used_mv:497.5\n") == 0);
    assert(biomap_format_gsr_bias_line(buf, sizeof(buf), 0.438f, 0.5f) > 0);
    assert(strcmp(buf, "# GSR Bias: measured_mv:438.0,used_mv:500.0\n") == 0);
    assert(biomap_format_gsr_bias_line(buf, sizeof(buf), NAN, 0.4975f) > 0);
    assert(strcmp(buf, "# GSR Bias: measured_mv:none,used_mv:497.5\n") == 0);
    char tiny[16];
    assert(biomap_format_gsr_bias_line(tiny, sizeof(tiny), 0.5f, 0.5f) == -1);
    printf("  -> Pass\n");
}

// Recording file name start-time part (biomap_format_file_stamp): zero-
// padded, largest unit first, no ":" (not allowed in FAT names), and a
// buffer one byte too small is refused rather than cut short.
void test_file_stamp_formatting() {
    printf("Running test_file_stamp_formatting...\n");
    char buf[24];
    assert(biomap_format_file_stamp(buf, sizeof(buf), 2026, 11, 19, 14, 32, 5) == 19);
    assert(strcmp(buf, "2026-11-19_14-32-05") == 0);
    assert(biomap_format_file_stamp(buf, sizeof(buf), 2027, 1, 2, 3, 4, 5) == 19);
    assert(strcmp(buf, "2027-01-02_03-04-05") == 0);
    char tiny[19];
    assert(biomap_format_file_stamp(tiny, sizeof(tiny), 2026, 11, 19, 14, 32, 5) == -1);
    printf("  -> Pass\n");
}

// "# HardwareAddress" value (biomap_format_mac): upper-case, zero-padded,
// first byte first, and a buffer one byte too small is refused.
void test_mac_formatting() {
    printf("Running test_mac_formatting...\n");
    const uint8_t mac[6] = {0xdc, 0x54, 0x75, 0x0c, 0x2a, 0x03};
    char buf[18];
    assert(biomap_format_mac(buf, sizeof(buf), mac) == 17);
    assert(strcmp(buf, "DC:54:75:0C:2A:03") == 0);
    char tiny[17];
    assert(biomap_format_mac(tiny, sizeof(tiny), mac) == -1);
    printf("  -> Pass\n");
}

// The calibration wizard and the 0.5 V bias correction stack: the wizard
// measures the open-circuit zero, then fits a gain on bias-corrected,
// zero-removed readings (gsr_sensor_get_raw() with gain 1); recordings do
// the same, then apply the gain. So a calibration made at one bias stays
// right at another. Simulated board: what the ADC reports for skin
// resistance rs at true bias vb, with the given op-amp input offset,
// gain/safety resistor errors and ADC gain error; the bias reading goes
// through the same ADC. Real formula (gsr_tia_counts_to_ns_at_bias) and real
// fit (calibration_wizard_compute_fit) throughout.
// cal47_tol: how far the wizard's "47k" resistor is from 47 kΩ (0.001 = +0.1 %,
// the part tolerance); the fit still assumes exactly 47k.
typedef struct { float rf, rser, vos, gadc, cal47_tol; } SimBoard;

static float sim_counts(const SimBoard* b, float rs, float vb) {
    float i = (vb + b->vos) / (rs + b->rser);           // skin sees the TIA input, bias + offset
    return b->gadc * (b->vos + i * b->rf) / 7.8125e-6f;  // ADC: V_out − V_bias, in normalised units
}

// Open circuit: no skin current, so the ADC sees only the op-amp offset.
static float sim_zero_counts(const SimBoard* b) {
    return b->gadc * b->vos / 7.8125e-6f;
}

// % error of a reading of resistance rs at bias vb after calibrating at vb_cal.
// correct = false is the old firmware: no bias correction anywhere.
static float sim_cal_error_pct(const SimBoard* b, bool correct, float vb_cal, float vb, float rs) {
    const float r[CAL_POINTS] = { 470000.0f, 100000.0f, 47000.0f };
    const float t[CAL_POINTS] = { 1e9f / 470000.0f, 1e9f / 100000.0f, 1e9f / 47000.0f };
    const float r_real[CAL_POINTS] = { r[0], r[1], r[2] * (1.0f + b->cal47_tol) };
    float zero = sim_zero_counts(b);
    float m[CAL_POINTS], gain, r2;
    for(int i = 0; i < CAL_POINTS; i++) {
        float scale = correct ? b->gadc * vb_cal / GSR_BIAS_NOMINAL_V : 1.0f;
        m[i] = gsr_tia_counts_to_ns_at_bias(sim_counts(b, r_real[i], vb_cal) - zero, scale);
    }
    calibration_wizard_compute_fit(m, t, &gain, &r2);
    float scale = correct ? b->gadc * vb / GSR_BIAS_NOMINAL_V : 1.0f;
    float ns = gain * gsr_tia_counts_to_ns_at_bias(sim_counts(b, rs, vb) - zero, scale);
    float truth = 1e9f / rs;
    return (ns - truth) / truth * 100.0f;
}

void test_bias_correction_stacks_with_calibration() {
    printf("Running test_bias_correction_stacks_with_calibration...\n");
    const float vb_cal = 0.4975f, vb_rec = 0.5075f;  // calibrated at one bias, recorded 2 % higher
    const float rs_list[] = { 470000.0f, 220000.0f, 100000.0f, 47000.0f };

    // New boards (OPA2333, offset ~10 µV ≈ 0): 0.2 % gain resistor, 1 % safety
    // resistors, 0.1 % ADC gain. The calibrated result must not depend on
    // the bias at all — and the old firmware's is off by ~2 %.
    SimBoard board = { 47000.0f * 1.002f, 9400.0f * 1.01f, 0.0f, 1.001f, 0.0f };
    for(size_t i = 0; i < sizeof(rs_list) / sizeof(rs_list[0]); i++) {
        float at_cal = sim_cal_error_pct(&board, true, vb_cal, vb_cal, rs_list[i]);
        float at_rec = sim_cal_error_pct(&board, true, vb_cal, vb_rec, rs_list[i]);
        float old    = sim_cal_error_pct(&board, false, vb_cal, vb_rec, rs_list[i]);
        printf("  %4.0fk: new %+.3f%% at cal bias, %+.3f%% at +2%% bias; old %+.2f%%\n",
               (double)(rs_list[i] / 1000.0f), (double)at_cal, (double)at_rec, (double)old);
        assert(fabsf(at_rec - at_cal) < 0.01f);
        assert(fabsf(at_rec) < 0.2f);
        assert(fabsf(old) > 1.5f);
    }

    // Prototype (MCP6002, offset up to a few mV): the skin sees bias + offset
    // but only the bias is measured, so a little dependence remains — still
    // far under the old firmware's.
    board.vos = 0.002f;
    for(size_t i = 0; i < sizeof(rs_list) / sizeof(rs_list[0]); i++) {
        float at_rec = sim_cal_error_pct(&board, true, vb_cal, vb_rec, rs_list[i]);
        float old    = sim_cal_error_pct(&board, false, vb_cal, vb_rec, rs_list[i]);
        printf("  %4.0fk with 2 mV offset: new %+.3f%%, old %+.2f%%\n",
               (double)(rs_list[i] / 1000.0f), (double)at_rec, (double)old);
        assert(fabsf(at_rec) < 0.2f);
        assert(fabsf(old) > 1.5f);
    }

    // The same prototype at high resistances, far beyond the calibration
    // points, with the 47k calibration resistor 0.1 % off (its tolerance).
    // A 2 mV offset is ~256 counts (~85 nS), most of a 9 MΩ reading
    // (111 nS). The earlier gain+offset fit guessed that offset by extending
    // a line from the calibration points to 0, and this 0.1 % alone moved
    // 9 MΩ by ~6 nS (~5 %). With the open-circuit zero removed before the
    // conversion and a gain-only fit, it must stay within 1 %.
    board.cal47_tol = 0.001f;
    const float rs_high[] = { 1e6f, 4.7e6f, 9e6f };
    for(size_t i = 0; i < sizeof(rs_high) / sizeof(rs_high[0]); i++) {
        float err = sim_cal_error_pct(&board, true, vb_cal, vb_cal, rs_high[i]);
        printf("  %4.1fM with 2 mV offset: %+.3f%%\n", (double)(rs_high[i] / 1e6f), (double)err);
        assert(fabsf(err) < 1.0f);
    }
    printf("  -> Pass\n");
}

// Counts comma-separated fields in a CSV header or row string — works for
// either since both end in a trailing '\n' this simply doesn't count as a
// field separator. `n` fields means `n-1` commas, so this returns
// (comma count + 1).
static int count_csv_columns(const char* s) {
    int columns = 1;
    for(const char* p = s; *p; p++) {
        if(*p == ',') columns++;
    }
    return columns;
}

// Regression test for a real bug (2026-08-03): BIOMAP_CSV_COLS_GPS_GSR_* /
// _GPS_GSR_RF_* (biomap_config.h) are a SEPARATE literal from the printf
// format string in format_gps_csv_row() below — biomap_config.h's own doc
// comment says "must stay in sync" but nothing enforced that. The three
// peak_ms columns were added to the row formatter without updating these
// header strings, so recorded files would have shipped with a header
// listing 4 diagnostic columns while every row actually carried 7 — silent
// on its own, but csv.DictReader (analyze_track.py) and the JS analyzer
// both map columns by name from the header row, so the trailing rssi_815/
// 868/915 columns would have been misread as soon as row width outran
// what the header claimed. A column NAME/order check would also catch
// this, but would need to duplicate the exact column list here and go
// stale itself; comparing counts against a row this same test just
// generated is the direct version of the property that actually broke —
// "the header promises exactly as many fields as a row delivers".
static void test_csv_header_matches_row_column_count(void) {
    printf("Running test_csv_header_matches_row_column_count...\n");
    Session s = {0};
    GpsPosition pos = {0};
    pos.valid = true;
    pos.lat = 51.5557397;
    pos.lon = -0.0714595;
    pos.hdop = 0.9f;
    pos.pdop = 1.3f;
    pos.sats = 16;
    pos.fix_type = 3;
    pos.speed_kts = 5.25f;
    pos.course_deg = 330.2f;
    pos.hacc = 2.4f;
    RowDiag diag = {.tick_dt_ms = 100, .gps_rx_drops = 2, .nmea_fail = 1,
                     .gps_reinit_count = 11, .gsr_hz = 987.6f,
                     .i2c_peak_ms = 3, .rf_rssi_peak_ms = 4, .rf_retune_peak_ms = 5,
                     .flush_peak_ms = 6, .log_fill_bytes = 7, .log_fill_peak_bytes = 8,
                     .log_overflow_count = 9, .log_flush_fail_count = 10,
                     .pga_change_count = 12, .i2c_consec_fail = 13, .prealloc_ms = 14,
                     .gsr_spread_ns = 15.25f};

    float rf_rssi[3] = {-91.5f, -88.0f, -90.5f};

    // debug_fields_enabled is a runtime Session field now (Options > Debug
    // Fields) — check both states against their matching _PROD/_DEBUG
    // header macro (biomap_config.h), not just whichever the build was
    // compiled with.
    for(int debug = 0; debug <= 1; debug++) {
        s.debug_fields_enabled = (bool)debug;

        mock_logger_buf[0] = '\0';
        format_gps_csv_row(&s, &pos, 1.25, 8345.3f, NULL, &diag);
        int row_cols_no_rf = count_csv_columns(mock_logger_buf);
        int header_cols_no_rf = count_csv_columns(
            debug ? BIOMAP_CSV_COLS_GPS_GSR_DEBUG : BIOMAP_CSV_COLS_GPS_GSR_PROD);
        printf("  GPS_GSR (debug=%d): header=%d row=%d\n", debug, header_cols_no_rf, row_cols_no_rf);
        assert(header_cols_no_rf == row_cols_no_rf);

        mock_logger_buf[0] = '\0';
        format_gps_csv_row(&s, &pos, 1.25, 8345.3f, rf_rssi, &diag);
        int row_cols_rf = count_csv_columns(mock_logger_buf);
        int header_cols_rf = count_csv_columns(
            debug ? BIOMAP_CSV_COLS_GPS_GSR_RF_DEBUG : BIOMAP_CSV_COLS_GPS_GSR_RF_PROD);
        printf("  GPS_GSR_RF (debug=%d): header=%d row=%d\n", debug, header_cols_rf, row_cols_rf);
        assert(header_cols_rf == row_cols_rf);
    }

    // GSR-only mode: same "header promises exactly as many fields as a row
    // delivers" property, against a row this test just generated.
    for(int debug = 0; debug <= 1; debug++) {
        s.debug_fields_enabled = (bool)debug;
        mock_logger_buf[0] = '\0';
        format_gsr_csv_row(&s, 1.25, 8345.3f, &diag);
        int row_cols = count_csv_columns(mock_logger_buf);
        int header_cols = count_csv_columns(
            debug ? BIOMAP_CSV_COLS_GSR_ONLY_DEBUG : BIOMAP_CSV_COLS_GSR_ONLY_PROD);
        printf("  GSR_ONLY (debug=%d): header=%d row=%d\n", debug, header_cols, row_cols);
        assert(header_cols == row_cols);
    }

    // A device with a motion sensor: six more fields in every row, and the
    // header's six more names. build_header() (biomap_session.c) puts the
    // names where each _PROD line ends, so each _DEBUG line has to begin
    // with its _PROD line.
    MotionRow motion = {{1.0f, 2.0f, 3.0f}, {0.1f, 0.2f, 0.3f}};
    int motion_cols = count_csv_columns(BIOMAP_CSV_COLS_MOTION) - 1;  // it starts with a comma
    assert(motion_cols == 6);
    for(int debug = 0; debug <= 1; debug++) {
        s.debug_fields_enabled = (bool)debug;
        format_gps_csv_row_motion(&s, &pos, 1.25, 8345.3f, rf_rssi, &motion, &diag);
        int with = count_csv_columns(mock_logger_buf);
        format_gps_csv_row(&s, &pos, 1.25, 8345.3f, rf_rssi, &diag);
        assert(with == count_csv_columns(mock_logger_buf) + motion_cols);
        format_gsr_csv_row_motion(&s, 1.25, 8345.3f, &motion, &diag);
        with = count_csv_columns(mock_logger_buf);
        format_gsr_csv_row(&s, 1.25, 8345.3f, &diag);
        assert(with == count_csv_columns(mock_logger_buf) + motion_cols);
    }
    const char* pairs[][2] = {
        {BIOMAP_CSV_COLS_GPS_GSR_PROD, BIOMAP_CSV_COLS_GPS_GSR_DEBUG},
        {BIOMAP_CSV_COLS_GPS_GSR_RF_PROD, BIOMAP_CSV_COLS_GPS_GSR_RF_DEBUG},
        {BIOMAP_CSV_COLS_GSR_ONLY_PROD, BIOMAP_CSV_COLS_GSR_ONLY_DEBUG},
    };
    for(size_t i = 0; i < sizeof(pairs) / sizeof(pairs[0]); i++) {
        size_t own = strlen(pairs[i][0]) - 1;
        assert(pairs[i][0][own] == '\n');
        assert(strncmp(pairs[i][0], pairs[i][1], own) == 0);
        assert(pairs[i][1][own] == ',');
    }

    printf("  -> Pass\n");
}

// biomap_format_gps_row() must return -1 (never a truncated row) when the
// output buffer is too small, and never write past `cap`. append_gps_csv_row()
// in core/biomap_session.c turns that -1 into a false return so the caller can
// count it as a batch overflow instead of committing a half-built row. The
// four overflow guards (base row / RF suffix / motion suffix / debug columns)
// are checked by shrinking `cap` to just below the length each stage needs.
static void test_csv_row_overflow_returns_negative(void) {
    printf("Running test_csv_row_overflow_returns_negative...\n");
    GpsPosition pos = {0};
    pos.valid = true;
    pos.lat = 51.5557397; pos.lon = -0.0714595;
    pos.hdop = 0.9f; pos.pdop = 1.3f; pos.sats = 16; pos.fix_type = 3;
    pos.speed_kts = 5.25f; pos.course_deg = 330.2f; pos.hacc = 2.4f;
    RowDiag diag = {.tick_dt_ms = 100, .gsr_hz = 987.6f, .prealloc_ms = 14};
    float rf_rssi[3] = {-91.5f, -88.0f, -90.5f};
    MotionRow motion = {{-12.0f, 34.0f, -1027.0f}, {0.25f, -1.5f, 12.75f}};

    char big[512];

    // For each variant: measure the exact content length with a roomy
    // buffer, then a buffer of exactly that many bytes must fail (no room
    // for the NUL) and one byte more must succeed.
    struct { bool debug; const float* rf; const MotionRow* motion; const char* label; } cases[] = {
        {false, NULL,    NULL,    "base"},
        {true,  NULL,    NULL,    "base+debug"},
        {false, rf_rssi, NULL,    "base+rf"},
        {true,  rf_rssi, NULL,    "base+rf+debug"},
        {false, NULL,    &motion, "base+motion"},
        {true,  rf_rssi, &motion, "everything"},
    };
    for(size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        int len = biomap_format_gps_row(big, sizeof(big), cases[i].debug,
                                        &pos, 1.25, 8345.3f, cases[i].rf, cases[i].motion, &diag);
        assert(len > 0 && (size_t)len < sizeof(big));

        char tight[512];
        memset(tight, 0x7f, sizeof(tight));  // sentinel to catch any over-write
        assert(biomap_format_gps_row(tight, (size_t)len, cases[i].debug,
                                     &pos, 1.25, 8345.3f, cases[i].rf, cases[i].motion, &diag) == -1);
        assert(tight[len] == 0x7f);  // nothing written at or past cap

        assert(biomap_format_gps_row(tight, (size_t)len + 1, cases[i].debug,
                                     &pos, 1.25, 8345.3f, cases[i].rf, cases[i].motion, &diag) == len);
        printf("  %-14s len=%d: cap=%d -> -1, cap=%d -> %d\n",
               cases[i].label, len, len, len + 1, len);
    }

    // Degenerate: a buffer far too small even for the first snprintf.
    char tiny[8];
    assert(biomap_format_gps_row(tiny, sizeof(tiny), false,
                                 &pos, 1.25, 8345.3f, NULL, NULL, &diag) == -1);

    printf("  -> Pass\n");
}

// The widest row a recording can hold, every column at once and each as
// long as it gets in use: a day-long recording, the sensor at the ends of
// its ranges (motion_sums.h), counters in the millions. It must fit the
// session's row buffer, BIOMAP_ROW_MAX.
static void test_widest_row_fits(void) {
    printf("Running test_widest_row_fits...\n");
    GpsPosition pos = {0};
    pos.valid = true;
    pos.lat = -89.9999999; pos.lon = -179.9999999;
    pos.hdop = 99.9f; pos.pdop = 99.9f; pos.sats = 99; pos.fix_type = 3;
    pos.speed_kts = 999.99f; pos.course_deg = 359.9f; pos.hacc = 999.9f;
    RowDiag diag = {.tick_dt_ms = 99999, .gps_rx_drops = 9999999, .nmea_fail = 9999999,
                    .gps_reinit_count = 9999, .gsr_hz = 9999.9f, .i2c_peak_ms = 99999,
                    .rf_rssi_peak_ms = 99999, .rf_retune_peak_ms = 99999,
                    .flush_peak_ms = 99999, .log_fill_bytes = 999999,
                    .log_fill_peak_bytes = 999999, .log_overflow_count = 9999999,
                    .log_flush_fail_count = 9999999, .pga_change_count = 999,
                    .i2c_consec_fail = 9999999, .prealloc_ms = 99999,
                    .gsr_spread_ns = 99999.99f};
    float rf_rssi[3] = {-130.5f, -130.5f, -130.5f};
    MotionRow motion = {{-16384.0f, -16384.0f, -16384.0f}, {-2000.0f, -2000.0f, -2000.0f}};
    char row[BIOMAP_ROW_MAX];
    int len = biomap_format_gps_row(row, sizeof(row), true, &pos, 86400.0, 99999.9f,
                                    rf_rssi, &motion, &diag);
    printf("  widest row: %d bytes of %d\n", len, BIOMAP_ROW_MAX);
    assert(len > 0);
    printf("  -> Pass\n");
}

// The six motion columns (a device with a motion sensor): after the mode's
// own columns and the radio's, before the debug columns. Pull to 1 mg,
// turning to 0.01 °/s, and empty where the sensor gave no reading.
static void test_csv_motion_columns(void) {
    printf("Running test_csv_motion_columns...\n");
    Session s = {0};
    GpsPosition pos = {0};
    pos.valid = true;
    pos.lat = 51.5557397; pos.lon = -0.0714595;
    pos.hdop = 0.9f; pos.pdop = 1.3f; pos.sats = 16; pos.fix_type = 3;
    pos.speed_kts = 5.25f; pos.course_deg = 330.2f; pos.hacc = 2.4f;
    RowDiag diag = {.tick_dt_ms = 100, .gps_rx_drops = 2, .nmea_fail = 1,
                     .gps_reinit_count = 11, .gsr_hz = 987.6f,
                     .i2c_peak_ms = 3, .rf_rssi_peak_ms = 4, .rf_retune_peak_ms = 5,
                     .flush_peak_ms = 6, .log_fill_bytes = 7, .log_fill_peak_bytes = 8,
                     .log_overflow_count = 9, .log_flush_fail_count = 10,
                     .pga_change_count = 12, .i2c_consec_fail = 13, .prealloc_ms = 14,
                     .gsr_spread_ns = 15.25f};
    MotionRow motion = {{-12.4f, 33.6f, -1026.9f}, {0.254f, -1.5f, 12.746f}};

    s.debug_fields_enabled = false;
    format_gps_csv_row_motion(&s, &pos, 1.25, 8345.3f, NULL, &motion, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4,"
                                   "-12,34,-1027,0.25,-1.50,12.75\n") == 0);

    s.debug_fields_enabled = true;
    format_gps_csv_row_motion(&s, &pos, 1.25, 8345.3f, NULL, &motion, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4,"
                                   "-12,34,-1027,0.25,-1.50,12.75,"
                                   "100,2,1,11,987.6,3,4,5,6,7,8,9,10,12,13,14,15.25\n") == 0);

    // No fix: the GPS columns empty, the motion columns still there.
    pos.valid = false;
    s.debug_fields_enabled = false;
    format_gps_csv_row_motion(&s, &pos, 3.75, 8400.0f, NULL, &motion, &diag);
    assert(strcmp(mock_logger_buf, "3.75,,,,,,,,,8400.0,,-12,34,-1027,0.25,-1.50,12.75\n") == 0);

    // After the radio's columns.
    pos.valid = true;
    float rf_rssi[3] = {-91.5f, -88.0f, -90.5f};
    format_gps_csv_row_motion(&s, &pos, 1.25, 8345.3f, rf_rssi, &motion, &diag);
    assert(strcmp(mock_logger_buf, "1.25,51.5557397,-0.0714595,0.9,1.3,16,3,5.25,330.2,8345.3,2.4,"
                                   "-91.5,-88.0,-90.5,-12,34,-1027,0.25,-1.50,12.75\n") == 0);

    // GSR Only.
    format_gsr_csv_row_motion(&s, 2.50, 8350.0f, &motion, &diag);
    assert(strcmp(mock_logger_buf, "2.50,8350.0,-12,34,-1027,0.25,-1.50,12.75\n") == 0);
    s.debug_fields_enabled = true;
    format_gsr_csv_row_motion(&s, 2.50, 8350.0f, &motion, &diag);
    assert(strcmp(mock_logger_buf, "2.50,8350.0,-12,34,-1027,0.25,-1.50,12.75,"
                                   "7,8,9,10,12,13,14,15.25\n") == 0);

    // No reading since the row before: empty fields, the same count. The
    // pull and the turning can each be missing on their own.
    MotionRow none = {{NAN, NAN, NAN}, {NAN, NAN, NAN}};
    s.debug_fields_enabled = false;
    format_gsr_csv_row_motion(&s, 2.60, 8350.0f, &none, &diag);
    assert(strcmp(mock_logger_buf, "2.60,8350.0,,,,,,\n") == 0);
    MotionRow no_gyro = {{1.0f, 2.0f, 3.0f}, {NAN, NAN, NAN}};
    format_gsr_csv_row_motion(&s, 2.70, 8350.0f, &no_gyro, &diag);
    assert(strcmp(mock_logger_buf, "2.70,8350.0,1,2,3,,,\n") == 0);

    // Tiny negative readings round to 0 / 0.00 (never -0 / -0.00), and
    // non-finite values other than NAN also become empty fields.
    MotionRow tiny_neg = {{-0.24f, -0.0f, -0.49f}, {-0.004f, -0.0f, INFINITY}};
    format_gsr_csv_row_motion(&s, 2.80, 8350.0f, &tiny_neg, &diag);
    assert(strcmp(mock_logger_buf, "2.80,8350.0,0,0,0,0.00,0.00,\n") == 0);

    // Too small a buffer for the motion columns: -1, never half a row.
    char tight[24];
    assert(biomap_format_gsr_row(tight, sizeof(tight), false, 2.50, 8350.0f, &motion, &diag) == -1);

    printf("  -> Pass\n");
}



void test_nmea_parsing() {
    printf("Running test_nmea_parsing...\n");
    // $GNGGA sentence with valid coordinates:
    // Latitude: 5133.34438 N -> 51.5557397 N
    // Longitude: 00004.28757 W -> -0.0714595 W
    // Checksum corrected to the actual XOR (6C) — this test calls
    // minmea_parse_gga() directly so an invalid checksum here wouldn't
    // have failed the test, but it's worth being right regardless.
    const char* gga_sentence = "$GNGGA,203337.00,5133.34438,N,00004.28757,W,1,16,0.9,123.4,M,45.6,M,,*6C";
    
    struct minmea_sentence_gga frame;
    bool parsed = minmea_parse_gga(&frame, gga_sentence);
    assert(parsed == true);
    
    // Coordinates: gps_uart.c's double-precision converter is static to
    // that module, so tests/test_gps_uart.c checks it through the real
    // driver (test_gga_updates_status, same sentence and expected values).
    assert(frame.fix_quality == 1);
    assert(frame.satellites_tracked == 16);

    float hdop = minmea_tofloat(&frame.hdop);
    assert(fabsf(hdop - 0.9f) < 1e-4f);
    printf("  -> Pass\n");
}

// Void-returning wrapper over the REAL fit (biomap_format.c) for the
// correctness tests below that only care about gain/r², not the validity
// gate. Routes through shipping code instead of a copy.
static void cal_fit(const float measured[CAL_POINTS],
                    const float targets[CAL_POINTS],
                    float* gain, float* r2) {
    (void)calibration_wizard_compute_fit(measured, targets, gain, r2);
}

void test_calibration_fit_reports_values_on_bounds_failure() {
    printf("Running test_calibration_fit_reports_values_on_bounds_failure...\n");
    // Device reads ~6x high on every point -> gain far above the 5.0x
    // ceiling -> compute_fit must return false, but must still report the
    // actual (out-of-range) gain/R^2 rather than leaving them unset.
    float targets[3]  = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };
    float measured[3] = { targets[0] / 6.0f, targets[1] / 6.0f, targets[2] / 6.0f };

    // Poison the outputs first, like uninitialised/stale WizardState fields.
    float gain = -999.0f, r2 = -999.0f;
    bool ok = calibration_wizard_compute_fit(measured, targets, &gain, &r2);

    assert(ok == false);               // correctly rejected (gain ~6.0x > 5.0x)
    assert(gain > 5.0f);               // real computed gain, not left at -999
    assert(r2 > 0.95f);                // fit is actually linear (R^2 near 1) —
                                        // it's the gain bound that fails it, and
                                        // that distinction is only visible if
                                        // the outputs were actually populated.
    printf("  gain=%.4f R²=%.6f (rejected, values reported) -> Pass\n",
           (double)gain, (double)r2);
}

// ── Calibration correctness tests ─────────────────────────────────────

void test_calibration_identity() {
    printf("Running test_calibration_identity...\n");
    // Perfect device: measured == target → gain=1, R²=1
    float measured[3] = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };
    float targets[3]  = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };

    float gain, r2;
    cal_fit(measured, targets, &gain, &r2);

    assert(fabsf(gain - 1.0f) < 1e-4f);
    assert(r2 > 0.9999f);
    printf("  gain=%.4f R²=%.6f -> Pass\n", (double)gain, (double)r2);
}

void test_calibration_scaled_device() {
    printf("Running test_calibration_scaled_device...\n");
    // Device reads exactly 10 % low: measured = 0.9 * target
    const float targets[3] = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };
    float measured[3];
    for(int i = 0; i < 3; i++) measured[i] = targets[i] * 0.9f;

    float gain, r2;
    cal_fit(measured, targets, &gain, &r2);

    // gain = 1/0.9 ≈ 1.111
    assert(gain > 1.10f && gain < 1.12f);
    assert(r2 > 0.999f);

    // Calibrated values should recover the targets
    for(int i = 0; i < 3; i++) {
        assert(fabsf(gain * measured[i] - targets[i]) < 1.0f);
    }
    printf("  gain=%.4f R²=%.6f -> Pass\n", (double)gain, (double)r2);
}

// The fit has no offset term: a constant nS offset left in the readings is
// NOT absorbed (that is the open-circuit zero step's job, before the fit).
// A +500 nS offset on readings is fitted as a slightly low gain, leaving the
// 470k point badly out — proof the fit isn't silently extending a line to 0.
void test_calibration_fit_has_no_offset() {
    printf("Running test_calibration_fit_has_no_offset...\n");
    const float targets[3] = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };
    float measured[3];
    for(int i = 0; i < 3; i++) measured[i] = targets[i] + 500.0f;

    float gain, r2;
    cal_fit(measured, targets, &gain, &r2);

    assert(gain < 1.0f);
    assert(gain * measured[0] - targets[0] > 200.0f);  // 470k still reads far high
    assert(targets[2] - gain * measured[2] > 1000.0f); // and 47k reads far low
    printf("  gain=%.4f, 470k reads %+.0f nS, 47k reads %+.0f nS -> Pass\n",
           (double)gain, (double)(gain * measured[0] - targets[0]),
           (double)(gain * measured[2] - targets[2]));
}

void test_calibration_equal_weight() {
    printf("Running test_calibration_equal_weight...\n");
    const float targets[3] = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };
    // 470k reads 1% low, 100k exact, 47k 1% high (ratios: 0.99, 1.00, 1.01).
    // Equal relative weighting gives gain ~1.000 (unweighted OLS would give
    // ~0.992, dominated 81% by 47k).
    float measured[3] = { targets[0] * 0.99f, targets[1] * 1.00f, targets[2] * 1.01f };
    float gain, r2;
    assert(calibration_wizard_compute_fit(measured, targets, &gain, &r2));
    assert(fabsf(gain - 1.0f) < 0.001f);
    printf("  gain=%.5f R²=%.6f -> Pass\n", (double)gain, (double)r2);
}

void test_calibration_nonlinear_reject() {
    printf("Running test_calibration_nonlinear_reject...\n");
    // Non-monotonic device: the "high" (47k) resistor reads BELOW the
    // "mid" (100k) resistor, which no linear device can reproduce — poor R².
    // The production gate (calibration_wizard_compute_fit) requires R^2 >= 0.95.
    float measured[3] = { 2000.0f, 10000.0f, 9000.0f };   // non-monotonic
    float targets[3]  = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };

    float gain, r2;
    cal_fit(measured, targets, &gain, &r2);

    // R² must be < 0.95 (fails the production linearity gate)
    assert(r2 < 0.95f);
    printf("  R²=%.6f (< 0.95, rejected as expected) -> Pass\n", (double)r2);
}

void test_calibration_degenerate_input() {
    printf("Running test_calibration_degenerate_input...\n");
    // Every measurement 0 nS → no gain exists → fit rejected with defaults
    float measured[3] = { 0.0f, 0.0f, 0.0f };
    float targets[3]  = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };

    float gain, r2;
    bool ok = calibration_wizard_compute_fit(measured, targets, &gain, &r2);

    assert(!ok);
    assert(gain == 1.0f);
    assert(r2 == 0.0f);
    printf("  gain=%.4f R²=%.6f -> Pass\n", (double)gain, (double)r2);
}

// The fit's validity gates, on the real calibration_wizard_compute_fit():
// gain in [CAL_GAIN_MIN, CAL_GAIN_MAX], R² >= 0.95. Gain too high is covered by
// test_calibration_fit_reports_values_on_bounds_failure.
void test_calibration_fit_gates() {
    printf("Running test_calibration_fit_gates...\n");
    const float targets[3] = { CAL_TARGET_470K, CAL_TARGET_100K, CAL_TARGET_47K };
    float measured[3];
    float gain, r2;

    // Reads 10 % low: well inside every gate -> accepted.
    for(int i = 0; i < 3; i++) measured[i] = targets[i] * 0.9f;
    assert(calibration_wizard_compute_fit(measured, targets, &gain, &r2));

    // Reads 6x low -> gain ~6 > CAL_GAIN_MAX, perfectly linear -> rejected.
    for(int i = 0; i < 3; i++) measured[i] = targets[i] / 6.0f;
    assert(!calibration_wizard_compute_fit(measured, targets, &gain, &r2));
    assert(gain > CAL_GAIN_MAX && r2 > 0.95f);

    // Reads 4x high -> gain 0.25, just inside CAL_GAIN_MIN -> accepted.
    for(int i = 0; i < 3; i++) measured[i] = targets[i] * 4.0f;
    assert(calibration_wizard_compute_fit(measured, targets, &gain, &r2));
    assert(gain > CAL_GAIN_MIN);

    // Non-monotonic -> R² < 0.95 -> rejected.
    measured[0] = 2000.0f; measured[1] = 10000.0f; measured[2] = 9000.0f;
    assert(!calibration_wizard_compute_fit(measured, targets, &gain, &r2));
    assert(r2 < 0.95f);
    printf("  -> Pass\n");
}

void test_calibration_noise_grade() {
    printf("Running test_calibration_noise_grade...\n");
    // Thresholds from biomap_config.h: CAL_NOISE_EXCELLENT_NS = 2.0,
    // CAL_NOISE_ACCEPTABLE_NS = 10.0 (0.002 µS / 0.010 µS on the datasheet's
    // µS scale).
    assert(calibration_noise_grade(0.0f) == CalNoiseExcellent);
    assert(calibration_noise_grade(1.9f) == CalNoiseExcellent);

    // Boundary: exactly at the Excellent ceiling falls into Acceptable.
    assert(calibration_noise_grade(2.0f) == CalNoiseAcceptable);
    assert(calibration_noise_grade(9.9f) == CalNoiseAcceptable);

    // Boundary: exactly at the Acceptable ceiling fails as Poor.
    assert(calibration_noise_grade(10.0f) == CalNoisePoor);
    assert(calibration_noise_grade(500.0f) == CalNoisePoor);
    printf("  -> Pass\n");
}

// ── Calibration / settings persistence ────────────────────────────────
// All against the real record checks in biomap_format.c — the same calls
// biomap_load_calibration() / biomap_load_settings() make on a file read
// back from the SD card.

static BioMapCalibration valid_cal_record(void) {
    const float noise[CAL_POINTS] = {0.5f, 2.0f, 4.5f};
    return biomap_calibration_make(0.98f, -313.0f, 1700000000u, 0.991f, noise);
}

// Re-seal after an edit so only the value check can reject it.
static CalRecordStatus check_resealed(BioMapCalibration cal) {
    cal.checksum = biomap_calibration_checksum(&cal);
    return biomap_calibration_check(&cal);
}

void test_cal_checksum_covers_every_field() {
    printf("Running test_cal_checksum_covers_every_field...\n");
    BioMapCalibration cal = valid_cal_record();
    uint32_t good = cal.checksum;
    assert(biomap_calibration_checksum(&cal) == good); // deterministic

    BioMapCalibration bad;
    bad = cal; bad.magic = 0xDEADBEEFu;       assert(biomap_calibration_checksum(&bad) != good);
    bad = cal; bad.version = 99;              assert(biomap_calibration_checksum(&bad) != good);
    bad = cal; bad.gain = 2.0f;               assert(biomap_calibration_checksum(&bad) != good);
    bad = cal; bad.zero_counts = -300.0f;     assert(biomap_calibration_checksum(&bad) != good);
    bad = cal; bad.timestamp = 1234567890u;   assert(biomap_calibration_checksum(&bad) != good);
    bad = cal; bad.r_squared = 0.5f;          assert(biomap_calibration_checksum(&bad) != good);
    bad = cal; bad.noise_std_dev[1] = 7.5f;   assert(biomap_calibration_checksum(&bad) != good);
    printf("  checksum=0x%08X -> Pass\n", (unsigned)good);
}

// Each check rejects its own kind of damage, in load order.
void test_cal_check_each_gate() {
    printf("Running test_cal_check_each_gate...\n");
    BioMapCalibration cal = valid_cal_record();
    assert(biomap_calibration_check(&cal) == CalRecordOk);

    BioMapCalibration bad;
    bad = cal; bad.magic = 0;                 assert(biomap_calibration_check(&bad) == CalRecordBadMagic);
    bad = cal; bad.version = 3;               assert(biomap_calibration_check(&bad) == CalRecordBadVersion);
    bad = cal; bad.gain = 1.5f;               assert(biomap_calibration_check(&bad) == CalRecordBadChecksum);
    bad = cal; bad.checksum ^= 1u;            assert(biomap_calibration_check(&bad) == CalRecordBadChecksum);
    bad = cal; bad.gain = 5.1f;               assert(check_resealed(bad) == CalRecordOutOfBounds);
    bad = cal; bad.zero_counts = -2500.0f;    assert(check_resealed(bad) == CalRecordOutOfBounds);
    bad = cal; bad.zero_counts = NAN;         assert(check_resealed(bad) == CalRecordOutOfBounds);
    bad = cal; bad.gain = NAN;                assert(check_resealed(bad) == CalRecordOutOfBounds);
    bad = cal; bad.noise_std_dev[2] = NAN;    assert(check_resealed(bad) == CalRecordOutOfBounds);
    bad = cal; bad.noise_std_dev[0] = -0.1f;  assert(check_resealed(bad) == CalRecordOutOfBounds);
    printf("  -> Pass\n");
}

// biomap_calibration_make() is what both devices write: every field lands
// where the loader reads it, and each failure has its own log text.
void test_cal_make_fields_and_status_text() {
    printf("Running test_cal_make_fields_and_status_text...\n");
    BioMapCalibration cal = valid_cal_record();
    assert(cal.magic == BIOMAP_CAL_MAGIC && cal.version == BIOMAP_CAL_VERSION);
    assert(cal.gain == 0.98f && cal.zero_counts == -313.0f);
    assert(cal.timestamp == 1700000000u && cal.r_squared == 0.991f);
    assert(cal.noise_std_dev[0] == 0.5f && cal.noise_std_dev[1] == 2.0f &&
           cal.noise_std_dev[2] == 4.5f);
    assert(cal.checksum == biomap_calibration_checksum(&cal));

    const CalRecordStatus fails[] = {CalRecordBadMagic, CalRecordBadVersion,
                                     CalRecordBadChecksum, CalRecordOutOfBounds};
    for(size_t i = 0; i < sizeof(fails) / sizeof(fails[0]); i++) {
        const char* text = biomap_calibration_status_text(fails[i]);
        assert(strcmp(text, "?") != 0 && strcmp(text, "ok") != 0);
        for(size_t j = 0; j < i; j++)
            assert(strcmp(text, biomap_calibration_status_text(fails[j])) != 0);
    }

    // biomap_format_cal_age: "Age: <N> d" when both epochs are valid,
    // "Age: unknown" when either is 0 or clock is behind saved timestamp.
    char age[32];
    assert(biomap_format_cal_age(age, sizeof(age), 1700000000u, 1700000000u + 3u * 86400u + 500u) > 0);
    assert(strcmp(age, "Age: 3 d") == 0);
    assert(biomap_format_cal_age(age, sizeof(age), 0u, 1700000000u) > 0);
    assert(strcmp(age, "Age: unknown") == 0);
    assert(biomap_format_cal_age(age, sizeof(age), 1700000000u, 0u) > 0);
    assert(strcmp(age, "Age: unknown") == 0);
    assert(biomap_format_cal_age(age, sizeof(age), 1700000100u, 1700000000u) > 0);
    assert(strcmp(age, "Age: unknown") == 0);
    char tiny_age[6];
    assert(biomap_format_cal_age(tiny_age, sizeof(tiny_age), 1700000000u, 1700086400u) == -1);

    printf("  -> Pass\n");
}

// biomap_crc32_update is the zip/zlib CRC-32: recordings' "# End" trailer,
// the Cardputer's zip download and the Flipper's RF calibration file all use
// it, and files already on SD cards were written with it. Fed whole or in
// pieces, it must give the standard answers.
void test_crc32_standard_answers() {
    printf("Running test_crc32_standard_answers...\n");
    assert(~biomap_crc32_update(0xFFFFFFFFu, "123456789", 9) == 0xCBF43926u);
    assert(~biomap_crc32_update(0xFFFFFFFFu, "", 0) == 0x00000000u);
    const char* fox = "The quick brown fox jumps over the lazy dog";
    assert(~biomap_crc32_update(0xFFFFFFFFu, fox, strlen(fox)) == 0x414FA339u);
    uint32_t crc = 0xFFFFFFFFu;
    crc = biomap_crc32_update(crc, fox, 10);
    crc = biomap_crc32_update(crc, fox + 10, strlen(fox) - 10);
    assert(~crc == 0x414FA339u);
    // One byte from the standard seed reads table entry (~b & 0xFF), so the
    // 256 bytes check every entry against the plain bit-by-bit form.
    for(int b = 0; b < 256; b++) {
        uint8_t byte = (uint8_t)b;
        uint32_t want = 0xFFFFFFFFu ^ byte;
        for(int k = 0; k < 8; k++) want = (want >> 1) ^ ((want & 1u) ? 0xEDB88320u : 0u);
        assert(~biomap_crc32_update(0xFFFFFFFFu, &byte, 1) == ~want);
    }
    printf("  -> Pass\n");
}

// Bounds are inclusive at the CAL_* limits; just past them is rejected.
// The noise limit is exclusive: CAL_NOISE_ACCEPTABLE_NS itself grades Poor.
void test_cal_check_bounds_edges() {
    printf("Running test_cal_check_bounds_edges...\n");
    BioMapCalibration cal = valid_cal_record();
    BioMapCalibration c;

    c = cal; c.gain = CAL_GAIN_MIN;             assert(check_resealed(c) == CalRecordOk);
    c = cal; c.gain = CAL_GAIN_MAX;             assert(check_resealed(c) == CalRecordOk);
    c = cal; c.gain = 0.19f;                    assert(check_resealed(c) == CalRecordOutOfBounds);
    c = cal; c.gain = 5.01f;                    assert(check_resealed(c) == CalRecordOutOfBounds);
    c = cal; c.zero_counts = -CAL_ZERO_MAX_COUNTS; assert(check_resealed(c) == CalRecordOk);
    c = cal; c.zero_counts = CAL_ZERO_MAX_COUNTS;  assert(check_resealed(c) == CalRecordOk);
    c = cal; c.zero_counts = -2000.1f;             assert(check_resealed(c) == CalRecordOutOfBounds);
    c = cal; c.zero_counts = 2000.1f;              assert(check_resealed(c) == CalRecordOutOfBounds);
    c = cal; c.noise_std_dev[1] = 9.99f;        assert(check_resealed(c) == CalRecordOk);
    c = cal; c.noise_std_dev[1] = CAL_NOISE_ACCEPTABLE_NS;
                                                assert(check_resealed(c) == CalRecordOutOfBounds);
    printf("  -> Pass\n");
}

void test_settings_record_valid() {
    printf("Running test_settings_record_valid...\n");
    BioMapSettings s = biomap_settings_make(true, false, true, GpsNavModelBike, false, false);
    assert(biomap_settings_valid(&s));

    // Each argument lands in its own field: one switch on at a time, so two
    // swapped arguments would show up here.
    for(int on = 0; on < 5; on++) {
        BioMapSettings m = biomap_settings_make(on == 0, on == 1, on == 2, GpsNavModelFlight,
                                                on == 3, on == 4);
        assert(biomap_settings_valid(&m));
        assert(m.zoom_enabled == (on == 0));
        assert(m.backlight_on == (on == 1));
        assert(m.sound_enabled == (on == 2));
        assert(m.super_s == (on == 3));
        assert(m.debug_fields_enabled == (on == 4));
        assert(m.nav_model == (uint32_t)GpsNavModelFlight);
    }

    BioMapSettings bad;
    bad = s; bad.magic = 0;                       assert(!biomap_settings_valid(&bad));
    bad = s; bad.version = 3;                     assert(!biomap_settings_valid(&bad));
    bad = s; bad.backlight_on = true;             assert(!biomap_settings_valid(&bad)); // checksum
    bad = s; bad.super_s = true;                  assert(!biomap_settings_valid(&bad)); // checksum covers Super-S
    // A nav_model past the enum, even correctly checksummed, is rejected.
    bad = s; bad.nav_model = GpsNavModelCount;
    bad.checksum = biomap_settings_checksum(&bad); assert(!biomap_settings_valid(&bad));
    printf("  -> Pass\n");
}

// ── CalDwell: the wizard's dwell averaging (core/biomap_format.c) ──────
// Small repeatable pseudo-random readings: a plain LCG, so every run and
// every machine sees the same sequence.
static float dwell_rand(uint32_t* state, float lo, float hi) {
    *state = *state * 1664525u + 1013904223u;
    return lo + (hi - lo) * (float)(*state >> 8) / (float)(1u << 24);
}

// The shared accumulator gives exactly (bit for bit) what the wizard's
// own inline loops used to compute, for both kinds of step: a resistor
// (gate [lo, hi], counts below/above) and the open-circuit zero (gate
// |c| <= CAL_ZERO_MAX_COUNTS, mean of everything on failure). The two
// reference loops below are the wizard's previous code, copied as it was.
void test_cal_dwell_matches_previous_wizard_code() {
    printf("Running test_cal_dwell_matches_previous_wizard_code...\n");
    const float lo = 9000.0f, hi = 11000.0f;
    uint32_t seed = 12345u;
    for(int run = 0; run < 50; run++) {
        // Resistor step: readings straddle the gate.
        int total = 0, below = 0, above = 0;
        float mean = 0.0f, m2 = 0.0f;
        CalDwell d;
        cal_dwell_init(&d);
        for(int i = 0; i < CAL_DWELL_SECONDS * TICK_HZ; i++) {
            float g = dwell_rand(&seed, 8000.0f, 12500.0f);
            if(g >= lo && g <= hi) {
                total++;
                float delta = g - mean;
                mean += delta / (float)total;
                m2 += delta * (g - mean);
            } else if(g < lo) {
                below++;
            } else {
                above++;
            }
            cal_dwell_add(&d, g, lo, hi);
        }
        assert(d.in_gate == total && d.below == below && d.above == above);
        assert(cal_dwell_ok(&d) == (total >= CAL_MIN_VALID));
        assert(d.mean == mean);
        assert(cal_dwell_std(&d) == sqrtf(m2 / (float)(total - 1)));

        // Zero step: whole counts, as gsr_sensor_get_mean_count() returns.
        int ztotal = 0, zall = 0;
        float zmean = 0.0f, zm2 = 0.0f, zsum_all = 0.0f;
        CalDwell z;
        cal_dwell_init(&z);
        for(int i = 0; i < CAL_DWELL_SECONDS * TICK_HZ; i++) {
            float c = roundf(dwell_rand(&seed, -2600.0f, 2600.0f));
            zsum_all += c;
            zall++;
            if(fabsf(c) <= CAL_ZERO_MAX_COUNTS) {
                ztotal++;
                float delta = c - zmean;
                zmean += delta / (float)ztotal;
                zm2 += delta * (c - zmean);
            }
            cal_dwell_add(&z, c, -CAL_ZERO_MAX_COUNTS, CAL_ZERO_MAX_COUNTS);
        }
        assert(z.in_gate == ztotal && z.all == zall);
        assert(z.mean == zmean);
        assert(cal_dwell_std(&z) == sqrtf(zm2 / (float)(ztotal - 1)));
        assert(cal_dwell_mean_all(&z) == zsum_all / (float)zall);
    }
    printf("  -> Pass\n");
}

// Mean and σ agree with the plain two-pass textbook formulas, and the
// gate edges are inclusive.
void test_cal_dwell_stats_and_gate_edges() {
    printf("Running test_cal_dwell_stats_and_gate_edges...\n");
    CalDwell d;
    cal_dwell_init(&d);
    const float vals[] = { 100.0f, 102.0f, 98.0f, 101.0f, 99.0f, 50.0f, 150.0f, 90.0f, 110.0f };
    const int n = (int)(sizeof(vals) / sizeof(vals[0]));
    for(int i = 0; i < n; i++) cal_dwell_add(&d, vals[i], 90.0f, 110.0f);
    // 90 and 110 sit exactly on the gate: in.
    assert(d.in_gate == 7 && d.below == 1 && d.above == 1 && d.all == 9);
    double sum = 0, sq = 0;
    int k = 0;
    for(int i = 0; i < n; i++) {
        if(vals[i] < 90.0f || vals[i] > 110.0f) continue;
        sum += vals[i];
        k++;
    }
    double m = sum / k;
    for(int i = 0; i < n; i++) {
        if(vals[i] < 90.0f || vals[i] > 110.0f) continue;
        sq += (vals[i] - m) * (vals[i] - m);
    }
    assert(fabs(d.mean - m) < 1e-4);
    assert(fabs(cal_dwell_std(&d) - sqrt(sq / (k - 1))) < 1e-4);
    assert(fabs(cal_dwell_mean_all(&d) - 900.0 / 9.0) < 1e-4);
    // NAN fails both comparisons: counted as above, never in the mean.
    cal_dwell_add(&d, NAN, 90.0f, 110.0f);
    assert(d.in_gate == 7 && d.above == 2);
    printf("  -> Pass\n");
}

// Pass needs CAL_MIN_VALID in-gate readings exactly; σ is 0 below two.
void test_cal_dwell_min_valid_and_empty() {
    printf("Running test_cal_dwell_min_valid_and_empty...\n");
    CalDwell d;
    cal_dwell_init(&d);
    assert(!cal_dwell_ok(&d));
    assert(cal_dwell_std(&d) == 0.0f);
    assert(cal_dwell_mean_all(&d) == 0.0f);
    cal_dwell_add(&d, 5.0f, 0.0f, 10.0f);
    assert(cal_dwell_std(&d) == 0.0f);
    for(int i = 1; i < CAL_MIN_VALID - 1; i++) cal_dwell_add(&d, 5.0f, 0.0f, 10.0f);
    cal_dwell_add(&d, 50.0f, 0.0f, 10.0f); // out of gate: doesn't count
    assert(d.in_gate == CAL_MIN_VALID - 1 && !cal_dwell_ok(&d));
    cal_dwell_add(&d, 5.0f, 0.0f, 10.0f);
    assert(d.in_gate == CAL_MIN_VALID && cal_dwell_ok(&d));
    assert(d.mean == 5.0f && cal_dwell_std(&d) == 0.0f);
    printf("  -> Pass\n");
}

int main() {
    printf("========================================\n");
    printf("FIRMWARE PIPELINE STAGE 1 & 2 VERIFICATION\n");
    printf("========================================\n");
    test_smooth_iir_filter();
    test_update_display_pipeline();
    test_cycle_selection_wraparound();
    test_nav_model_labels();
    test_mode_names();
    test_conductance_conversion();
    test_unix_epoch_conversion();
    test_rel_seconds_conversion();
    test_update_graph_rings_step_at_their_own_rate();
    test_update_graph_zoomed_out_ring_has_history();
    test_update_graph_buffer_wraparound();
    test_update_graph_manual_zoom_suppresses_auto_tracking();
    test_update_graph_manual_timeout_expiry_resets_peak();
    test_update_graph_peak_floor_clamp_and_lerp();
    test_update_graph_peak_tracks_rising_signal();

    printf("\n========================================\n");
    printf("CALIBRATION CORRECTNESS\n");
    printf("========================================\n");
    test_calibration_calculations();
    test_calibration_identity();
    test_calibration_scaled_device();
    test_calibration_fit_has_no_offset();
    test_calibration_equal_weight();
    test_calibration_nonlinear_reject();
    test_calibration_degenerate_input();
    test_calibration_fit_gates();
    test_calibration_fit_reports_values_on_bounds_failure();
    test_calibration_noise_grade();
    test_cal_dwell_matches_previous_wizard_code();
    test_cal_dwell_stats_and_gate_edges();
    test_cal_dwell_min_valid_and_empty();

    printf("\n========================================\n");
    printf("CALIBRATION PERSISTENCE\n");
    printf("========================================\n");
    test_cal_checksum_covers_every_field();
    test_cal_check_each_gate();
    test_cal_make_fields_and_status_text();
    test_cal_check_bounds_edges();
    test_crc32_standard_answers();
    test_settings_record_valid();

    printf("\n========================================\n");
    printf("CSV / NMEA\n");
    printf("========================================\n");
    test_csv_formatting();
    test_gsr_csv_formatting();
    test_gsr_bias_line_formatting();
    test_file_stamp_formatting();
    test_mac_formatting();
    test_bias_correction_stacks_with_calibration();
    test_csv_header_matches_row_column_count();
    test_csv_row_overflow_returns_negative();
    test_widest_row_fits();
    test_csv_motion_columns();
    test_nmea_parsing();

    printf("\nAll firmware unit tests passed successfully!\n");
    return 0;
}
