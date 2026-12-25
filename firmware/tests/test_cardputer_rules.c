// Host tests for the Cardputer-only rules, in plain C:
//   cardputer/src/clock_rule.c        when the clock is set from GPS time,
//                                     and reading that time from an RMC
//   cardputer/src/wake_watch.c        the wake-up wait's "first clean byte"
//   cardputer/src/tick_schedule.c     the 10 Hz ticks, catch-up and GPS slices
//   cardputer/src/clock_local.c       local time, and the UTC offset kept
//                                     across a recording
//   cardputer/src/key_map.h           which character is which button
//   cardputer/src/wifi_files_rules.c  CSV filename checks, natural sort, QR,
//                                     JSON escape, DOS timestamps, Apple probes
//   cardputer/src/zip_stream.c        single-pass ZIP streamer and CRC-32
//   cardputer/src/splash_anim.c       startup easing & 3D globe
//   cardputer/src/splash_chime.c      the start-up chime
//   cardputer/src/write_queue.c       the bytes waiting for the SD card
//   cardputer/src/gsr_audio.c         48 kHz GSR audification & soundscapes
//   cardputer/src/hold_to_stop.c      the long press that stops a recording
//   cardputer/src/armed_start.c       Enter arms a recording, the GPS being ready starts it
//   cardputer/src/orientation.c       face up, face down or tilted
//   cardputer/src/motion_sums.c       the motion sensor's bytes into row averages
//   cardputer/src/cpu_speed.h         when the processor runs at 80 or 240 MHz

#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "cardputer/src/clock_rule.h"
#include "cardputer/src/wake_watch.h"
#include "cardputer/src/tick_schedule.h"
#include "cardputer/src/button_debounce.h"
#include "cardputer/src/clock_local.h"
#include "cardputer/src/key_map.h"
#include "cardputer/src/tca8418_keys.h"
#include "cardputer/src/speaker_dsp.h"
#include "cardputer/src/wifi_files_rules.h"
#include "cardputer/src/battery_rules.h"
#include "core/biomap_config.h"
#include "core/device_name.h"
#include "core/eff_short_wordlist.h"
#include "cardputer/src/zip_stream.h"
#include "cardputer/src/splash_anim.h"
#include "cardputer/src/splash_chime.h"
#include "cardputer/src/write_queue.h"
#include "cardputer/src/gsr_audio.h"
#include "cardputer/src/hold_to_stop.h"
#include "cardputer/src/armed_start.h"
#include "cardputer/src/orientation.h"
#include "cardputer/src/motion_sums.h"
#include "cardputer/src/cpu_speed.h"
#include "core/biomap_pipeline.h"
#include "minmea.h"

// ── Clock ───────────────────────────────────────────────────────────────

// 21 November 2026, 14:00:00 UTC, in ms.
#define T0 ((int64_t)1795269600 * 1000)

// One look a second, the GPS and the clock both moving on by `step` ms.
typedef struct {
    ClockRule r;
    int64_t   gps, clock;
    int       sets;
} Sim;

static bool look(Sim* s, bool gps_ok) {
    bool set = clock_rule_look(&s->r, gps_ok, s->gps, s->clock);
    if(set) {
        s->clock = s->gps;
        s->sets++;
    }
    return set;
}

static void tick(Sim* s, int64_t gps_step, int64_t clock_step) {
    s->gps += gps_step;
    s->clock += clock_step;
}

static void test_first_set_needs_two_agreeing_looks(void) {
    Sim s = {.gps = T0, .clock = 0};
    assert(!look(&s, true));  // nothing to compare with yet
    tick(&s, 1000, 1000);
    assert(!look(&s, true));  // first look that wants it set
    tick(&s, 1000, 1000);
    assert(look(&s, true));   // the second agrees
    assert(s.r.clock_set && s.clock == T0 + 2000);
    // Then left alone while the two keep step.
    for(int i = 0; i < 20; i++) {
        tick(&s, 1000, 1000);
        assert(!look(&s, true));
    }
    assert(s.sets == 1);
    printf("  first set after two agreeing looks: ok\n");
}

// The time read from real M10Q RMC sentences. Before a fix (status V) the
// module still sends the time once it knows it, and that must be used: the
// clock used to wait for a fix, which held up GPS+GSR recordings.
static bool rmc_time(const char* line, int64_t* ms) {
    struct minmea_sentence_rmc f;
    assert(minmea_check(line, true));
    assert(minmea_parse_rmc(&f, line));
    return clock_rule_gps_time_ms(&f.date, &f.time, ms);
}

static void test_rmc_time_before_fix(void) {
    int64_t ms = 0;
    assert(rmc_time("$GNRMC,140000.00,A,5130.00000,N,00007.00000,W,0.010,,211126,,,A,V*05", &ms));
    assert(ms == T0);
    ms = 0;
    assert(rmc_time("$GNRMC,140000.00,V,,,,,,,211126,,,N,V*1B", &ms));
    assert(ms == T0);
    // Time not known yet: fields empty.
    assert(!rmc_time("$GNRMC,,V,,,,,,,,,,N,V*37", &ms));
    // Date but no time.
    assert(!rmc_time("$GNRMC,,V,,,,,,,211126,,,N,V*30", &ms));
    // Time but no date yet.
    assert(!rmc_time("$GNRMC,140000.00,V,,,,,,,,,,N,V*1C", &ms));
    // Never read at all (zeroed status).
    struct minmea_date d = {0};
    struct minmea_time t = {0};
    assert(!clock_rule_gps_time_ms(&d, &t, &ms));
    printf("  time read from RMC before a fix, not when missing: ok\n");
}

// Two no-fix sentences a second apart set the clock.
static void test_set_before_fix(void) {
    const char* lines[] = {
        "$GNRMC,140000.00,V,,,,,,,211126,,,N,V*1B",
        "$GNRMC,140001.00,V,,,,,,,211126,,,N,V*1A",
        "$GNRMC,140002.00,V,,,,,,,211126,,,N,V*19",
    };
    ClockRule r = {0};
    int64_t clock = 0;
    bool set = false;
    for(int i = 0; i < 3; i++) {
        int64_t gps = 0;
        bool ok = rmc_time(lines[i], &gps);
        assert(ok);
        set = clock_rule_look(&r, ok, gps, clock);
        if(set) clock = gps;
        clock += 1000;
    }
    assert(set && r.clock_set && clock == T0 + 3000);
    printf("  clock set before a fix: ok\n");
}

static void test_boot_utc_ms_and_resync(void) {
    int64_t ms = 0;
    // 21 Nov 2026 14:00:00 UTC + 250 ms
    assert(clock_rule_utc_ms(2026, 11, 21, 14, 0, 0, 250000000, &ms));
    assert(ms == T0 + 250);
    // Negative nano (-500 ms) steps back half a second cleanly.
    assert(clock_rule_utc_ms(2026, 11, 21, 14, 0, 0, -500000000, &ms));
    assert(ms == T0 - 500);
    // Reject ROM-default / out-of-range / impossible calendar dates and invalid nano.
    assert(!clock_rule_utc_ms(2015, 1, 1, 0, 0, 0, 0, &ms));
    assert(!clock_rule_utc_ms(2024, 12, 31, 23, 59, 59, 0, &ms));
    assert(!clock_rule_utc_ms(2026, 13, 1, 0, 0, 0, 0, &ms));
    assert(!clock_rule_utc_ms(2026, 2, 29, 0, 0, 0, 0, &ms));
    assert(!clock_rule_utc_ms(2026, 4, 31, 0, 0, 0, 0, &ms));
    assert(clock_rule_utc_ms(2028, 2, 29, 0, 0, 0, 0, &ms)); // 2028 is a leap year
    assert(!clock_rule_utc_ms(2026, 11, 21, 24, 0, 0, 0, &ms));
    assert(!clock_rule_utc_ms(2026, 11, 21, 14, 0, 0, 1500000000, &ms));

    // When seeded from backup RTC (clock_set = true), small offset (< 2 s) is
    // left alone while real drift (>= 2 s) resyncs once two looks agree.
    Sim s = {.r = {.clock_set = true}, .gps = T0, .clock = T0 - 800};
    for(int i = 0; i < 5; i++) {
        assert(!look(&s, true));
        tick(&s, 1000, 1000);
    }
    assert(s.sets == 0);

    // Backup clock 5 s slow when satellites arrive -> resynced on 2nd look.
    s.clock -= 5000;
    assert(!look(&s, true));
    tick(&s, 1000, 1000);
    assert(look(&s, true));
    assert(s.sets == 1 && s.clock == s.gps);
    printf("  boot UTC conversion and backup-RTC resync: ok\n");
}

static void test_no_gps_time_never_sets(void) {
    Sim s = {.gps = T0, .clock = 0};
    for(int i = 0; i < 10; i++) {
        assert(!look(&s, false));
        tick(&s, 1000, 1000);
    }
    assert(!s.r.clock_set);
    printf("  no GPS time, never set: ok\n");
}

static Sim set_sim(void) {
    Sim s = {.gps = T0, .clock = 0};
    look(&s, true);
    tick(&s, 1000, 1000);
    look(&s, true);
    tick(&s, 1000, 1000);
    look(&s, true);
    assert(s.r.clock_set);
    return s;
}

// The module goes quiet (cable loose): the GPS time stops while the fix
// flag stays on. The clock must keep running, not be pulled back.
static void test_stopped_gps_time_is_ignored(void) {
    Sim s = set_sim();
    int64_t before = s.clock;
    for(int i = 1; i <= 60; i++) {
        tick(&s, 0, 1000);
        assert(!look(&s, true));
    }
    assert(s.clock == before + 60000 && s.sets == 1);
    // The same with looks 300 ms apart. With 1 s looks the two-look rule
    // alone would also hold, by a hair (each look is 1 s further out);
    // this checks the "moved forward" rule on its own.
    before = s.clock;
    for(int i = 1; i <= 60; i++) {
        tick(&s, 0, 300);
        assert(!look(&s, true));
    }
    assert(s.clock == before + 18000 && s.sets == 1);
    printf("  GPS time stopped for a minute, clock not pulled back: ok\n");
}

// After a 4 s main-loop pause the first look reads an old sentence: later
// than the last look's, so it counts as moved on, but 3.5 s behind. The
// next look, with the backlog cleared, is right again, so the two don't
// agree and the clock is left alone.
static void test_old_sentence_after_a_pause(void) {
    Sim s = set_sim();
    int64_t real = s.gps;
    tick(&s, 0, 4000);
    real += 4000;
    s.gps = real - 3500;  // an old sentence from the backlog
    assert(!look(&s, true));
    tick(&s, 0, 1000);
    real += 1000;
    s.gps = real;  // caught up
    assert(!look(&s, true));
    assert(s.sets == 1);
    printf("  old sentence after a pause, no reset: ok\n");
}

// Midnight: a look pairs 00:00:00.1 with yesterday's date, a day early.
// The time went back, so it is ignored, and the next look is fine.
static void test_midnight_date_mix_up(void) {
    Sim s = set_sim();
    tick(&s, 1000, 1000);
    int64_t real = s.gps;
    s.gps = real - 86400000;
    assert(!look(&s, true));
    tick(&s, 0, 1000);
    s.gps = real + 1000;
    assert(!look(&s, true));
    tick(&s, 1000, 1000);
    assert(!look(&s, true));
    assert(s.sets == 1);
    printf("  midnight date mix-up ignored: ok\n");
}

// A real drift of 3 s is put right after two looks.
static void test_real_drift_is_reset(void) {
    Sim s = set_sim();
    s.clock -= 3000;
    tick(&s, 1000, 1000);
    assert(!look(&s, true));
    tick(&s, 1000, 1000);
    assert(look(&s, true));
    assert(s.clock == s.gps && s.sets == 2);
    // A drift under 2 s is left alone.
    s.clock -= 1500;
    for(int i = 0; i < 5; i++) {
        tick(&s, 1000, 1000);
        assert(!look(&s, true));
    }
    printf("  drift of 3 s reset, 1.5 s left: ok\n");
}

// A backlog (gps_ok false) makes it start again: two fresh looks needed.
static void test_backlog_starts_again(void) {
    Sim s = set_sim();
    s.clock -= 5000;
    tick(&s, 1000, 1000);
    assert(!look(&s, true));   // wants it
    tick(&s, 1000, 1000);
    assert(!look(&s, false));  // behind: forget
    tick(&s, 1000, 1000);
    assert(!look(&s, true));   // nothing to compare with
    tick(&s, 1000, 1000);
    assert(!look(&s, true));   // wants it
    tick(&s, 1000, 1000);
    assert(look(&s, true));    // agrees
    printf("  backlog starts the count again: ok\n");
}

// ── Wake watch ──────────────────────────────────────────────────────────

#define GUARD 150

static void test_guard_time(void) {
    // 120 bytes at 9600: 125 ms, plus the 25 ms margin.
    assert(wake_watch_guard_ms(9600, 120) == 150);
    // At 115200: 10.4 ms, rounded up to 11.
    assert(wake_watch_guard_ms(115200, 120) == 36);
    // During the wake watch the chip hands bytes over every 4: 4.2 ms at
    // 9600, rounded up to 5.
    assert(wake_watch_guard_ms(9600, 4) == 30);
    printf("  guard time: ok\n");
}

static void test_clean_byte(void) {
    WakeWatch w;
    wake_watch_reset(&w);
    wake_watch_look(&w, 10, false, false, GUARD);
    wake_watch_look(&w, 11, false, true, GUARD);   // bytes, no report
    assert(!w.seen);
    wake_watch_look(&w, 12, false, false, GUARD);  // still no report
    assert(w.seen && w.seen_ms == 11);
    printf("  clean byte seen at the look it came: ok\n");
}

// The case the guard exists for: the report comes first, the garbled byte
// becomes readable a few ms later, with no second report.
static void test_report_before_byte(void) {
    WakeWatch w;
    wake_watch_reset(&w);
    wake_watch_look(&w, 100, true, false, GUARD);  // report, nothing to read yet
    wake_watch_look(&w, 101, false, false, GUARD);
    wake_watch_look(&w, 103, false, true, GUARD);  // the garbled byte
    for(uint32_t t = 104; t < 250; t++) {
        wake_watch_look(&w, t, false, false, GUARD);
        assert(!w.seen);
    }
    // After the guard, clean bytes count.
    wake_watch_look(&w, 260, false, true, GUARD);
    wake_watch_look(&w, 261, false, false, GUARD);
    assert(w.seen && w.seen_ms == 260);
    printf("  report before the garbled byte: byte not counted: ok\n");
}

// The other order: the byte is read, the report comes at the next look.
static void test_report_after_byte(void) {
    WakeWatch w;
    wake_watch_reset(&w);
    wake_watch_look(&w, 100, false, true, GUARD);
    wake_watch_look(&w, 101, true, false, GUARD);
    assert(!w.seen && !w.candidate);
    printf("  report after the byte: byte not counted: ok\n");
}

// Every byte garbled (the module at another baud): never seen.
static void test_all_garbled(void) {
    WakeWatch w;
    wake_watch_reset(&w);
    for(uint32_t t = 0; t < 1500; t++) {
        bool report = t % 20 == 0;
        bool bytes = t % 20 == 3;
        wake_watch_look(&w, t, report, bytes, GUARD);
        assert(!w.seen);
    }
    printf("  every byte garbled: never seen: ok\n");
}

// A report left over from before rx_start() (not cleared there): the first
// look guards, so a garbled byte still on the chip isn't counted.
static void test_report_left_from_before_start(void) {
    WakeWatch w;
    wake_watch_reset(&w);
    wake_watch_look(&w, 0, true, false, GUARD);
    wake_watch_look(&w, 2, false, true, GUARD);
    wake_watch_look(&w, 3, false, false, GUARD);
    assert(!w.seen);
    printf("  report from before the start: guarded: ok\n");
}

// The clock wraps at 2^32 ms during the guard.
static void test_guard_across_wrap(void) {
    WakeWatch w;
    wake_watch_reset(&w);
    uint32_t t = 0xFFFFFFF0u;
    wake_watch_look(&w, t, true, false, GUARD);
    wake_watch_look(&w, t + 100, false, true, GUARD);
    wake_watch_look(&w, t + 101, false, false, GUARD);
    assert(!w.seen);
    wake_watch_look(&w, t + 200, false, true, GUARD);
    wake_watch_look(&w, t + 201, false, false, GUARD);
    assert(w.seen && w.seen_ms == t + 200);
    printf("  guard across the clock wrap: ok\n");
}

// NMEA text passes; bytes from output at another baud mostly don't.
static void test_bytes_are_text(void) {
    const char* nmea = "$GNTXT,01,01,02,u-blox AG*4C\r\n";
    assert(wake_watch_bytes_are_text((const uint8_t*)nmea, strlen(nmea)));
    assert(wake_watch_bytes_are_text(NULL, 0));
    const uint8_t high[] = {'$', 'G', 0xE6};
    assert(!wake_watch_bytes_are_text(high, sizeof(high)));
    const uint8_t zero[] = {0x00};
    assert(!wake_watch_bytes_are_text(zero, sizeof(zero)));
    const uint8_t tab[] = {'\t'};
    assert(!wake_watch_bytes_are_text(tab, sizeof(tab)));
    printf("  NMEA text check: ok\n");
}

// ── Tick schedule ───────────────────────────────────────────────────────

#define PERIOD TICK_SCHEDULE_PERIOD_MS

// Runs what is due at `now`, as session_cardputer_poll() does. Returns how
// many ticks ran.
static uint32_t poll_at(TickSchedule* t, uint32_t now) {
    uint32_t due = tick_schedule_due(t, now);
    for(uint32_t k = 1; k <= due; k++) tick_schedule_ran(t);
    tick_schedule_after_run(t, due, now);
    return due;
}

static void test_ticks_on_time(void) {
    TickSchedule t;
    tick_schedule_restart(&t, 1000);
    assert(tick_schedule_due(&t, 1099) == 0);
    assert(tick_schedule_due(&t, 1100) == 1);
    assert(tick_schedule_due(&t, 1199) == 1);
    // A loop pass every 1 ms for 10 s: 100 ticks, never two at once.
    tick_schedule_restart(&t, 0);
    uint32_t ticks = 0;
    for(uint32_t now = 0; now < 10000; now++) {
        uint32_t ran = poll_at(&t, now);
        assert(ran <= 1);
        ticks += ran;
    }
    assert(ticks == 99);  // the 100th is due at 10000
    printf("  on time: one tick per 100 ms: ok\n");
}

// A 450 ms SD write: the five missed ticks run at once, and the grid stays
// where it was, so the file's 0.1 s steps still match real time.
static void test_ticks_after_stall(void) {
    TickSchedule t;
    tick_schedule_restart(&t, 1000);  // next at 1100
    assert(poll_at(&t, 1550) == 5);   // 1100, 1200, 1300, 1400, 1500
    assert(t.next_ms == 1600);
    assert(poll_at(&t, 1599) == 0);
    assert(poll_at(&t, 1600) == 1);
    printf("  after a 450 ms stall: 5 caught up, same grid: ok\n");
}

// A recording's start-up wait (bias check, file, sound, settle) isn't a
// stall: the schedule starts again, so row 0 comes one tick later and no
// burst of rows reading the same GSR window.
static void test_ticks_after_recording_start(void) {
    TickSchedule t;
    tick_schedule_restart(&t, 1000);   // next at 1100
    tick_schedule_restart(&t, 1800);   // Enter took 700 ms
    assert(poll_at(&t, 1800) == 0);
    assert(poll_at(&t, 1899) == 0);
    assert(poll_at(&t, 1900) == 1);
    printf("  after a recording start: no burst: ok\n");
}

// Longer behind than the catch-up covers: 64 run, then the grid starts
// again from now rather than running the rest.
static void test_ticks_after_long_stall(void) {
    TickSchedule t;
    tick_schedule_restart(&t, 1000);
    assert(poll_at(&t, 11000) == TICK_SCHEDULE_MAX_DUE);
    assert(t.next_ms == 11000 + PERIOD);
    assert(poll_at(&t, 11050) == 0);
    // Exactly the most allowed, and caught up: the grid is kept.
    tick_schedule_restart(&t, 0);
    uint32_t now = PERIOD * TICK_SCHEDULE_MAX_DUE;  // tick 64 is due now
    assert(poll_at(&t, now) == TICK_SCHEDULE_MAX_DUE);
    assert(t.next_ms == now + PERIOD);
    printf("  after a 10 s stall: 64 caught up, then from now: ok\n");
}

// millis() wraps at 2^32 ms (49.7 days).
static void test_ticks_across_wrap(void) {
    TickSchedule t;
    tick_schedule_restart(&t, 0xFFFFFFC0u);  // next at 0x24 after the wrap
    assert(poll_at(&t, 0xFFFFFFF0u) == 0);
    assert(poll_at(&t, 0x24u) == 1);
    assert(poll_at(&t, 0x24u + 3 * PERIOD + 10) == 3);
    printf("  across the millis() wrap: ok\n");
}

static void test_gps_slices(void) {
    // 1000 bytes waiting, 4 ticks due: each tick gets a quarter.
    assert(tick_schedule_gps_bytes_left(1000, 4, 1) == 750);
    assert(tick_schedule_gps_bytes_left(1000, 4, 2) == 500);
    assert(tick_schedule_gps_bytes_left(1000, 4, 3) == 250);
    assert(tick_schedule_gps_bytes_left(1000, 4, 4) == 0);
    // Never more left than before, and all parsed by the last tick.
    for(uint32_t due = 2; due <= TICK_SCHEDULE_MAX_DUE; due++) {
        int last = 8192;
        for(uint32_t k = 1; k <= due; k++) {
            int left = tick_schedule_gps_bytes_left(8192, due, k);
            assert(left >= 0 && left <= last);
            last = left;
        }
        assert(last == 0);
    }
    assert(tick_schedule_gps_bytes_left(0, 4, 1) == 0);
    assert(tick_schedule_gps_bytes_left(-5, 4, 1) == 0);
    assert(tick_schedule_gps_bytes_left(1000, 0, 1) == 0);
    printf("  GPS slices between caught-up ticks: ok\n");
}

static void test_motion_slices(void) {
    // 120 frames queued (~600 ms at 200 Hz) across 6 caught-up ticks: 20 each.
    uint32_t left = 120;
    for(uint32_t k = 1; k <= 6; k++) {
        uint32_t n = tick_schedule_motion_frames(left, 0, 6 - k + 1);
        assert(n == 20);
        left -= n;
    }
    assert(left == 0);

    // 8 frames already accumulated before the stall + 112 in FIFO across 6 ticks:
    // tick 1 drains 12 (8 + 12 = 20), ticks 2..6 drain 20 each.
    left = 112;
    uint32_t pending = 8;
    for(uint32_t k = 1; k <= 6; k++) {
        uint32_t n = tick_schedule_motion_frames(left, pending, 6 - k + 1);
        assert(pending + n == 20);
        left -= n;
        pending = 0;
    }
    assert(left == 0);

    // Existing frames already exceed the per-tick share: tick 1 drains 0 and
    // leaves all queued frames for the remaining tick(s).
    assert(tick_schedule_motion_frames(10, 16, 2) == 0);
    assert(tick_schedule_motion_frames(10, 0, 1) == 10);

    // Non-divisible count: 122 across 6 ticks gives 20 or 21 each, summing to 122.
    left = 122;
    uint32_t sum = 0;
    for(uint32_t k = 1; k <= 6; k++) {
        uint32_t n = tick_schedule_motion_frames(left, 0, 6 - k + 1);
        assert(n == 20 || n == 21);
        sum += n;
        left -= n;
    }
    assert(sum == 122 && left == 0);

    // Sweep: every queued frame is drained exactly once, never overdrawn.
    for(uint32_t due = 2; due <= 10; due++) {
        for(uint32_t queued = 0; queued <= 170; queued += 17) {
            for(uint32_t ex = 0; ex <= 20; ex += 10) {
                uint32_t rem = queued;
                uint32_t p = ex;
                uint32_t drained = 0;
                for(uint32_t k = 1; k <= due; k++) {
                    uint32_t n = tick_schedule_motion_frames(rem, p, due - k + 1);
                    assert(n <= rem);
                    rem -= n;
                    drained += n;
                    p = 0;
                }
                assert(rem == 0 && drained == queued);
            }
        }
    }

    // Degenerate inputs.
    assert(tick_schedule_motion_frames(0, 5, 4) == 0);
    assert(tick_schedule_motion_frames(50, 0, 0) == 0);
    assert(tick_schedule_motion_frames(50, 10, 1) == 50);
    printf("  BMI270 FIFO slices between caught-up ticks: ok\n");
}

// ── Local time ──────────────────────────────────────────────────────────

static int64_t utc(uint16_t y, uint8_t mo, uint8_t d, uint8_t h, uint8_t mi) {
    return (int64_t)pipeline_unix_epoch(y, mo, d, h, mi, 0);
}

static void test_local_time_and_offset(void) {
    SessionDateTime dt;
    int32_t off = -1;
    clock_local_from_utc(utc(2026, 7, 1, 12, 0), &dt, &off);
    assert(dt.year == 2026 && dt.month == 7 && dt.day == 1 && dt.hour == 13 && off == 3600);
    clock_local_from_utc(utc(2026, 1, 15, 12, 0), &dt, &off);
    assert(dt.hour == 12 && off == 0);
    // March 2026: the clocks go forward at 01:00 GMT on Sunday 29th.
    clock_local_from_utc(utc(2026, 3, 29, 0, 30), &dt, &off);
    assert(dt.hour == 0 && dt.minute == 30 && off == 0);
    clock_local_from_utc(utc(2026, 3, 29, 1, 30), &dt, &off);
    assert(dt.hour == 2 && dt.minute == 30 && off == 3600);
    // October 2026: back at 01:00 GMT on Sunday 25th; 01:30 comes twice.
    clock_local_from_utc(utc(2026, 10, 25, 0, 30), &dt, &off);
    assert(dt.hour == 1 && dt.minute == 30 && off == 3600);
    clock_local_from_utc(utc(2026, 10, 25, 1, 30), &dt, &off);
    assert(dt.hour == 1 && dt.minute == 30 && off == 0);
    // The header's start epoch (the session builds it from the date and
    // time) is the same as clock_local_epoch() with that moment's offset.
    int64_t at = utc(2026, 7, 1, 12, 0);
    clock_local_from_utc(at, &dt, &off);
    assert(pipeline_unix_epoch(dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second) ==
           clock_local_epoch(at, off));
    printf("  local time and UTC offset, both clock changes: ok\n");
}

// A recording across October's clock change: an hour long, from 00:30 to
// 01:30 GMT. With the start's offset kept, the end is an hour after the
// start. With the end's own offset it would be the same time as the start.
static void test_offset_kept_across_clock_change(void) {
    SessionDateTime dt;
    int32_t start_off = 0, end_off = 0;
    int64_t start = utc(2026, 10, 25, 0, 30), end = utc(2026, 10, 25, 1, 30);
    clock_local_from_utc(start, &dt, &start_off);
    clock_local_from_utc(end, &dt, &end_off);
    uint32_t start_epoch = clock_local_epoch(start, start_off);
    assert(clock_local_epoch(end, start_off) - start_epoch == 3600);
    assert(clock_local_epoch(end, end_off) == start_epoch);  // what keeping it avoids
    // March: the same hour reads as two hours of local time; kept, one.
    start = utc(2026, 3, 29, 0, 30);
    end = utc(2026, 3, 29, 1, 30);
    clock_local_from_utc(start, &dt, &start_off);
    assert(clock_local_epoch(end, start_off) - clock_local_epoch(start, start_off) == 3600);
    printf("  UTC offset kept across a clock change: ok\n");
}

static void test_clock_not_set(void) {
    SessionDateTime dt;
    int32_t off = -1;
    clock_local_from_utc(5, &dt, &off);  // just after power-on: 1970
    assert(dt.year == 1970);
    assert(clock_local_epoch(5, off) == 0);
    assert(clock_local_epoch(utc(2019, 12, 31, 23, 59), 0) == 0);
    assert(clock_local_epoch(utc(2020, 1, 1, 0, 0), 0) != 0);
    printf("  clock not set (before 2020): epoch 0: ok\n");
}

// ── Wi-Fi Files rules & streaming ZIP ───────────────────────────────────

static void test_wifi_filename_validation(void) {
    assert(wifi_files_name_valid("biomap_2026-11-21_14-32-05.csv"));
    assert(wifi_files_name_valid("biomap_2026-11-21_14-32-05_2.CSV"));
    assert(wifi_files_name_valid("a.csv"));

    // Rejected: settings, calibration, hidden/macOS AppleDouble, traversal, non-CSV.
    assert(!wifi_files_name_valid(NULL));
    assert(!wifi_files_name_valid(""));
    assert(!wifi_files_name_valid(".csv"));
    assert(!wifi_files_name_valid("._biomap_2026-11-21_14-32-05.csv"));
    assert(!wifi_files_name_valid("biomap.settings"));
    assert(!wifi_files_name_valid("biomap.cal"));
    assert(!wifi_files_name_valid("wifi.txt"));
    assert(!wifi_files_name_valid("../biomap.csv"));
    assert(!wifi_files_name_valid("sub/biomap.csv"));
    assert(!wifi_files_name_valid("sub\\biomap.csv"));
    assert(!wifi_files_name_valid("foo..bar.csv"));
    assert(!wifi_files_name_valid("bad\"name.csv"));
    assert(!wifi_files_name_valid("bad<name>.csv"));
    assert(!wifi_files_name_valid("line\nbreak.csv"));
    // Name >= WIFI_FILES_MAX_NAME must be rejected.
    char long_name[WIFI_FILES_MAX_NAME + 8];
    memset(long_name, 'a', sizeof(long_name));
    memcpy(long_name + WIFI_FILES_MAX_NAME - 4, ".csv", 5);
    assert(!wifi_files_name_valid(long_name));
    printf("  CSV filename validation: ok\n");
}

static void test_wifi_option_validation(void) {
    int value = -1;
    static const struct {
        const char* name;
        WifiFilesOption option;
    } OPTIONS[] = {
        {"large_ui", WifiFilesOptionLargeUi},
        {"gps_profile", WifiFilesOptionGpsProfile},
        {"super_s", WifiFilesOptionSuperS},
        {"auto_zoom", WifiFilesOptionAutoZoom},
        {"backlight", WifiFilesOptionBacklight},
        {"screen_timeout", WifiFilesOptionScreenTimeout},
        {"sound", WifiFilesOptionSound},
        {"debug_fields", WifiFilesOptionDebugFields},
        {"battery_log", WifiFilesOptionBatteryLog},
        {"intro", WifiFilesOptionIntro},
    };
    for(size_t i = 0; i < sizeof(OPTIONS) / sizeof(OPTIONS[0]); i++) {
        assert(wifi_files_option_from_name(OPTIONS[i].name) == OPTIONS[i].option);
    }
    assert(wifi_files_option_from_name("missing") == WifiFilesOptionUnknown);
    assert(wifi_files_option_from_name(NULL) == WifiFilesOptionUnknown);

    for(int i = 0; i <= 1; i++) {
        char digit[2] = {(char)('0' + i), '\0'};
        assert(wifi_files_option_parse_value(WifiFilesOptionLargeUi, digit, &value));
        assert(value == i);
    }
    assert(wifi_files_option_parse_value(WifiFilesOptionSound, "true", &value) && value == 1);
    assert(wifi_files_option_parse_value(WifiFilesOptionSound, "off", &value) && value == 0);
    assert(!wifi_files_option_parse_value(WifiFilesOptionSound, "yes", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionSound, "", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionUnknown, "1", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionLargeUi, "1", NULL));

    assert(wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "0", &value) &&
           value == GpsNavModelPedestrian);
    assert(wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "6", &value) &&
           value == GpsNavModelFlight);
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "7", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "-1", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "1x", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "999999999999", &value));

    assert(wifi_files_option_parse_value(WifiFilesOptionScreenTimeout, "0", &value) &&
           value == ScreenTimeout20s);
    assert(wifi_files_option_parse_value(WifiFilesOptionScreenTimeout, "2", &value) &&
           value == ScreenTimeoutOff);
    assert(!wifi_files_option_parse_value(WifiFilesOptionScreenTimeout, "3", &value));
    printf("  web option names and values: ok\n");
}

static int cmp_newest_first(const void* a, const void* b) {
    return wifi_files_name_compare(*(const char* const*)b, *(const char* const*)a);
}

static void test_wifi_name_order(void) {
    // Same second: the first file has no suffix, then _2, _3 ... _10.
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-05.csv",
                                   "biomap_2026-11-21_14-32-05_2.csv") < 0);
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-05_9.csv",
                                   "biomap_2026-11-21_14-32-05_10.csv") < 0);
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-05_10.csv",
                                   "biomap_2026-11-21_14-32-05_10.csv") == 0);
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-06.csv",
                                   "biomap_2026-11-21_14-32-05_10.csv") > 0);
    assert(wifi_files_name_compare("biomap_2026-12-01_00-00-00.csv",
                                   "biomap_2026-11-30_23-59-59.csv") > 0);

    const char* names[] = {
        "biomap_2026-11-21_14-32-05_10.csv", "biomap_2026-11-20_09-00-00.csv",
        "biomap_2026-11-21_14-32-05.csv",    "biomap_2026-11-21_14-32-05_9.csv",
        "biomap_2026-11-21_14-32-05_2.csv",  "biomap_2026-11-21_15-00-00.csv",
    };
    const char* want[] = {
        "biomap_2026-11-21_15-00-00.csv",    "biomap_2026-11-21_14-32-05_10.csv",
        "biomap_2026-11-21_14-32-05_9.csv",  "biomap_2026-11-21_14-32-05_2.csv",
        "biomap_2026-11-21_14-32-05.csv",    "biomap_2026-11-20_09-00-00.csv",
    };
    qsort(names, 6, sizeof(names[0]), cmp_newest_first);
    for(int i = 0; i < 6; i++) assert(strcmp(names[i], want[i]) == 0);

    // Recording numbers: read from the front, '-' after the digits means an
    // old dated name with no number.
    assert(wifi_files_name_number("biomap_0042_2026-11-21_14-32-05.csv") == 42);
    assert(wifi_files_name_number("biomap_0043_nodate.csv") == 43);
    assert(wifi_files_name_number("biomap_12345_nodate_2.csv") == 12345);
    assert(wifi_files_name_number("biomap_2026-11-21_14-32-05.csv") == 0);
    assert(wifi_files_name_number("biomap_1970-01-01_00-00-03.csv") == 0);
    assert(wifi_files_name_number("biomap_nodate.csv") == 0);
    assert(wifi_files_name_number("walk_0042_x.csv") == 0);
    assert(wifi_files_name_number(NULL) == 0);

    // Mixed dated, undated and old names: the number decides; old names sit
    // below every numbered one.
    const char* mixed[] = {
        "biomap_0009_nodate.csv",           "biomap_2026-11-21_14-32-05.csv",
        "biomap_0011_2026-11-22_09-00-00.csv", "biomap_0010_2026-11-21_18-00-00.csv",
        "biomap_1970-01-01_00-00-03.csv",   "biomap_0012_nodate.csv",
    };
    const char* mixed_want[] = {
        "biomap_0012_nodate.csv",           "biomap_0011_2026-11-22_09-00-00.csv",
        "biomap_0010_2026-11-21_18-00-00.csv", "biomap_0009_nodate.csv",
        "biomap_2026-11-21_14-32-05.csv",   "biomap_1970-01-01_00-00-03.csv",
    };
    qsort(mixed, 6, sizeof(mixed[0]), cmp_newest_first);
    for(int i = 0; i < 6; i++) assert(strcmp(mixed[i], mixed_want[i]) == 0);
    // More than four digits once past 9999 still sorts as a number.
    assert(wifi_files_name_compare("biomap_10000_nodate.csv", "biomap_9999_nodate.csv") > 0);

    // ZIP date: found after the number; "nodate" falls back to 1980-01-01.
    uint16_t dd = 0, dtm = 0;
    wifi_files_dos_datetime_from_name("biomap_0042_2026-11-21_14-32-06.csv", &dd, &dtm);
    assert(dd == (uint16_t)(((2026 - 1980) << 9) | (11 << 5) | 21));
    assert(dtm == (uint16_t)((14 << 11) | (32 << 5) | 3));
    wifi_files_dos_datetime_from_name("biomap_0043_nodate.csv", &dd, &dtm);
    assert(dd == (uint16_t)((1 << 5) | 1) && dtm == 0);
    printf("  Newest-first name order (numbers, nodate, _10 after _9): ok\n");
}

// Apple's sign-in check is answered "Success" only for a device whose
// pop-up has opened, so the pop-up still opens on joining.
static void test_wifi_apple_sign_in(void) {
    // Apple's page names, on any address.
    assert(wifi_files_is_apple_probe("captive.apple.com", "/hotspot-detect.html"));
    assert(wifi_files_is_apple_probe(NULL, "/hotspot-detect.html"));
    assert(wifi_files_is_apple_probe("", "/library/test/success.html"));
    // Any page on an address Apple devices check, in any letter case.
    assert(wifi_files_is_apple_probe("captive.apple.com", "/"));
    assert(wifi_files_is_apple_probe("www.thinkdifferent.us", "/a1b2c/d3e4/f5g6.html"));
    assert(wifi_files_is_apple_probe("WWW.AppleIPhoneCell.com", "/x.html"));
    assert(wifi_files_is_apple_probe("www.apple.com:80", "/"));
    // Not Apple's check: our own page, other devices' checks, look-alikes.
    assert(!wifi_files_is_apple_probe("192.168.4.1", "/"));
    assert(!wifi_files_is_apple_probe("connectivitycheck.gstatic.com", "/generate_204"));
    assert(!wifi_files_is_apple_probe("www.msftconnecttest.com", "/connecttest.txt"));
    assert(!wifi_files_is_apple_probe("captive.apple.com.evil.net", "/"));
    assert(!wifi_files_is_apple_probe("apple.com", "/"));
    assert(!wifi_files_is_apple_probe("192.168.4.1", "/hotspot-detect.html/x"));
    assert(!wifi_files_is_apple_probe(NULL, NULL));

    // User agents as logged from a Mac on 2026-11-22.
    assert(wifi_files_client_kind("CaptiveNetworkSupport-491.120.4 wispr") ==
           WifiFilesClientAppleCheck);
    assert(wifi_files_client_kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                                  "AppleWebKit/605.1.15 (KHTML, like Gecko)") ==
           WifiFilesClientApplePopup);
    assert(wifi_files_client_kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                                  "AppleWebKit/537.36 (KHTML, like Gecko) "
                                  "Chrome/131.0.0.0 Safari/537.36") == WifiFilesClientBrowser);
    assert(wifi_files_client_kind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
                                  "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148") ==
           WifiFilesClientApplePopup);
    assert(wifi_files_client_kind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
                                  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 "
                                  "Mobile/15E148 Safari/604.1") == WifiFilesClientBrowser);
    assert(wifi_files_client_kind("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
                                  "(KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile") ==
           WifiFilesClientBrowser);
    assert(wifi_files_client_kind("") == WifiFilesClientBrowser);
    assert(wifi_files_client_kind(NULL) == WifiFilesClientBrowser);

    WifiFilesReleased r;
    wifi_files_released_clear(&r);
    const uint32_t mac_ip = 0x0204A8C0u;  // 192.168.4.2
    assert(!wifi_files_released_has(&r, mac_ip));
    wifi_files_released_add(&r, mac_ip);
    wifi_files_released_add(&r, mac_ip);  // twice: kept once
    assert(wifi_files_released_has(&r, mac_ip) && r.count == 1);
    wifi_files_released_add(&r, 0);  // no address: ignored
    assert(r.count == 1);

    // Full: the oldest makes way, the newest are all kept.
    for(uint32_t i = 0; i < WIFI_FILES_MAX_RELEASED; i++) wifi_files_released_add(&r, 100 + i);
    assert(!wifi_files_released_has(&r, mac_ip));
    for(uint32_t i = 0; i < WIFI_FILES_MAX_RELEASED; i++) assert(wifi_files_released_has(&r, 100 + i));
    assert(r.count == WIFI_FILES_MAX_RELEASED);

    wifi_files_released_clear(&r);  // hotspot off: everyone gets the pop-up again
    assert(!wifi_files_released_has(&r, 100));
    printf("  Apple sign-in check, released devices: ok\n");
}

static int word_index(const char* word, size_t len) {
    for(int i = 0; i < EFF_SHORT_WORDLIST_COUNT; i++) {
        if(strlen(eff_short_wordlist[i]) == len &&
           strncmp(word, eff_short_wordlist[i], len) == 0) {
            return i;
        }
    }
    return -1;
}

// Splits a name into its two words, trying every dash ("yo-yo" has its own).
static bool split_name(const char* name, int* first, int* second) {
    size_t len = strlen(name);
    for(size_t i = 0; i < len; i++) {
        if(name[i] != '-') continue;
        *first = word_index(name, i);
        *second = word_index(name + i + 1, len - i - 1);
        if(*first >= 0 && *second >= 0) return true;
    }
    return false;
}

static void test_device_name(void) {
    char name[DEVICE_NAME_MAX];

    // Two real Cardputers (their "# HardwareAddress" lines). Changing the
    // word list or the shuffle renames every Cardputer, so it has to fail
    // here first.
    const uint8_t a[6] = {0x70, 0xAF, 0x09, 0xDF, 0x3E, 0x5C};
    device_name_format(a, name, sizeof(name));
    assert(strcmp(name, "scary-cozy") == 0);
    const uint8_t b[6] = {0x70, 0xAF, 0x09, 0xDF, 0x2C, 0x6C};
    device_name_format(b, name, sizeof(name));
    assert(strcmp(name, "pager-bony") == 0);
    // The next address up shares neither word.
    const uint8_t c[6] = {0x70, 0xAF, 0x09, 0xDF, 0x3E, 0x5D};
    device_name_format(c, name, sizeof(name));
    assert(strcmp(name, "debt-omen") == 0);
    device_name_format(NULL, name, sizeof(name));  // all zeros
    assert(strcmp(name, "lure-fruit") == 0);

    // Over 200,000 addresses: the name always fits, is two words from the
    // list, and every word turns up both first and second.
    static bool first_used[EFF_SHORT_WORDLIST_COUNT];
    static bool second_used[EFF_SHORT_WORDLIST_COUNT];
    for(uint32_t n = 0; n < 200000; n++) {
        const uint8_t mac[6] = {0x70, 0xAF, 0x09, (uint8_t)(n >> 16),
                                (uint8_t)(n >> 8), (uint8_t)n};
        device_name_format(mac, name, sizeof(name));
        assert(strlen(name) < DEVICE_NAME_MAX);
        int w1 = -1, w2 = -1;
        assert(split_name(name, &w1, &w2));
        first_used[w1] = true;
        second_used[w2] = true;
    }
    for(int i = 0; i < EFF_SHORT_WORDLIST_COUNT; i++) {
        assert(first_used[i] && second_used[i]);
    }

    // A buffer that is too small is cut short but always NUL-terminated.
    char tiny[8];
    device_name_format(a, tiny, sizeof(tiny));
    assert(strcmp(tiny, "scary-c") == 0);
    printf("  device name: ok\n");
}

static void test_wifi_qr_size_json(void) {
    char buf[96];
    char qr[96];
    wifi_files_format_wifi_qr("scary-cozy", NULL, qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:nopass;S:scary-cozy;;") == 0);
    wifi_files_format_wifi_qr("scary-cozy", "", qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:nopass;S:scary-cozy;;") == 0);

    // With a password the QR code asks for a WPA network.
    wifi_files_format_wifi_qr("scary-cozy", "k7mp2xqa9d", qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:WPA;S:scary-cozy;P:k7mp2xqa9d;;") == 0);

    // Special characters in SSID and password are escaped per Wi-Fi QR spec.
    wifi_files_format_wifi_qr("A;B:C,D\\E", NULL, qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:nopass;S:A\\;B\\:C\\,D\\\\E;;") == 0);
    wifi_files_format_wifi_qr("S", "p;w", qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:WPA;S:S;P:p\\;w;;") == 0);

    // A buffer that is too small is cut short but always NUL-terminated.
    char tiny[12];
    wifi_files_format_wifi_qr("scary-cozy", "k7mp2xqa9d", tiny, sizeof(tiny));
    assert(strlen(tiny) < sizeof(tiny));

    wifi_files_format_size(0, buf, sizeof(buf));
    assert(strcmp(buf, "0 B") == 0);
    wifi_files_format_size(512, buf, sizeof(buf));
    assert(strcmp(buf, "512 B") == 0);
    wifi_files_format_size(1536, buf, sizeof(buf));
    assert(strcmp(buf, "1.5 KB") == 0);
    wifi_files_format_size(2 * 1024 * 1024 + 512 * 1024, buf, sizeof(buf));
    assert(strcmp(buf, "2.5 MB") == 0);

    wifi_files_json_escape("a\"b\\c\n", buf, sizeof(buf));
    assert(strcmp(buf, "a\\\"b\\\\c\\u000a") == 0);

    uint16_t d = 0, t = 0;
    wifi_files_dos_datetime_from_name("biomap_2026-11-21_14-32-06.csv", &d, &t);
    assert(d == (((2026u - 1980u) << 9) | (11u << 5) | 21u));
    assert(t == ((14u << 11) | (32u << 5) | (6u >> 1)));

    // 1970 (GPS clock not set) and impossible dates fall back to 1980-01-01 00:00:00.
    wifi_files_dos_datetime_from_name("biomap_1970-01-01_00-00-00.csv", &d, &t);
    assert(d == ((1u << 5) | 1u) && t == 0u);
    wifi_files_dos_datetime_from_name("biomap_2026-02-30_12-00-00.csv", &d, &t);
    assert(d == ((1u << 5) | 1u) && t == 0u);
    wifi_files_dos_datetime_from_name("biomap_2024-02-29_12-00-00.csv", &d, &t);
    assert(d == (((2024u - 1980u) << 9) | (2u << 5) | 29u));
    printf("  QR, size, JSON escape, DOS datetime: ok\n");
}

typedef struct {
    uint8_t* data;
    size_t   len;
    size_t   cap;
} MemSink;

static bool mem_sink_write(void* ctx, const uint8_t* data, size_t len) {
    MemSink* s = (MemSink*)ctx;
    if(s->len + len > s->cap) return false;
    memcpy(s->data + s->len, data, len);
    s->len += len;
    return true;
}

static uint16_t rd_le16(const uint8_t* p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static uint32_t rd_le32(const uint8_t* p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void test_zip_stream_empty_and_multi(void) {
    uint8_t out[4096];
    MemSink sink = {out, 0, sizeof(out)};
    ZipStreamEntry entries[4];
    ZipStream zs;

    // 1. Empty archive = 22-byte EOCD.
    assert(zip_stream_calc_total_size(NULL, 0) == 22);
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    assert(zip_stream_finish(&zs));
    assert(sink.len == 22 && zs.bytes_written == 22);
    assert(rd_le32(out) == 0x06054B50u);
    assert(rd_le16(out + 8) == 0 && rd_le16(out + 10) == 0);

    // 2. Two files with known payloads ("123456789" has standard CRC-32 0xCBF43926).
    const char* f1_name = "biomap_2026-11-21_14-32-06.csv";
    const char* f1_data = "123456789";
    const char* f2_name = "empty.csv";
    memset(entries, 0, sizeof(entries));
    strcpy(entries[0].name, f1_name);
    entries[0].size = 9;
    strcpy(entries[1].name, f2_name);
    entries[1].size = 0;

    uint64_t expected_total = zip_stream_calc_total_size(entries, 2);
    assert(zip_stream_fits_zip32(expected_total, 2));
    // Guard against WebServer's 32-bit CONTENT_LENGTH_UNKNOWN / _NOT_SET sentinels.
    assert(zip_stream_fits_zip32(0x7FFFFFFFULL, 1));
    assert(!zip_stream_fits_zip32(0x80000000ULL, 1));
    assert(!zip_stream_fits_zip32(0xFFFFFFFEULL, 1));
    assert(!zip_stream_fits_zip32(0xFFFFFFFFULL, 1));

    sink.len = 0;
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    uint16_t d = 0, t = 0;
    wifi_files_dos_datetime_from_name(f1_name, &d, &t);

    // Stream file 1 in two chunks to test incremental CRC-32.
    assert(zip_stream_begin_file(&zs, f1_name, 9, d, t));
    assert(zip_stream_write_data(&zs, (const uint8_t*)f1_data, 4));
    assert(zip_stream_write_data(&zs, (const uint8_t*)f1_data + 4, 5));
    // Reject extra bytes past expected_size.
    assert(!zip_stream_write_data(&zs, (const uint8_t*)"X", 1));
    assert(zip_stream_end_file(&zs));

    // Stream empty file 2.
    assert(zip_stream_begin_file(&zs, f2_name, 0, 0x0021u, 0x0000u));
    assert(zip_stream_end_file(&zs));

    assert(zip_stream_finish(&zs));
    assert(sink.len == (size_t)expected_total);
    assert(zs.bytes_written == (uint32_t)expected_total);

    // Check Local File Header 1 + payload + Data Descriptor 1.
    size_t n1 = strlen(f1_name);
    assert(rd_le32(out + 0) == 0x04034B50u);
    assert(rd_le16(out + 6) == 0x0808u);  // bit 3 + UTF-8
    assert(rd_le16(out + 26) == n1);
    assert(memcmp(out + 30, f1_name, n1) == 0);
    assert(memcmp(out + 30 + n1, f1_data, 9) == 0);
    size_t dd1 = 30 + n1 + 9;
    assert(rd_le32(out + dd1) == 0x08074B50u);
    assert(rd_le32(out + dd1 + 4) == 0xCBF43926u);  // standard CRC-32("123456789")
    assert(rd_le32(out + dd1 + 8) == 9u);
    assert(rd_le32(out + dd1 + 12) == 9u);

    // Check EOCD points cleanly to Central Directory with 2 entries.
    size_t eocd = sink.len - 22;
    assert(rd_le32(out + eocd) == 0x06054B50u);
    assert(rd_le16(out + eocd + 8) == 2 && rd_le16(out + eocd + 10) == 2);
    uint32_t cd_size = rd_le32(out + eocd + 12);
    uint32_t cd_off = rd_le32(out + eocd + 16);
    assert(cd_off + cd_size == eocd);
    assert(rd_le32(out + cd_off) == 0x02014B50u);
    assert(rd_le32(out + cd_off + 16) == 0xCBF43926u);
    assert(rd_le32(out + cd_off + 42) == 0u);  // local_header_offset of file 1

    // Short-write guard: ending a file before expected_size bytes fails.
    sink.len = 0;
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    assert(zip_stream_begin_file(&zs, "short.csv", 10, 0x0021u, 0));
    assert(zip_stream_write_data(&zs, (const uint8_t*)"1234", 4));
    assert(!zip_stream_end_file(&zs));

    // Write the 2-file ZIP to build/test_zip_stream.zip so run_tests.sh can
    // also cross-check it with Python's standard zipfile module if desired.
    sink.len = 0;
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    assert(zip_stream_begin_file(&zs, f1_name, 9, d, t));
    assert(zip_stream_write_data(&zs, (const uint8_t*)f1_data, 9));
    assert(zip_stream_end_file(&zs));
    assert(zip_stream_begin_file(&zs, f2_name, 0, 0x0021u, 0));
    assert(zip_stream_end_file(&zs));
    assert(zip_stream_finish(&zs));
    FILE* fp = fopen("build/test_zip_stream.zip", "wb");
    if(fp) {
        assert(fwrite(out, 1, sink.len, fp) == sink.len);
        fclose(fp);
    }
    printf("  Store-mode streaming ZIP (exact length, CRC-32, EOCD): ok\n");
}

// ── Keys ────────────────────────────────────────────────────────────────

// Every character that is a button, from the keyboard (with or without Fn)
// or a serial monitor, and that nothing else is.
static void test_key_map(void) {
    static const struct {
        int        ch;
        SessionKey key;
    } MAP[] = {
        {';', SessionKeyUp},    {':', SessionKeyUp},
        {'.', SessionKeyDown},  {'>', SessionKeyDown},
        {',', SessionKeyLeft},  {'<', SessionKeyLeft},
        {'/', SessionKeyRight}, {'?', SessionKeyRight},
        {'`', SessionKeyBack},  {'~', SessionKeyBack},
        {0x1B, SessionKeyBack}, {0x7F, SessionKeyBack},
        {'\r', SessionKeyOk},   {'\n', SessionKeyOk},
    };
    size_t buttons = 0;
    for(int ch = -1; ch < 256; ch++) {
        SessionKey key = SessionKeyOk;
        bool is_button = key_map_char(ch, &key);
        bool listed = false;
        for(size_t i = 0; i < sizeof(MAP) / sizeof(MAP[0]); i++) {
            if(MAP[i].ch != ch) continue;
            listed = true;
            assert(is_button && key == MAP[i].key);
        }
        assert(is_button == listed);
        if(is_button) buttons++;
    }
    assert(buttons == sizeof(MAP) / sizeof(MAP[0]));
    printf("  character to button: ok\n");
}

// ── Startup splash animation math ────────────────────────────────────────

static void test_splash_anim(void) {
    // Easing boundaries and overshoot.
    assert(splash_ease(SplashEaseLinear, -0.5f) == 0.0f);
    assert(splash_ease(SplashEaseLinear, 1.5f) == 1.0f);
    assert(splash_ease(SplashEaseOutCubic, 0.0f) == 0.0f);
    assert(splash_ease(SplashEaseOutCubic, 1.0f) == 1.0f);
    assert(splash_ease(SplashEaseOutBack, 0.7f) > 1.0f);  // characteristic overshoot

    // Timeline progression: extended Earth spin -> London -> body (with square wave) -> clean title -> done.
    SplashFrameState s0 = {}, s_orbit = {}, s_mid = {}, s_london = {};
    SplashFrameState s_body = {}, s_hero_start = {}, s_hero = {}, s_end = {};
    splash_eval_frame(0, &s0);
    splash_eval_frame(1100, &s_orbit);
    splash_eval_frame(3000, &s_mid);
    splash_eval_frame(3850, &s_london);
    splash_eval_frame(4900, &s_body);
    splash_eval_frame(6600, &s_hero_start);
    splash_eval_frame(SPLASH_HOLD_MS, &s_hero);
    splash_eval_frame(SPLASH_TOTAL_MS, &s_end);

    assert(s0.global_alpha == 0.0f);
    assert(s_orbit.globe_radius > 40.0f && s_orbit.globe_radius < 55.0f);
    // Logarithmic dive passes smoothly through mid-scale on the way to London.
    assert(s_mid.globe_radius > 110.0f && s_mid.globe_radius < 220.0f);
    assert(s_london.globe_radius > 400.0f);
    assert(s_london.cam_lat_deg > SPLASH_TARGET_LAT_DEG - 0.1f &&
           s_london.cam_lat_deg < SPLASH_TARGET_LAT_DEG + 0.1f);
    assert(s_london.cam_lon_deg > SPLASH_TARGET_LON_DEG - 0.1f &&
           s_london.cam_lon_deg < SPLASH_TARGET_LON_DEG + 0.1f);
    // Body emerges directly from London with the square-wave tracing inside the chest.
    assert(s_body.body_alpha > 0.8f && s_body.symbol_alpha > 0.8f && s_body.symbol_cell < 3.0f);
    // Hero frame holds steady on a clean dark screen (globe, body, stars all fully faded to 0).
    assert(s_hero_start.globe_alpha == 0.0f && s_hero_start.body_alpha == 0.0f &&
           s_hero_start.star_alpha == 0.0f);
    assert(s_hero_start.symbol_progress >= 0.99f && s_hero_start.symbol_cell > 5.4f &&
           s_hero_start.title_alpha >= 0.99f && s_hero_start.bar_progress >= 0.99f &&
           s_hero_start.coord_alpha >= 0.99f);
    assert(s_hero.symbol_progress >= 0.99f && s_hero.title_alpha >= 0.99f &&
           s_hero.bar_progress >= 0.99f && s_hero.global_alpha >= 0.99f);
    assert(s_end.global_alpha <= 0.01f);

    // Spherical projection: the point under the camera lands on the sphere's centre (cx, cy), z = 1.
    float sx = 0, sy = 0, sz = 0;
    bool vis = splash_project_latlon(SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                     SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                     120.0f, 67.5f, 46.0f, &sx, &sy, &sz);
    assert(vis && sz > 0.999f);
    assert(sx > 119.9f && sx < 120.1f && sy > 67.4f && sy < 67.6f);
    // Antipode is on the far hemisphere (not visible).
    vis = splash_project_latlon(-SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG + 180.0f,
                                SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                120.0f, 67.5f, 46.0f, &sx, &sy, &sz);
    assert(!vis && sz < -0.99f);

    // The continents include Great Britain (the focus), which clips cleanly seen from above London.
    size_t cont_n = 0;
    const SplashContinent* conts = splash_continents(&cont_n);
    assert(conts && cont_n >= 8);
    int focus_count = 0;
    for(size_t i = 0; i < cont_n; i++) {
        if(conts[i].is_focus) {
            focus_count++;
            SplashPt2 poly[48];
            size_t pn = splash_clip_continent(&conts[i],
                                              SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                              120.0f, 67.5f, 440.0f, poly, 48);
            assert(pn >= 3);
        }
    }
    assert(focus_count == 1);

    // Bio Mapping 2 favicon path matches exact 10x10 waveform (length = 20 units).
    size_t vcount = 0;
    float total_len = 0.0f;
    const SplashSymPt* path = splash_symbol_path(&vcount, &total_len);
    assert(path && vcount == SPLASH_SYMBOL_VERTS && total_len == 20.0f);
    float sum = 0.0f;
    for(size_t i = 0; i + 1 < vcount; i++) {
        int dx = (int)path[i + 1].x - (int)path[i].x;
        int dy = (int)path[i + 1].y - (int)path[i].y;
        assert((dx == 0) != (dy == 0));  // strictly orthogonal steps
        sum += (float)(dx < 0 ? -dx : dx) + (float)(dy < 0 ? -dy : dy);
    }
    assert(sum == total_len);

    printf("  splash globe -> body -> square-wave logo: ok\n");
}

// ── Write queue ─────────────────────────────────────────────────────────

// Bytes come out in the order they went in, across the end of the memory,
// whatever sizes they are put in and written out in.
static void test_write_queue_order(void) {
    uint8_t mem[100];
    WriteQueue q;
    write_queue_init(&q, mem, sizeof(mem));
    unsigned seed = 1;
    uint8_t next_in = 0, next_out = 0;
    size_t total_in = 0, total_out = 0;
    for(int round = 0; round < 5000; round++) {
        seed = seed * 1103515245u + 12345u;
        uint8_t chunk[60];
        size_t n = (seed >> 16) % sizeof(chunk);
        for(size_t i = 0; i < n; i++) chunk[i] = (uint8_t)(next_in + i);
        size_t took = write_queue_put(&q, chunk, n);
        assert(took <= n && q.count <= sizeof(mem));
        next_in = (uint8_t)(next_in + took);
        total_in += took;
        // Write out some of it, one piece at a time.
        size_t want = (seed >> 8) % 80;
        while(want > 0) {
            const uint8_t* p;
            size_t m = write_queue_peek(&q, &p);
            if(m == 0) break;
            assert(p >= mem && p + m <= mem + sizeof(mem));  // never past the end
            if(m > want) m = want;
            for(size_t i = 0; i < m; i++) assert(p[i] == (uint8_t)(next_out + i));
            next_out = (uint8_t)(next_out + m);
            total_out += m;
            write_queue_drop(&q, m);
            want -= m;
        }
        assert(total_in - total_out == q.count);
    }
    assert(total_in > 10000);
    printf("  order kept across the end of the memory: ok\n");
}

static void test_write_queue_full_and_clear(void) {
    uint8_t mem[16];
    WriteQueue q;
    write_queue_init(&q, mem, sizeof(mem));
    const char* text = "abcdefghijklmnopqrstuvwxyz";
    assert(write_queue_put(&q, text, 10) == 10);
    assert(write_queue_put(&q, text + 10, 10) == 6);  // only what fits
    assert(write_queue_put(&q, text, 1) == 0);
    const uint8_t* p;
    assert(write_queue_peek(&q, &p) == 16 && memcmp(p, text, 16) == 0);
    write_queue_drop(&q, 12);
    assert(write_queue_put(&q, "XYZ", 3) == 3);  // lands at the start
    assert(write_queue_peek(&q, &p) == 4 && memcmp(p, "mnop", 4) == 0);
    write_queue_drop(&q, 4);
    assert(write_queue_peek(&q, &p) == 3 && memcmp(p, "XYZ", 3) == 0);
    write_queue_drop(&q, 99);  // no more than is waiting
    assert(q.count == 0 && write_queue_peek(&q, &p) == 0);
    write_queue_put(&q, text, 5);
    write_queue_clear(&q);
    assert(q.count == 0 && write_queue_peek(&q, &p) == 0);
    printf("  full queue takes only what fits; drop and clear: ok\n");
}

// ── Standalone 48 kHz GSR audification ──────────────────────────────────

static void test_gsr_audio_settle_and_scale_invariance(void) {
    GsrAudio dry, warm;
    gsr_audio_init(&dry, GsrAudioDrone);
    gsr_audio_init(&warm, GsrAudioDrone);

    // Open-circuit (< 100 nS) stays silent.
    for(int i = 0; i < 20; i++) {
        gsr_audio_tick(&dry, 18.0f, true);
        assert(!dry.has_contact && dry.target_gate == 0.0f);
    }
    int16_t pcm[512];
    gsr_audio_render(&dry, pcm, 512);
    for(int i = 0; i < 512; i++) assert(pcm[i] == 0);

    // Fresh finger contact settles silently for GSR_AUDIO_SETTLE_TICKS - 1 ticks,
    // then opens cleanly right at the resting pitch with zero startle jump.
    for(int t = 1; t <= GSR_AUDIO_SETTLE_TICKS; t++) {
        gsr_audio_tick(&dry, 1500.0f, true);
        gsr_audio_tick(&warm, 15000.0f, true);
        if(t < GSR_AUDIO_SETTLE_TICKS) {
            assert(!dry.has_contact && dry.target_gate == 0.0f);
        }
    }
    assert(dry.has_contact && dry.target_gate == 1.0f);
    assert(fabsf(dry.pitch_norm - GSR_AUDIO_REST_NORM) < 1e-4f);
    assert(fabsf(warm.pitch_norm - GSR_AUDIO_REST_NORM) < 1e-4f);

    // Same 10% proportional rise on dry (1.5 uS) and warm (15 uS) skin gives
    // identical pitch movement.
    for(int t = 0; t < 15; t++) {
        float frac = 1.0f + 0.10f * ((float)(t + 1) / 15.0f);
        gsr_audio_tick(&dry, 1500.0f * frac, true);
        gsr_audio_tick(&warm, 15000.0f * frac, true);
    }
    assert(dry.pitch_norm > GSR_AUDIO_REST_NORM + 0.10f);
    assert(fabsf(dry.pitch_norm - warm.pitch_norm) < 1e-4f);
    assert(fabsf(dry.target_hz - warm.target_hz) < 5e-3f);

    // Musical pitch helper formats standard note names cleanly.
    char note[8];
    gsr_audio_hz_note_name(110.0f, note, sizeof(note));
    assert(strcmp(note, "A2") == 0);
    gsr_audio_hz_note_name(130.8128f, note, sizeof(note));
    assert(strcmp(note, "C3") == 0);
    gsr_audio_hz_note_name(196.0f, note, sizeof(note));
    assert(strcmp(note, "G3") == 0);
    gsr_audio_hz_note_name(329.6276f, note, sizeof(note));
    assert(strcmp(note, "E4") == 0);
    printf("  contact settle, dry/warm scale invariance, and note labels: ok\n");
}

static void test_gsr_audio_arousal_relax_and_gait_filter(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) {
        gsr_audio_tick(&a, 5000.0f, true);
    }
    float rest_hz = a.target_hz;
    float expect_rest = gsr_audio_drive_to_hz(GsrAudioDrone, 0.0f);
    assert(fabsf(rest_hz - expect_rest) < 0.2f);
    // Past the settling minute, so the starting point no longer moves.
    for(int t = 0; t < GSR_AUDIO_SETTLING_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
    assert(a.settling_left == 0);
    assert(fabsf(a.target_hz - rest_hz) < 0.01f);

    // 1.8 Hz walking footstep ripple (+/- 40 nS around 5000 nS) is rejected.
    for(int t = 0; t < 100; t++) {
        float step_ripple = 40.0f * sinf(2.0f * 3.14159265f * 1.8f * ((float)t * 0.1f));
        gsr_audio_tick(&a, 5000.0f + step_ripple, true);
        if(t > 20) {
            assert(fabsf(a.target_hz - rest_hz) < 1.0f);
        }
    }

    // Startle (+15% rise over 2 s) glides pitch smoothly upward; gradual breath
    // recovery back below 5000 nS glides pitch down below the resting note.
    for(int t = 1; t <= 20; t++) {
        gsr_audio_tick(&a, 5000.0f * (1.0f + 0.15f * ((float)t / 20.0f)), true);
    }
    float peak_hz = a.target_hz;
    assert(peak_hz > rest_hz + 45.0f);

    for(int t = 1; t <= 80; t++) {
        float u = (float)t / 80.0f;
        float ns = 5750.0f - (5750.0f - 4600.0f) * u;
        gsr_audio_tick(&a, ns, true);
    }
    assert(a.target_hz < rest_hz - 10.0f);

    // Single-tick > 500 nS cuff re-seat jump re-primes without spiking slope,
    // and the step is heard in full.
    for(int t = 0; t < 100; t++) gsr_audio_tick(&a, 4600.0f, true);
    gsr_audio_tick(&a, 6200.0f, true);
    assert(fabsf(a.smooth_dlog_s) < 1e-5f);
    assert(fabsf(a.target_hz - rest_hz * powf(6200.0f / 5000.0f, 1.5f)) < 0.1f);

    // Regression test: putting fingers on the cuffs gradually over 1.5 s
    // (300 nS -> 4500 nS ramp) must NEVER leave lpf3_ns lagging behind raw_ns
    // when contact settles, so pitch opens right at the calm resting hum
    // and stays there instead of jumping to maximum frequency!
    GsrAudio grab;
    gsr_audio_init(&grab, GsrAudioDrone);
    for(int t = 0; t < 15; t++) {
        float ramp_ns = 300.0f + (4500.0f - 300.0f) * ((float)(t + 1) / 15.0f);
        gsr_audio_tick(&grab, ramp_ns, true);
    }
    for(int t = 0; t < 30; t++) {
        gsr_audio_tick(&grab, 4500.0f, true);
    }
    assert(grab.has_contact);
    assert(fabsf(grab.target_hz - expect_rest) < 0.5f);
    assert(fabsf(grab.pitch_norm - GSR_AUDIO_REST_NORM) < 0.005f);

    // Sensitivity control (10%..150%): 10% vs 100% vs 150% scales response
    // amplitude while the starting point stays at GSR_AUDIO_REST_NORM,
    // and clamps out-of-range inputs cleanly to [10%, 150%].
    GsrAudio low_s, mid_s, hi_s, clamp_lo, clamp_hi;
    gsr_audio_init(&low_s,    GsrAudioDrone);
    gsr_audio_init(&mid_s,    GsrAudioDrone);
    gsr_audio_init(&hi_s,     GsrAudioDrone);
    gsr_audio_init(&clamp_lo, GsrAudioDrone);
    gsr_audio_init(&clamp_hi, GsrAudioDrone);
    gsr_audio_set_sensitivity_pct(&low_s,    10);
    gsr_audio_set_sensitivity_pct(&mid_s,    100);
    gsr_audio_set_sensitivity_pct(&hi_s,     150);
    gsr_audio_set_sensitivity_pct(&clamp_lo, 1);
    gsr_audio_set_sensitivity_pct(&clamp_hi, 500);
    assert(fabsf(clamp_lo.sens_scale - 0.10f) < 1e-5f);
    assert(fabsf(clamp_hi.sens_scale - 1.50f) < 1e-5f);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) {
        gsr_audio_tick(&low_s, 5000.0f, true);
        gsr_audio_tick(&mid_s, 5000.0f, true);
        gsr_audio_tick(&hi_s,  5000.0f, true);
    }
    assert(fabsf(low_s.pitch_norm - GSR_AUDIO_REST_NORM) < 1e-4f);
    assert(fabsf(hi_s.pitch_norm  - GSR_AUDIO_REST_NORM) < 1e-4f);
    for(int t = 1; t <= 12; t++) {
        float ns = 5000.0f * (1.0f + 0.04f * ((float)t / 12.0f));
        gsr_audio_tick(&low_s, ns, true);
        gsr_audio_tick(&mid_s, ns, true);
        gsr_audio_tick(&hi_s,  ns, true);
    }
    assert(low_s.pitch_norm > GSR_AUDIO_REST_NORM);
    assert(mid_s.pitch_norm > low_s.pitch_norm + 0.06f);
    assert(hi_s.pitch_norm  > mid_s.pitch_norm + 0.04f);

    // Logarithmic volume curve: 6.0 dB per 10% step down to -54 dB at 10%, 0 at 0%.
    assert(gsr_audio_volume_pct_to_gain(0) == 0.0f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(100) - 1.0f) < 1e-5f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(80)  - 0.251189f) < 1e-4f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(50)  - 0.031623f) < 1e-4f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(10)  - 0.001995f) < 1e-5f);
    printf("  arousal glide, gait filter, 10-150%% sensitivity & log volume curve: ok\n");
}

static void test_gsr_audio_modes_click_free_render(void) {
    assert(GSR_AUDIO_SAMPLE_RATE == 48000);
    assert(GsrAudioModeCount == 7);  // Off + Drone, Breath, Chord, Bowls, Rain, Chimes

    // Forward & backward soundscape cycling covers all 6 active soundscapes cleanly.
    GsrAudioMode cur = GsrAudioDrone;
    for(int i = 0; i < 6; i++) cur = gsr_audio_cycle_soundscape(cur, true);
    assert(cur == GsrAudioDrone);
    cur = gsr_audio_cycle_soundscape(GsrAudioDrone, false);
    assert(cur == GsrAudioChimes);

    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    gsr_audio_set_volume_pct(&a, 100);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS + 5; t++) {
        gsr_audio_tick(&a, 4000.0f, true);
    }

    int16_t pcm[3840];  // 80 ms block at 48 kHz
    int16_t prev = 0;
    const GsrAudioMode modes[6] = {
        GsrAudioDrone, GsrAudioBreath, GsrAudioChord,
        GsrAudioBowls, GsrAudioRain,   GsrAudioChimes
    };

    for(int m = 0; m < 6; m++) {
        gsr_audio_set_mode(&a, modes[m]);
        int32_t max_abs = 0;
        int32_t max_step = 0;
        float min_breath = 1.0f, max_breath = 0.0f;
        for(int blk = 0; blk < 28; blk++) {  // ~2.24 s per soundscape
            if(blk == 8) gsr_audio_set_volume_pct(&a, 60);
            if(blk == 12) gsr_audio_set_volume_pct(&a, 100);
            gsr_audio_tick(&a, 4000.0f + 35.0f * (float)blk, true);
            gsr_audio_render(&a, pcm, 3840);
            if(modes[m] == GsrAudioBreath) {
                if(a.breath_level < min_breath) min_breath = a.breath_level;
                if(a.breath_level > max_breath) max_breath = a.breath_level;
            }
            for(size_t i = 0; i < 3840; i++) {
                int32_t v = pcm[i] < 0 ? -(int32_t)pcm[i] : (int32_t)pcm[i];
                if(v > max_abs) max_abs = v;
                int32_t step = (int32_t)pcm[i] - (int32_t)prev;
                if(step < 0) step = -step;
                if(step > max_step) max_step = step;
                prev = pcm[i];
            }
        }
        assert(max_abs > 2500 && max_abs <= 30000);
        // Continuous 48 kHz audio across all 6 soundscapes never clicks sample-to-sample.
        assert(max_step < 2600);
        if(modes[m] == GsrAudioBreath) {
            assert(max_breath - min_breath > 0.25f);
        }
    }

    // Muting (GsrAudioOff) is also the Esc fade (gsr_audio_cardputer_stop):
    // from full sound it reaches exact zero, with no click, within two
    // 80 ms blocks, and the block that finishes the fade ends in silence.
    gsr_audio_set_mode(&a, GsrAudioDrone);
    int32_t steady_step = 0;
    for(int blk = 0; blk < 60; blk++) {  // 4.8 s: the 400 ms fade-in is done
        gsr_audio_tick(&a, 4000.0f, true);
        gsr_audio_render(&a, pcm, 3840);
        for(size_t i = 1; blk >= 30 && i < 3840; i++) {
            int32_t step = abs((int32_t)pcm[i] - (int32_t)pcm[i - 1]);
            if(step > steady_step) steady_step = step;
        }
    }
    assert(a.cur_gate > 0.99f);
    prev = pcm[3839];
    gsr_audio_set_mode(&a, GsrAudioOff);
    int blocks = 0;
    int32_t fade_step = 0;
    while(!(a.mode == GsrAudioOff && a.cur_gate == 0.0f)) {
        gsr_audio_render(&a, pcm, 3840);
        blocks++;
        for(size_t i = 0; i < 3840; i++) {
            int32_t step = (int32_t)pcm[i] - (int32_t)prev;
            if(step < 0) step = -step;
            if(step > fade_step) fade_step = step;
            prev = pcm[i];
        }
        assert(blocks <= 2);
    }
    assert(fade_step <= steady_step);  // no bigger than the note's own waveform
    for(size_t i = 3000; i < 3840; i++) assert(pcm[i] == 0);
    gsr_audio_render(&a, pcm, 3840);
    for(size_t i = 0; i < 3840; i++) assert(pcm[i] == 0);
    printf("  all 6 soundscapes (DRONE, BREATH, CHORD, BOWLS, RAIN, CHIMES), mute/Esc fade: ok\n");
}

static void test_gsr_audio_rain_drops_and_bowl_note(void) {
    // RAIN: at rest (u ~ 0.30) sparse Minnaert puddle drips come at ~2.4/s
    // starting in 950..2150 Hz and chirping upward as they decay, alongside
    // frequent broadband raindrop micro-impacts (~32/s).
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioRain);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS + 5; t++) gsr_audio_tick(&a, 4000.0f, true);
    int16_t one;
    int drips = 0;
    int impacts = 0;
    bool saw_chirp_up = false;
    float lo = 1e9f, hi = 0.0f;
    for(int t = 0; t < 120; t++) {  // 12 s
        gsr_audio_tick(&a, 4000.0f, true);
        for(int i = 0; i < 4800; i++) {
            float before_atk = a.drop_atk_rem;
            float before_w   = a.drop_w;
            uint8_t before_imp = a.imp_next_slot;
            gsr_audio_render(&a, &one, 1);
            if(a.imp_next_slot != before_imp) impacts++;
            if(a.drop_atk_rem > before_atk) {
                drips++;
                float hz = a.drop_w * (float)GSR_AUDIO_SAMPLE_RATE / (2.0f * 3.14159265f);
                if(hz < lo) lo = hz;
                if(hz > hi) hi = hz;
            } else if(a.drop_w > before_w && (a.drop_s * a.drop_s + a.drop_c * a.drop_c) > 0.001f) {
                saw_chirp_up = true;
            }
        }
    }
    assert(impacts >= 200 && impacts <= 800);
    assert(drips >= 10 && drips <= 80);
    assert(lo >= 949.0f && hi <= 2200.0f && hi - lo > 400.0f);
    assert(saw_chirp_up);

    // BOWLS & CHIMES: the pitch shown stays on the note last struck; the 10 Hz
    // tick must not overwrite it.
    GsrAudio b;
    gsr_audio_init(&b, GsrAudioBowls);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&b, 4000.0f, true);
    int16_t pcm[4800];
    for(int t = 0; t < 30; t++) {  // 3 s: the first strike is at 0.15 s
        gsr_audio_tick(&b, 4000.0f * (1.0f + 0.004f * (float)t), true);
        gsr_audio_render(&b, pcm, 4800);
    }
    int last_b = b.bowl_next_slot ^ 1;
    assert(b.bowl_dec[last_b] > 0.0f);
    assert(fabsf(b.target_hz - b.bowl_hz[last_b]) < 1e-3f);

    GsrAudio c;
    gsr_audio_init(&c, GsrAudioChimes);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&c, 4000.0f, true);
    for(int t = 0; t < 20; t++) {  // 2 s: the first chime is at 0.12 s
        gsr_audio_tick(&c, 4000.0f * (1.0f + 0.003f * (float)t), true);
        gsr_audio_render(&c, pcm, 4800);
    }
    int last_c = (c.chime_next_slot + GSR_AUDIO_CHIME_VOICES - 1) % GSR_AUDIO_CHIME_VOICES;
    assert(c.chime_dec[last_c] > 0.0f);
    assert(fabsf(c.target_hz - c.chime_hz[last_c]) < 1e-3f);
    printf("  RAIN impacts + upward-chirp drips, BOWLS & CHIMES struck note: ok\n");
}

// Takes the skin signal from `from` to `to` nS over `ticks`, then holds it for
// `hold` ticks.
static void gsr_audio_move_and_hold(GsrAudio* a, float from, float to, int ticks, int hold) {
    for(int t = 1; t <= ticks; t++) {
        gsr_audio_tick(a, from + (to - from) * ((float)t / (float)ticks), true);
    }
    for(int t = 0; t < hold; t++) gsr_audio_tick(a, to, true);
}

static void test_gsr_audio_relax_goes_on_and_stays(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    // Touch and steady skin through the settling minute: the starting point stays.
    gsr_audio_move_and_hold(&a, 8000.0f, 8000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    float prev_hz = a.target_hz;
    assert(fabsf(prev_hz - GSR_AUDIO_DRONE_REST_HZ) < 0.1f);

    // Relax by 20% again and again (down to a quarter of the start): every step
    // lowers the pitch by the same interval, 0.8^1.5.
    float ns = 8000.0f;
    for(int step = 0; step < 6; step++) {
        float low_hz = 1e9f;
        for(int t = 1; t <= 300; t++) {
            gsr_audio_tick(&a, ns * (1.0f - 0.2f * ((float)t / 300.0f)), true);
            assert(a.target_hz <= low_hz + 0.01f);  // never rises on the way down
            low_hz = a.target_hz;
        }
        ns *= 0.8f;
        gsr_audio_move_and_hold(&a, ns, ns, 1, 100);
        float settled_hz = a.target_hz;
        assert(fabsf(settled_hz / prev_hz - powf(0.8f, 1.5f)) < 0.002f);
        // Ten minutes of steady skin: the pitch does not creep at all.
        gsr_audio_move_and_hold(&a, ns, ns, 1, 6000);
        assert(fabsf(a.target_hz - settled_hz) < 0.02f);
        prev_hz = settled_hz;
    }
    assert(a.target_hz < 30.0f);

    // A quick fall (20% in 3 s) sinks to its level and never climbs back.
    GsrAudio quick;
    gsr_audio_init(&quick, GsrAudioDrone);
    gsr_audio_move_and_hold(&quick, 5000.0f, 5000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    float lowest_hz = quick.target_hz;
    for(int t = 1; t <= 600; t++) {
        gsr_audio_tick(&quick, (t < 30) ? 5000.0f - 1000.0f * ((float)t / 30.0f) : 4000.0f, true);
        assert(quick.target_hz <= lowest_hz + 0.01f);
        lowest_hz = quick.target_hz;
    }

    // Up works the same way: four times the skin signal is three octaves.
    GsrAudio up;
    gsr_audio_init(&up, GsrAudioDrone);
    gsr_audio_move_and_hold(&up, 4000.0f, 4000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    gsr_audio_move_and_hold(&up, 4000.0f, 16000.0f, 600, 200);
    assert(fabsf(up.target_hz - 8.0f * GSR_AUDIO_DRONE_REST_HZ) < 3.0f);
    float held_hz = up.target_hz;
    gsr_audio_move_and_hold(&up, 16000.0f, 16000.0f, 1, 6000);
    assert(fabsf(up.target_hz - held_hz) < 0.05f);

    // Lifting the fingers off and on sets a new starting point.
    gsr_audio_tick(&up, 20.0f, true);
    gsr_audio_move_and_hold(&up, 16000.0f, 16000.0f, 1, GSR_AUDIO_SETTLE_TICKS);
    assert(fabsf(up.target_hz - GSR_AUDIO_DRONE_REST_HZ) < 0.1f);

    // The only stops are the edges of hearing, and BOWLS and CHIMES stay on
    // pentatonic notes all the way out.
    assert(gsr_audio_drive_to_hz(GsrAudioDrone, -9.0f) == GSR_AUDIO_MIN_HZ);
    assert(gsr_audio_drive_to_hz(GsrAudioDrone, 9.0f) == GSR_AUDIO_MAX_HZ);
    const GsrAudioMode struck[2] = {GsrAudioBowls, GsrAudioChimes};
    for(int k = 0; k < 2; k++) {
        assert(fabsf(gsr_audio_drive_to_hz(struck[k], 0.0f) - (k ? 440.0f : 220.0f)) < 0.01f);
        float last = 0.0f;
        for(float d = -2.0f; d <= 2.0f; d += 0.01f) {
            float hz = gsr_audio_drive_to_hz(struck[k], d);
            int semi = ((int)lroundf(12.0f * log2f(hz / 146.8324f)) % 12 + 12) % 12;
            assert(semi == 0 || semi == 2 || semi == 4 || semi == 7 || semi == 9);
            assert(hz >= last);
            last = hz;
        }
    }
    printf("  relaxing goes on lower and stays, no creep, no limits: ok\n");
}

// The settling minute: fresh cuffs read higher and higher for a minute or two
// (walks 009, 019 and 123). The starting point follows for the first minute,
// so the sound ends near the resting note, and then it never moves again.
// Every fresh touch gets its own settling minute.
static void test_gsr_audio_settling_minute(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    for(int touch = 0; touch < 2; touch++) {
        if(touch) gsr_audio_tick(&a, 20.0f, true);  // fingers off and on again
        gsr_audio_move_and_hold(&a, 2000.0f, 2000.0f, 1, GSR_AUDIO_SETTLE_TICKS);
        assert(a.has_contact && a.settling_left >= GSR_AUDIO_SETTLING_TICKS - 1);

        // Half as much again over the minute: fast at first, then levelling off.
        for(int t = 1; t <= GSR_AUDIO_SETTLING_TICKS; t++) {
            gsr_audio_tick(&a, 3000.0f - 1000.0f * expf(-(float)t / 150.0f), true);
        }
        assert(a.settling_left == 0);
        gsr_audio_move_and_hold(&a, 3000.0f, 3000.0f, 1, 1200);

        // Within a semitone of the resting note. Without the settling minute it
        // would be 1.5^1.5 times higher, over 10 semitones.
        float settled_hz = a.target_hz;
        assert(fabsf(12.0f * log2f(settled_hz / GSR_AUDIO_DRONE_REST_HZ)) < 1.0f);

        // After the minute: ten minutes of steady skin, no creep at all.
        gsr_audio_move_and_hold(&a, 3000.0f, 3000.0f, 1, 6000);
        assert(fabsf(a.target_hz - settled_hz) < 0.02f);
    }
    printf("  settling minute takes up climbing cuffs, then holds still: ok\n");
}

// Fast steps (more than GSR_AUDIO_JUMP_NS in a tick) are heard as they are,
// so nothing is left over afterwards: a fast rise and a slow fall end higher
// only by as much as the skin does (walk 019 at 47 min), and a brief glitch
// leaves no trace (walk 0042).
static void test_gsr_audio_fast_steps_are_heard(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    gsr_audio_move_and_hold(&a, 8000.0f, 8000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    const float start_hz = a.target_hz;

    // 8000 -> 12000 nS in 0.4 s, held for 5 s, then down to 9200 nS over 30 s.
    gsr_audio_move_and_hold(&a, 8000.0f, 12000.0f, 4, 50);
    assert(a.target_hz > 1.5f * start_hz);
    gsr_audio_move_and_hold(&a, 12000.0f, 9200.0f, 300, 100);
    assert(fabsf(a.target_hz - start_hz * powf(9200.0f / 8000.0f, 1.5f)) < 0.5f);

    // A one-tick glitch up, then back down in steps too small to count as jumps.
    const float before_hz = a.target_hz;
    gsr_audio_tick(&a, 11500.0f, true);
    gsr_audio_move_and_hold(&a, 11500.0f, 9200.0f, 10, 200);
    assert(fabsf(a.target_hz - before_hz) < 0.05f);
    printf("  fast steps heard in full, nothing left over: ok\n");
}

// Only BOWLS and CHIMES have the hall echo, and there it reaches the output.
static void test_gsr_audio_echo_only_on_struck_notes(void) {
    static GsrAudio with, without;
    static int16_t pcm_with[4800], pcm_without[4800];
    for(int m = GsrAudioDrone; m < GsrAudioModeCount; m++) {
        gsr_audio_init(&with, (GsrAudioMode)m);
        gsr_audio_set_volume_pct(&with, 100);
        for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&with, 5000.0f, true);
        for(int t = 0; t < 10; t++) {  // 1.0 s: the first strike is at 0.15 s
            gsr_audio_tick(&with, 5000.0f, true);
            gsr_audio_render(&with, pcm_with, 4800);
        }
        int32_t fdn_peak = 0;
        for(size_t i = 0; i < GSR_AUDIO_FDN_TOTAL; i++) {
            int32_t v = abs(with.fdn_buf[i]);
            if(v > fdn_peak) fdn_peak = v;
        }
        // Render the same 100 ms again with the stored echo wiped.
        without = with;
        memset(without.fdn_buf, 0, sizeof(without.fdn_buf));
        memset(without.fdn_lp, 0, sizeof(without.fdn_lp));
        gsr_audio_render(&with, pcm_with, 4800);
        gsr_audio_render(&without, pcm_without, 4800);
        int32_t heard = 0;
        for(size_t i = 0; i < 4800; i++) {
            int32_t d = abs((int32_t)pcm_with[i] - (int32_t)pcm_without[i]);
            if(d > heard) heard = d;
        }
        if(m == GsrAudioBowls || m == GsrAudioChimes) {
            assert(fdn_peak > 400 && fdn_peak < 32700);
            assert(heard > 300);
        } else {
            assert(fdn_peak == 0 && heard == 0);
        }
    }
    printf("  hall echo heard on BOWLS and CHIMES, absent elsewhere: ok\n");
}

// CHORD: the 7th (E4) and 9th (G4) are closed or nearly so at rest and open
// with a response, wherever the resting point is set.
static float gsr_audio_tone_level(const int16_t* pcm, size_t n, float hz) {
    float re = 0.0f, im = 0.0f;
    for(size_t i = 0; i < n; i++) {
        float t = 2.0f * 3.14159265f * fmodf(hz * (float)i / (float)GSR_AUDIO_SAMPLE_RATE, 1.0f);
        re += (float)pcm[i] * cosf(t);
        im += (float)pcm[i] * sinf(t);
    }
    return 2.0f * sqrtf(re * re + im * im) / (float)n;
}

static void test_gsr_audio_chord_opens_from_rest(void) {
    static GsrAudio a;
    static int16_t pcm[48000];
    float e4[2], g4[2];
    const float us[2] = {GSR_AUDIO_REST_NORM, GSR_AUDIO_REST_NORM + 0.20f};
    for(int k = 0; k < 2; k++) {
        gsr_audio_init(&a, GsrAudioChord);
        gsr_audio_set_volume_pct(&a, 100);
        for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
        a.pitch_norm = us[k];
        for(int t = 0; t < 4; t++) gsr_audio_render(&a, pcm, 48000);  // fade-in done
        e4[k] = gsr_audio_tone_level(pcm, 48000, 329.6276f);
        g4[k] = gsr_audio_tone_level(pcm, 48000, 391.9954f);
    }
    assert(e4[1] > 3.0f * e4[0]);
    assert(g4[0] < 20.0f && g4[1] > 300.0f);
    printf("  CHORD upper notes open from rest: ok\n");
}

// CHIMES: with steady skin most strikes stay on the note the signal points to.
static void test_gsr_audio_chimes_hold_steady(void) {
    static GsrAudio a;
    static int16_t pcm[480];
    gsr_audio_init(&a, GsrAudioChimes);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
    float own = gsr_audio_drive_to_hz(GsrAudioChimes, 0.0f);
    int strikes = 0, on_note = 0, moved = 0;
    for(int t = 0; t < 60000; t++) {  // 10 min in 10 ms steps
        uint32_t before = a.chime_samples_until_next;
        gsr_audio_render(&a, pcm, 480);
        if(a.chime_samples_until_next > before) {
            strikes++;
            if(fabsf(a.target_hz - own) < 0.01f) on_note++;
            else moved++;
        }
    }
    assert(strikes > 200);
    assert(on_note > strikes * 3 / 4);
    assert(moved > 0);  // still a little variation

    // Minimum clamped frequency still maps to a valid note name ("D#0").
    char note[8];
    gsr_audio_hz_note_name(GSR_AUDIO_MIN_HZ, note, sizeof(note));
    assert(strcmp(note, "D#0") == 0);

    // Unmuting back to the same mode mid-fade immediately restores target_gate.
    gsr_audio_init(&a, GsrAudioDrone);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
    gsr_audio_render(&a, pcm, 480);  // cur_gate > 0
    gsr_audio_set_mode(&a, GsrAudioOff);
    assert(a.target_gate == 0.0f);
    gsr_audio_set_mode(&a, GsrAudioDrone);
    assert(a.target_gate == 1.0f);
    printf("  CHIMES: %d of %d strikes on the signal's own note when steady: ok\n",
           on_note, strikes);
}

// ── Armed start ─────────────────────────────────────────────────────────

// A lock with a good accuracy figure is ready at once; a poor or unknown one
// is ready when the figure comes down to the limit.
static void test_armed_start_ready_when_accurate(void) {
    ArmedStart a = {0};
    assert(!armed_start_gps_ready(&a, false, 2.0f, 1000));   // no lock
    assert(armed_start_gps_ready(&a, true, 2.0f, 1100));
    // biomap_0005_2026-12-14: 26 m at the lock, under 10 m 2.2 s later.
    a = (ArmedStart){0};
    assert(!armed_start_gps_ready(&a, true, GPS_UNKNOWN_DOP, 5000));
    assert(!armed_start_gps_ready(&a, true, 26.0f, 5250));
    assert(!armed_start_gps_ready(&a, true, 10.1f, 7000));
    assert(armed_start_gps_ready(&a, true, ARMED_START_HACC_M, 7200));
    printf("  GPS ready once its accuracy is good enough: ok\n");
}

// A position that never gets accurate is taken after the settling time,
// counted from the start of the lock it has now.
static void test_armed_start_ready_after_settling(void) {
    ArmedStart a = {0};
    const uint32_t t0 = UINT32_MAX - 4000;  // the clock wraps round meanwhile
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0));
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0 + ARMED_START_SETTLE_MS - 1));
    assert(armed_start_gps_ready(&a, true, 60.0f, t0 + ARMED_START_SETTLE_MS));
    // Lost and found again: the count starts over.
    assert(!armed_start_gps_ready(&a, false, 60.0f, t0 + 20000));
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0 + 21000));
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0 + 21000 + ARMED_START_SETTLE_MS - 1));
    assert(armed_start_gps_ready(&a, true, 60.0f, t0 + 21000 + ARMED_START_SETTLE_MS));
    printf("  GPS ready after settling, however poor: ok\n");
}

// Enter before the GPS is ready: nothing starts until it is, then the
// fanfare and the recording come together, once.
static void test_armed_start_records_at_lock(void) {
    ArmedStart a = {0};
    assert(armed_start_poll(&a, false, false) == ArmedStartNothing);
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(a.armed);
    for(int i = 0; i < 1000; i++) assert(armed_start_poll(&a, false, false) == ArmedStartNothing);
    assert(a.armed);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfareAndRecord);
    assert(!a.armed);
    // Also when the file couldn't be started: not tried again by itself.
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);
    printf("  armed, then fanfare and recording at the lock, once: ok\n");
}

// Enter again cancels: the lock then only plays the fanfare.
static void test_armed_start_enter_again_cancels(void) {
    ArmedStart a = {0};
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_enter(&a, false) == ArmedStartCancelled);
    assert(!a.armed);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfare);
    // And a third press arms again.
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    printf("  Enter again cancels: ok\n");
}

static void test_armed_start_gps_already_ready(void) {
    ArmedStart a = {0};
    assert(armed_start_enter(&a, true) == ArmedStartNow);
    assert(!a.armed);
    // Armed, and the GPS ready just as Enter is pressed again: starts.
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_enter(&a, true) == ArmedStartNow);
    assert(!a.armed);
    printf("  GPS already ready, Enter starts at once: ok\n");
}

// Nothing armed: the fanfare plays once per visit and starts nothing.
static void test_armed_start_fanfare_alone(void) {
    ArmedStart a = {0};
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfare);
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);
    assert(armed_start_poll(&a, false, false) == ArmedStartNothing);  // fix lost
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);   // and back
    printf("  nothing armed, one fanfare: ok\n");
}

// The fanfare was heard earlier, then the fix was lost: an armed recording
// still gets its own.
static void test_armed_start_after_earlier_fanfare(void) {
    ArmedStart a = {0};
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfare);
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_poll(&a, false, false) == ArmedStartNothing);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfareAndRecord);
    printf("  armed after an earlier fanfare, it plays again: ok\n");
}

// No sound during a recording, nor on its own after one.
static void test_armed_start_quiet_while_recording(void) {
    ArmedStart a = {0};
    assert(armed_start_enter(&a, true) == ArmedStartNow);
    assert(armed_start_poll(&a, true, true) == ArmedStartNothing);
    assert(armed_start_poll(&a, false, true) == ArmedStartNothing);
    assert(armed_start_poll(&a, true, true) == ArmedStartNothing);
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);  // stopped
    // The next recording can still be armed.
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfareAndRecord);
    printf("  no fanfare during or after a recording: ok\n");
}

// ── Hold to stop ────────────────────────────────────────────────────────

// Held for the whole time: stops, once, with the key that was pressed.
static void test_hold_to_stop_full_hold(void) {
    HoldToStop h = {0};
    assert(hold_to_stop_poll(&h, false, 0) == HoldIdle);
    hold_to_stop_press(&h, SessionKeyBack, 1000);
    assert(hold_to_stop_progress(&h, 1000) == 0.0f);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS / 2) == HoldWaiting);
    assert(hold_to_stop_progress(&h, 1000 + HOLD_TO_STOP_MS / 2) == 0.5f);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS - 1) == HoldWaiting);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS) == HoldDone);
    assert(h.key == SessionKeyBack);
    assert(!h.holding && hold_to_stop_progress(&h, 1000 + HOLD_TO_STOP_MS) == 0.0f);
    // Still held afterwards: nothing more happens, and no hint.
    assert(hold_to_stop_poll(&h, true, 1000 + 2 * HOLD_TO_STOP_MS) == HoldIdle);
    assert(!hold_to_stop_hint_shown(&h, 1000 + 2 * HOLD_TO_STOP_MS));
    printf("  hold to stop: full hold stops once: ok\n");
}

// A tap, or letting go just before the end: nothing stops, the hint shows
// for its time and then goes, once.
static void test_hold_to_stop_let_go_early(void) {
    HoldToStop h = {0};
    hold_to_stop_press(&h, SessionKeyOk, 500);
    assert(hold_to_stop_poll(&h, false, 520) == HoldLetGo);
    assert(!h.holding);
    assert(hold_to_stop_hint_shown(&h, 520));
    assert(hold_to_stop_poll(&h, false, 520 + HOLD_TO_STOP_HINT_MS - 1) == HoldIdle);
    assert(hold_to_stop_hint_shown(&h, 520 + HOLD_TO_STOP_HINT_MS - 1));
    assert(hold_to_stop_poll(&h, false, 520 + HOLD_TO_STOP_HINT_MS) == HoldHintEnded);
    assert(!hold_to_stop_hint_shown(&h, 520 + HOLD_TO_STOP_HINT_MS));
    assert(hold_to_stop_poll(&h, false, 520 + HOLD_TO_STOP_HINT_MS + 1) == HoldIdle);

    hold_to_stop_press(&h, SessionKeyOk, 10000);
    assert(hold_to_stop_poll(&h, true, 10000 + HOLD_TO_STOP_MS - 50) == HoldWaiting);
    assert(hold_to_stop_poll(&h, false, 10000 + HOLD_TO_STOP_MS - 40) == HoldLetGo);
    // Pressing again starts the time again and takes the hint away.
    hold_to_stop_press(&h, SessionKeyOk, 10000 + HOLD_TO_STOP_MS);
    assert(!hold_to_stop_hint_shown(&h, 10000 + HOLD_TO_STOP_MS));
    assert(hold_to_stop_poll(&h, true, 10000 + 2 * HOLD_TO_STOP_MS - 1) == HoldWaiting);
    assert(hold_to_stop_poll(&h, true, 10000 + 2 * HOLD_TO_STOP_MS) == HoldDone);
    printf("  hold to stop: early let-go stops nothing, hint comes and goes: ok\n");
}

// Cancelled (the recording stopped some other way): no stop, no hint.
// Times that pass the 49-day millis() wrap still count right.
static void test_hold_to_stop_cancel_and_wrap(void) {
    HoldToStop h = {0};
    hold_to_stop_press(&h, SessionKeyBack, 100);
    hold_to_stop_cancel(&h);
    assert(hold_to_stop_poll(&h, true, 100 + HOLD_TO_STOP_MS) == HoldIdle);
    assert(!hold_to_stop_hint_shown(&h, 100 + HOLD_TO_STOP_MS));

    // Cancelling while a hint is showing clears the hint as well.
    hold_to_stop_press(&h, SessionKeyOk, 200);
    assert(hold_to_stop_poll(&h, false, 250) == HoldLetGo);
    assert(hold_to_stop_hint_shown(&h, 250));
    hold_to_stop_cancel(&h);
    assert(!hold_to_stop_hint_shown(&h, 250));

    uint32_t t0 = 0xFFFFFFFFu - 500u;
    hold_to_stop_press(&h, SessionKeyBack, t0);
    assert(hold_to_stop_poll(&h, true, t0 + 1000u) == HoldWaiting);
    assert(hold_to_stop_poll(&h, true, t0 + HOLD_TO_STOP_MS) == HoldDone);
    printf("  hold to stop: cancel, and across the millis() wrap: ok\n");
}

// A tap, then a main-loop pause longer than the hold: the let-go is read
// after the pause, and it must not count as a hold.
static void test_hold_to_stop_tap_then_pause(void) {
    HoldToStop h = {0};
    hold_to_stop_press(&h, SessionKeyOk, 1000);
    assert(hold_to_stop_poll(&h, false, 1000 + 3 * HOLD_TO_STOP_MS) == HoldLetGo);
    assert(hold_to_stop_hint_shown(&h, 1000 + 3 * HOLD_TO_STOP_MS));
    printf("  hold to stop: a tap then a long pause stops nothing: ok\n");
}

// After a hold has stopped the recording, keys are ignored until every key
// is up; the same after a cancel mid-hold. A let-go or a tap doesn't block.
static void test_hold_to_stop_waits_for_keys_up(void) {
    HoldToStop h = {0};
    assert(!hold_to_stop_blocks_keys(&h));
    hold_to_stop_press(&h, SessionKeyOk, 0);
    assert(hold_to_stop_blocks_keys(&h));
    assert(hold_to_stop_poll(&h, true, HOLD_TO_STOP_MS) == HoldDone);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, true, false);   // Enter still down, another key moves
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);  // every key up
    assert(!hold_to_stop_blocks_keys(&h));

    hold_to_stop_press(&h, SessionKeyBack, 5000);
    hold_to_stop_cancel(&h);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));
    hold_to_stop_cancel(&h);              // not holding: nothing to wait for
    assert(!hold_to_stop_blocks_keys(&h));

    hold_to_stop_press(&h, SessionKeyOk, 9000);
    assert(hold_to_stop_poll(&h, false, 9100) == HoldLetGo);
    assert(!hold_to_stop_blocks_keys(&h));
    printf("  hold to stop: keys ignored until all are up after a stop: ok\n");
}

// Face down: all keys are ignored, an active hold is dropped without a hint,
// and a key held across turning back over stays ignored until every key is up.
static void test_hold_to_stop_face_down(void) {
    HoldToStop h = {0};

    // Turned face down and back up with no keys touched: blocked face down,
    // works straight away once turned back over.
    hold_to_stop_keys(&h, false, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // Pressed and let go while face down: still ready as soon as it turns up.
    hold_to_stop_keys(&h, true, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, true, false);   // fresh press on the turn-up pass
    assert(!hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);

    // Held while face down and still held as it turns face up: stays blocked
    // until all keys are let go.
    hold_to_stop_keys(&h, true, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, true, false);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // A hold started face up is dropped if turned face down mid-hold: never
    // stops in the dark, shows no hint, and waits for let-go if still held.
    hold_to_stop_press(&h, SessionKeyOk, 1000);
    assert(hold_to_stop_poll(&h, true, 1500) == HoldWaiting);
    hold_to_stop_keys(&h, true, true);
    assert(!h.holding);
    assert(hold_to_stop_progress(&h, 1500) == 0.0f);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS + 500) == HoldIdle);
    assert(!hold_to_stop_hint_shown(&h, 1000 + HOLD_TO_STOP_MS + 500));
    hold_to_stop_keys(&h, true, false);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // A hint showing when turned face down is cleared too.
    hold_to_stop_press(&h, SessionKeyBack, 5000);
    assert(hold_to_stop_poll(&h, false, 5050) == HoldLetGo);
    assert(hold_to_stop_hint_shown(&h, 5100));
    hold_to_stop_keys(&h, false, true);
    assert(!hold_to_stop_hint_shown(&h, 5100));
    assert(hold_to_stop_poll(&h, false, 5050 + HOLD_TO_STOP_HINT_MS) == HoldIdle);
    printf("  hold to stop: face down blocks keys and drops any hold: ok\n");
}

// Which keys need the hold: OK and Back only while recording; in Live
// Stream, Back always (connected or not) and OK never.
static void test_hold_to_stop_needed(void) {
    assert(hold_to_stop_needed(SessionKeyOk, false, true));
    assert(hold_to_stop_needed(SessionKeyBack, false, true));
    assert(!hold_to_stop_needed(SessionKeyUp, false, true));
    assert(!hold_to_stop_needed(SessionKeyRight, false, true));
    assert(!hold_to_stop_needed(SessionKeyOk, false, false));
    assert(!hold_to_stop_needed(SessionKeyBack, false, false));
    assert(hold_to_stop_needed(SessionKeyBack, true, false));
    assert(!hold_to_stop_needed(SessionKeyOk, true, false));
    assert(!hold_to_stop_needed(SessionKeyDown, true, false));
    printf("  hold to stop: which keys need it (recording, Live Stream): ok\n");
}

// ── Orientation ─────────────────────────────────────────────────────────
// Readings come every 20 ms, as motion_cardputer.cpp feeds them, in mg.

#define FEED_MS 20u

// Feeds `n` readings of one pull; returns how many changed the side.
static int feed_steady(Orientation* o, uint32_t* t, int n, float x, float y, float z) {
    int changes = 0;
    for(int i = 0; i < n; i++, *t += FEED_MS) changes += orientation_feed(o, x, y, z, *t);
    return changes;
}

static void test_orientation_hold(void) {
    Orientation o;
    orientation_init(&o);
    assert(o.side == OrientationTilted);
    uint32_t t = 1000;
    // Face down (screen to the ground: the pull along -z) counts only once
    // every reading has agreed for 300 ms.
    int changes = 0;
    uint32_t first = t;
    while(o.side != OrientationFaceDown) {
        changes += orientation_feed(&o, 30.0f, -20.0f, -1000.0f, t);
        t += FEED_MS;
        assert(t - first < 1000);
    }
    assert(changes == 1);
    assert(t - FEED_MS - first == ORIENTATION_HOLD_MS);
    assert(feed_steady(&o, &t, 50, 0.0f, 0.0f, -1000.0f) == 0);
    // Only the direction counts, not the size: a weak pull for a whole
    // second (the bottom of a long bounce) is still face down.
    assert(feed_steady(&o, &t, 50, 100.0f, 0.0f, -400.0f) == 0);

    // Turned over for less than the hold, three times: still face down.
    for(int k = 0; k < 3; k++) {
        assert(feed_steady(&o, &t, 10, 0.0f, 0.0f, 1000.0f) == 0);
        assert(feed_steady(&o, &t, 5, 0.0f, 0.0f, -1000.0f) == 0);
    }
    assert(o.side == OrientationFaceDown);

    // Face up, then held at a slant to read (60° from flat: half the pull
    // along z) is tilted, and 40° from flat is still face up.
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, 1000.0f) == 1);
    assert(o.side == OrientationFaceUp);
    assert(feed_steady(&o, &t, 20, 0.0f, 866.0f, 500.0f) == 1);
    assert(o.side == OrientationTilted);
    assert(feed_steady(&o, &t, 20, 0.0f, 1386.0f, 800.0f) == 0);  // a strong pull, same slant
    assert(feed_steady(&o, &t, 20, 0.0f, 643.0f, 766.0f) == 1);
    assert(o.side == OrientationFaceUp);
    // On its edge, and upside down at a slant: tilted, then face down.
    assert(feed_steady(&o, &t, 20, 1000.0f, 0.0f, 0.0f) == 1);
    assert(o.side == OrientationTilted);
    assert(feed_steady(&o, &t, 20, 0.0f, -643.0f, -766.0f) == 1);
    assert(o.side == OrientationFaceDown);

    // Only the direction counts, in any unit: the same pull in counts.
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, 2048.0f * 4.0f) == 1);
    assert(o.side == OrientationFaceUp);
    // No pull at all (falling) reads as tilted, never as a number error.
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, 0.0f) == 1);
    assert(o.side == OrientationTilted);
    printf("  orientation: 300 ms hold, slants, edge, units, no pull: ok\n");
}

// A made-up walk, carried face down for 60 s: each step pushes the pull
// between 0.4 and 1.6 g, it sways from side to side, and every 5 s a knock
// points one reading sideways. None of it may turn the screen back on.
static void test_orientation_walk_never_flips(void) {
    Orientation o;
    orientation_init(&o);
    uint32_t t = 0;
    feed_steady(&o, &t, 20, 0.0f, 0.0f, -1000.0f);
    assert(o.side == OrientationFaceDown);
    int changes = 0;
    for(int i = 0; i < 3000; i++, t += FEED_MS) {
        double s = (double)t / 1000.0;
        float x = (float)(250.0 * sin(2.0 * 3.14159265 * 0.9 * s));    // sway
        float y = (float)(150.0 * cos(2.0 * 3.14159265 * 1.8 * s));    // forward and back
        float z = (float)(-1000.0 - 600.0 * sin(2.0 * 3.14159265 * 1.8 * s));  // steps
        if(i % 250 == 0) {
            x = 3000.0f;  // a knock
            z = -200.0f;
        }
        changes += orientation_feed(&o, x, y, z, t);
    }
    assert(changes == 0);
    assert(o.side == OrientationFaceDown);
    printf("  orientation: a bumpy face-down walk never changes it: ok\n");
}

static void test_orientation_across_wrap(void) {
    Orientation o;
    orientation_init(&o);
    uint32_t t = UINT32_MAX - 100;
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, -1000.0f) == 1);
    assert(o.side == OrientationFaceDown);
    assert(strcmp(orientation_side_name(OrientationFaceDown), "down") == 0);
    assert(strcmp(orientation_side_name(OrientationFaceUp), "up") == 0);
    assert(strcmp(orientation_side_name(OrientationTilted), "tilted") == 0);
    printf("  orientation: across the millisecond wrap, names: ok\n");
}

// ── Motion sums ─────────────────────────────────────────────────────────

static void put16(uint8_t* p, int16_t v) {
    p[0] = (uint8_t)((uint16_t)v & 0xFF);
    p[1] = (uint8_t)((uint16_t)v >> 8);
}

// One FIFO frame: the gyroscope's x, y, z, then the accelerometer's. NULL
// for "no new reading": the sensor's marker (0x02 or 0x01, 0x7F, 0x00, 0x80).
static void make_frame(uint8_t f[MOTION_FRAME_BYTES], const int16_t* gyr, const int16_t* acc) {
    const uint8_t gyr_marker[6] = {0x02, 0x7F, 0x00, 0x80, 0x00, 0x00};
    const uint8_t acc_marker[6] = {0x01, 0x7F, 0x00, 0x80, 0x00, 0x00};
    for(int k = 0; k < 3; k++) {
        if(gyr) put16(f + 2 * k, gyr[k]);
        if(acc) put16(f + 6 + 2 * k, acc[k]);
    }
    if(!gyr) memcpy(f, gyr_marker, 6);
    if(!acc) memcpy(f + 6, acc_marker, 6);
}

static void test_motion_sums_average_and_take(void) {
    MotionSums s = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    // 4096 counts = 1 g on ±8 g; 16384 counts = 250 °/s on ±500 °/s.
    make_frame(f, (const int16_t[]){16384, -32768, 0}, (const int16_t[]){4096, 0, -4096});
    motion_sums_add_frame(&s, f);
    make_frame(f, (const int16_t[]){16384, 0, 0}, (const int16_t[]){8192, -2048, -4096});
    motion_sums_add_frame(&s, f);
    MotionRow r;
    motion_sums_take(&s, 0, &r);
    assert(r.acc_mg[0] == 1500.0f && r.acc_mg[1] == -250.0f && r.acc_mg[2] == -1000.0f);
    assert(r.gyr_dps[0] == 250.0f && r.gyr_dps[1] == -250.0f && r.gyr_dps[2] == 0.0f);
    // Taken: the next row starts from nothing.
    motion_sums_take(&s, 0, &r);
    for(int k = 0; k < 3; k++) assert(isnan(r.acc_mg[k]) && isnan(r.gyr_dps[k]));
    printf("  motion sums: averages in mg and dps, empty after a take: ok\n");
}

static void test_motion_sums_markers_left_out(void) {
    MotionSums s = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    // A marker read as numbers would be about +8 g / +500 °/s; left out,
    // the averages are only the real readings.
    make_frame(f, NULL, (const int16_t[]){4096, 4096, 4096});
    motion_sums_add_frame(&s, f);
    make_frame(f, (const int16_t[]){-16384, 0, 16384}, NULL);
    motion_sums_add_frame(&s, f);
    make_frame(f, NULL, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    assert(s.acc_n == 2 && s.gyr_n == 1);
    MotionRow r;
    motion_sums_take(&s, 0, &r);
    assert(r.acc_mg[0] == 500.0f && r.gyr_dps[0] == -250.0f && r.gyr_dps[2] == 250.0f);
    // Only markers: no reading of either kind.
    make_frame(f, NULL, NULL);
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, 0, &r);
    assert(isnan(r.acc_mg[2]) && isnan(r.gyr_dps[2]));
    printf("  motion sums: \"no new reading\" markers left out: ok\n");
}

static void test_motion_sums_add(void) {
    MotionSums row = {0}, batch = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    make_frame(f, (const int16_t[]){0, 0, 0}, (const int16_t[]){-4096, 0, 0});
    motion_sums_add_frame(&batch, f);
    motion_sums_add(&row, &batch);
    motion_sums_add(&row, &batch);
    assert(row.acc_n == 2 && row.gyr_n == 2 && row.acc[0] == -8192);
    MotionRow r;
    motion_sums_take(&row, 0, &r);
    assert(r.acc_mg[0] == -1000.0f);
    printf("  motion sums: one drain added to the row: ok\n");
}

static void test_motion_gyr_cas(void) {
    // The stored byte: bits 6:0, bit 6 the sign; bit 7 isn't part of it.
    assert(motion_gyr_cas_zx(0x00) == 0);
    assert(motion_gyr_cas_zx(0x01) == 1);
    assert(motion_gyr_cas_zx(0x3F) == 63);
    assert(motion_gyr_cas_zx(0x40) == -64);
    assert(motion_gyr_cas_zx(0x7F) == -1);
    assert(motion_gyr_cas_zx(0x7D) == -3);
    assert(motion_gyr_cas_zx(0x85) == 5);
    assert(motion_gyr_cas_zx(0xFD) == -3);

    // x loses factor/512 of z; y and z are left alone, and x doesn't leak
    // back into z. 16384 counts = 250 °/s; 8 * 250 / 512 = 3.90625.
    MotionSums s = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    make_frame(f, (const int16_t[]){8192, 8192, 16384}, (const int16_t[]){4096, 0, 0});
    motion_sums_add_frame(&s, f);
    MotionRow r;
    motion_sums_take(&s, 8, &r);
    assert(r.gyr_dps[0] == 125.0f - 3.90625f);
    assert(r.gyr_dps[1] == 125.0f && r.gyr_dps[2] == 250.0f);
    assert(r.acc_mg[0] == 1000.0f);
    // A negative factor adds: -64 * 125 / 512 = -15.625.
    make_frame(f, (const int16_t[]){0, 0, 8192}, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, -64, &r);
    assert(r.gyr_dps[0] == 15.625f && r.gyr_dps[2] == 125.0f);
    // No turning around z: x unchanged.
    make_frame(f, (const int16_t[]){-8192, 0, 0}, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, 63, &r);
    assert(r.gyr_dps[0] == -125.0f);
    // No gyroscope readings: x stays missing.
    make_frame(f, NULL, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, 5, &r);
    assert(isnan(r.gyr_dps[0]) && isnan(r.gyr_dps[2]));
    printf("  motion sums: gyroscope x correction: ok\n");
}

// ── Processor speed ─────────────────────────────────────────────────────

static void test_cpu_speed_rule(void) {
    assert(CPU_MHZ_NORMAL == 80u);
    assert(CPU_MHZ_FAST == 240u);
    assert(cpu_speed_target_mhz(false, false, false, false) == 80u);
    assert(cpu_speed_target_mhz(true,  false, false, false) == 240u);
    assert(cpu_speed_target_mhz(false, true,  false, false) == 240u);
    assert(cpu_speed_target_mhz(false, false, true,  false) == 240u);
    assert(cpu_speed_target_mhz(false, false, false, true)  == 240u);
    assert(cpu_speed_target_mhz(true,  true,  true,  true)  == 240u);
    printf("  processor speed: 240 MHz for start-up, Wi-Fi Files, GSR Audio and battery tests, 80 MHz otherwise: ok\n");
}

static uint8_t tca_raw(uint8_t row, uint8_t col, bool press) {
    uint8_t raw_row = (uint8_t)(col / 2u);
    uint8_t raw_col = (uint8_t)(row + ((col & 1u) ? 4u : 0u));
    uint8_t code = (uint8_t)(raw_row * 10u + raw_col + 1u);
    return (uint8_t)(press ? (0x80u | code) : code);
}

static void test_tca8418_keys(void) {
    Tca8418Keys st;
    tca8418_keys_init(&st);

    // Invalid / empty / GPIO / out-of-matrix codes are ignored cleanly.
    assert(!tca8418_keys_apply_event(&st, 0x00));
    assert(!tca8418_keys_apply_event(&st, 0x80));  // code 0 with press bit
    assert(!tca8418_keys_apply_event(&st, 0xE1));  // GPIO press (code 97)
    assert(!tca8418_keys_apply_event(&st, 0x61));  // GPIO release (code 97)
    assert(!tca8418_keys_apply_event(&st, 0x89));  // raw_col == 8 (out of 7x8)
    assert(!tca8418_keys_apply_event(&st, 0xC7));  // raw_row == 7 (code 71)
    assert(st.held_count == 0 && !st.just_pressed);

    // Enter (row 2, col 13), Del (row 0, col 13), Tab (row 1, col 0), Esc '`' (row 0, col 0).
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    assert(st.just_pressed && st.pressed_enter && st.enter && st.held_count == 1);
    // The chip never repeats a held key: a second press means the release in
    // between was lost, so it counts as a press, and the key is held once.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    assert(st.just_pressed && st.pressed_enter && st.enter && st.held_count == 1);
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, false)));
    assert(!st.just_pressed && !st.enter && st.held_count == 0);

    assert(tca8418_keys_apply_event(&st, tca_raw(0, 13, true)));
    assert(st.just_pressed && st.pressed_del && st.del);
    assert(tca8418_keys_apply_event(&st, tca_raw(0, 13, false)));
    assert(!st.del && st.held_count == 0);

    assert(tca8418_keys_apply_event(&st, tca_raw(1, 0, true)));
    assert(st.just_pressed && st.pressed_tab && st.tab);
    assert(tca8418_keys_apply_event(&st, tca_raw(1, 0, false)));
    assert(!st.tab && st.held_count == 0);

    // Shift (row 2, col 1) + 'a' (row 2, col 2) -> 'A'; releasing 'a' does not re-trigger.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 1, true)));
    assert(st.just_pressed && st.shift && st.pressed_char == '\0');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, true)));
    assert(st.just_pressed && st.pressed_char == 'A' && st.word_len == 1 && st.word[0] == 'A');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, false)));
    assert(!st.just_pressed && st.shift && st.word_len == 0 && st.held_count == 1);
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 1, false)));
    assert(!st.shift && st.held_count == 0);

    // Holding 'a' while pressing Enter reports Enter as the edge, not 'a'.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, true)));
    assert(st.pressed_char == 'a');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    assert(st.just_pressed && st.pressed_enter && st.pressed_char == '\0');
    assert(st.enter && st.word_len == 1 && st.word[0] == 'a');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, false)));
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, false)));
    assert(st.held_count == 0);

    // Arrow keys ';' (2,11), '.' (3,11), ',' (3,10), '/' (3,12) and Space (3,13).
    const struct { uint8_t r, c; char ch; } checks[] = {
        {2, 11, ';'}, {3, 11, '.'}, {3, 10, ','}, {3, 12, '/'}, {0, 0, '`'}, {3, 13, ' '},
    };
    for(size_t i = 0; i < sizeof(checks) / sizeof(checks[0]); i++) {
        assert(tca8418_keys_apply_event(&st, tca_raw(checks[i].r, checks[i].c, true)));
        assert(st.just_pressed && st.pressed_char == checks[i].ch);
        assert(tca8418_keys_apply_event(&st, tca_raw(checks[i].r, checks[i].c, false)));
    }
    printf("  TCA8418 matrix remap, modifiers & edge state: ok\n");
}

// The chip's queue of waiting events: holds TCA8418_FIFO_EVENTS, and loses
// any that come after that.
typedef struct {
    uint8_t ev[TCA8418_FIFO_EVENTS];
    uint8_t n;
    int     lost;
} TcaQueue;

static void tca_push(TcaQueue* q, uint8_t row, uint8_t col, bool press) {
    if(q->n < TCA8418_FIFO_EVENTS) q->ev[q->n++] = tca_raw(row, col, press);
    else q->lost++;
}

// Reads the whole queue as keys_update() does, one event a pass. Returns how
// many presses were seen.
static int tca_drain(Tca8418Keys* st, TcaQueue* q) {
    int presses = 0;
    for(uint8_t i = 0; i < q->n; i++) {
        tca8418_keys_clear_edge(st);
        tca8418_keys_apply_event(st, q->ev[i]);
        tca8418_keys_events_left(st, (uint8_t)(q->n - 1u - i));
        if(st->just_pressed) presses++;
    }
    q->n = 0;
    return presses;
}

static void test_tca8418_lost_events(void) {
    Tca8418Keys st;
    tca8418_keys_init(&st);
    TcaQueue q = {0};

    // Enter starts something slow, and Down is tapped five times meanwhile:
    // eleven events, so the last release is lost. No key may stay held.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    tca_push(&q, 2, 13, false);
    for(int i = 0; i < 5; i++) {
        tca_push(&q, 3, 11, true);
        tca_push(&q, 3, 11, false);
    }
    assert(q.lost == 1);
    assert(tca_drain(&st, &q) == 5);  // every press still counts, the last too
    assert(st.held_count == 0 && st.word_len == 0);

    // So turning face down and back up doesn't leave the keyboard ignored.
    HoldToStop h = {0};
    hold_to_stop_keys(&h, st.held_count > 0, true);
    hold_to_stop_keys(&h, st.held_count > 0, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // The next tap works as usual.
    tca_push(&q, 3, 11, true);
    assert(tca_drain(&st, &q) == 1 && st.held_count == 1);
    tca_push(&q, 3, 11, false);
    assert(tca_drain(&st, &q) == 0 && st.held_count == 0);

    // A queue that never filled up loses nothing: a key still down stays down.
    for(int i = 0; i < 4; i++) {
        tca_push(&q, 3, 11, true);
        tca_push(&q, 3, 11, false);
    }
    tca_push(&q, 2, 13, true);
    assert(q.n == TCA8418_FIFO_EVENTS - 1 && tca_drain(&st, &q) == 5);
    assert(st.enter && st.held_count == 1);
    printf("  TCA8418 full queue: a lost release leaves no key stuck down: ok\n");
}

// Polls a tap of `tap_ms` starting at `start_ms` every `pass_ms`. Returns how
// many presses were seen, and whether it ended let go.
static int tap_g0(uint32_t start_ms, uint32_t tap_ms, uint32_t pass_ms, bool* let_go) {
    ButtonDebounce b;
    button_debounce_init(&b, false, 1000);
    int presses = 0;
    for(uint32_t t = 1000 + pass_ms; t < 2000; t += pass_ms) {
        button_debounce_poll(&b, t >= start_ms && t < start_ms + tap_ms, t);
        if(b.just_pressed) presses++;
    }
    *let_go = !b.pressed;
    return presses;
}

static void test_button_debounce(void) {
    // A tap is seen once, however slow the main loop's passes are, as long as
    // one pass falls inside it.
    static const uint32_t PASS_MS[] = {1, 5, 11, 25, 45, 70};
    for(size_t p = 0; p < sizeof(PASS_MS) / sizeof(PASS_MS[0]); p++) {
        for(uint32_t start = 1300; start < 1300 + PASS_MS[p]; start++) {
            bool let_go = false;
            assert(tap_g0(start, 80, PASS_MS[p], &let_go) == 1 && let_go);
        }
    }

    // Contact bounce at 1 ms passes: one press and one release.
    ButtonDebounce b;
    button_debounce_init(&b, false, 1000);
    int presses = 0;
    for(uint32_t t = 1001; t < 1200; t++) {
        bool down = t >= 1050 && t < 1150;
        if((t >= 1050 && t < 1058) || (t >= 1150 && t < 1158)) down = (t & 1u) != 0;
        button_debounce_poll(&b, down, t);
        if(b.just_pressed) presses++;
        if(t < 1058) assert(!b.pressed);
        if(t > 1080 && t < 1150) assert(b.pressed);
    }
    assert(presses == 1 && !b.pressed);

    // Held down at start-up isn't a press.
    button_debounce_init(&b, true, 1000);
    for(uint32_t t = 1001; t < 1100; t++) {
        button_debounce_poll(&b, true, t);
        assert(b.pressed && !b.just_pressed);
    }

    // A tap let go during a long pause in the main loop never counts as a
    // 2 s hold (hold_to_stop.h).
    HoldToStop h = {0};
    button_debounce_init(&b, false, 1000);
    for(uint32_t t = 1001; t < 1040; t++) {
        button_debounce_poll(&b, t >= 1010, t);
        if(b.just_pressed) hold_to_stop_press(&h, SessionKeyOk, t);
    }
    assert(h.holding);
    button_debounce_poll(&b, false, 1040 + HOLD_TO_STOP_MS + 100);
    assert(hold_to_stop_poll(&h, b.pressed, 1040 + HOLD_TO_STOP_MS + 100) == HoldLetGo);
    printf("  G0 button: quick taps, slow passes, bounce and long pauses: ok\n");
}

// How often a wave goes from below zero to zero or above: its cycles.
static int rises(const int16_t* s, size_t n) {
    int count = 0;
    for(size_t i = 1; i < n; i++) {
        if(s[i - 1] < 0 && s[i] >= 0) count++;
    }
    return count;
}

// Renders a beep into `out` in blocks, as cues_cardputer.cpp does, checks its
// length and returns its loudest sample.
static int32_t tone_peak(int16_t* out, float hz, uint32_t dur_ms, uint8_t vol) {
    SpeakerTone tone;
    speaker_tone_init(&tone, hz, dur_ms, vol);
    size_t total = 0, n = 0;
    while((n = speaker_tone_render(&tone, out + total, 256)) > 0) total += n;
    assert(total == (size_t)(dur_ms * SPEAKER_SAMPLE_RATE / 1000u));
    int32_t peak = 0;
    for(size_t i = 0; i < total; i++) {
        if(abs(out[i]) > peak) peak = abs(out[i]);
    }
    return peak;
}

static void test_speaker_dsp(void) {
    // Volume scaling: 0 -> silence, 128 -> ~half scale, 255 -> exact copy (in-place).
    int16_t s[4] = {0, 10000, -10000, 32767};
    int16_t out[4] = {};
    speaker_dsp_scale_mono(out, s, 4, 0);
    for(int i = 0; i < 4; i++) assert(out[i] == 0);
    speaker_dsp_scale_mono(out, s, 4, SPEAKER_MASTER_VOL);
    assert(out[0] == 0 && out[1] == 5019 && out[2] == -5019 && out[3] == 16447);
    speaker_dsp_scale_mono(s, s, 4, 255);
    assert(s[1] == 10000 && s[2] == -10000 && s[3] == 32767);

    // A beep: exact length, right pitch and loudness, and it swells in and
    // dies away over 2 ms (96 samples) instead of clicking.
    static int16_t tbuf[3000];
    assert(tone_peak(tbuf, 1000.0f, 50, SPEAKER_MASTER_VOL) == 16448);
    size_t total = 50u * SPEAKER_SAMPLE_RATE / 1000u;
    assert(rises(tbuf, total) == 50);  // 1000 Hz for 50 ms
    for(size_t i = 0; i < 96; i++) {
        double u = (double)i / 96.0;
        double limit = 16449.0 * 0.5 * (1.0 - cos(M_PI * u)) + 1.0;
        assert(abs(tbuf[i]) <= limit && abs(tbuf[total - 1 - i]) <= limit);
    }
    assert(tone_peak(tbuf, 2400.0f, 50, SPEAKER_MASTER_VOL) > 16400);
    assert(rises(tbuf, total) == 120);
    // Menu clicks are about 24 dB (16 times) quieter than alerts.
    assert(tone_peak(tbuf, 1000.0f, 50, SPEAKER_MENU_VOL) == 1028);
    // The GPS fanfare's top note uses the full range and keeps its pitch.
    int32_t full = tone_peak(tbuf, 2637.02f, 50, SPEAKER_FULL_VOL);
    assert(full > 32700 && full <= 32767);
    assert(rises(tbuf, total) == 132);
    printf("  speaker: loudness, click-free beeps: ok\n");
}

static int32_t loudest(const int16_t* s, uint32_t from_ms, uint32_t to_ms) {
    int32_t peak = 0;
    for(size_t i = from_ms * 48u; i < to_ms * 48u; i++) {
        if(abs(s[i]) > peak) peak = abs(s[i]);
    }
    return peak;
}

// How much of one pitch there is in s[from..from + n), as a sine's height.
static double tone_height(const int16_t* s, size_t from, size_t n, double hz) {
    double re = 0.0, im = 0.0;
    for(size_t i = 0; i < n; i++) {
        double w = 2.0 * M_PI * hz * (double)i / (double)SPEAKER_SAMPLE_RATE;
        double window = 1.0 - cos(2.0 * M_PI * (double)i / (double)n);
        re += s[from + i] * cos(w) * window;
        im += s[from + i] * sin(w) * window;
    }
    return 2.0 * sqrt(re * re + im * im) / (double)n;
}

static void test_splash_chime(void) {
    enum { BLOCK = 512, BLOCKS = 2000 * 48 / 512 };
    static int16_t one[BLOCK * BLOCKS];
    static int16_t chime[BLOCK * BLOCKS];

    // The same chime in one go and as the sound task plays it, 512 samples at
    // a time: where the blocks fall must not change it.
    SplashChime c;
    splash_chime_init(&c);
    splash_chime_render(&c, one, BLOCK * BLOCKS);
    splash_chime_init(&c);
    for(size_t b = 0; b < BLOCKS; b++) {
        assert(splash_chime_active(&c) == (b * BLOCK < SPLASH_CHIME_END_MS * 48u));
        splash_chime_render(&c, &chime[b * BLOCK], BLOCK);
    }
    assert(memcmp(one, chime, sizeof(one)) == 0);

    // Short, and clean: loud enough to hear but under half of full, dying away
    // to silence, with no click (a step bigger than its highest note makes).
    int32_t peak = loudest(chime, 0, 2000 - 16);
    assert(loudest(chime, 0, SPLASH_CHIME_START_MS) == 0);
    assert(peak > 10000 && peak < 16384);
    assert(loudest(chime, 1000, 1300) < peak / 10);
    assert(loudest(chime, SPLASH_CHIME_END_MS - 5, SPLASH_CHIME_END_MS) < 10);
    assert(loudest(chime, SPLASH_CHIME_END_MS, 2000 - 16) == 0);
    for(size_t i = 1; i < BLOCK * BLOCKS; i++) {
        assert(abs(chime[i] - chime[i - 1]) < (int32_t)(peak * 2.0 * M_PI * 1568.0 / 48000.0));
    }

    // The four notes are there, with next to nothing at the pitches that a
    // distorted one would add (two and three times the first and last notes).
    size_t at = 620u * 48u, n = 100u * 48u;
    const double notes[] = {783.99, 987.77, 1174.66, 1567.98};
    const double extra[] = {2351.97, 3135.96, 4703.94};
    double top = tone_height(chime, at, n, notes[3]);
    assert(top > 2000.0);
    for(int i = 0; i < 3; i++) assert(tone_height(chime, at, n, notes[i]) > 200.0);
    for(int i = 0; i < 3; i++) assert(tone_height(chime, at, n, extra[i]) < top / 500.0);

    // Skipping the animation at any point: silent within two blocks (21 ms),
    // and nothing more is played.
    for(uint32_t ms = 100; ms < SPLASH_CHIME_END_MS - 50; ms += 50) {
        splash_chime_init(&c);
        splash_chime_render(&c, one, ms * 48u);
        splash_chime_fade_out(&c);
        splash_chime_render(&c, one, 2 * BLOCK);
        for(size_t i = 0; i < 2 * BLOCK; i++) {
            int32_t full = abs(chime[ms * 48u + i]);
            assert(abs(one[i]) <= full * (720 - (int32_t)(i < 720 ? i : 720)) / 720 + 2);
        }
        assert(!splash_chime_active(&c));
        splash_chime_render(&c, one, 48000);
        assert(loudest(one, 0, 1000) == 0);
    }
    printf("  start-up chime: peak %d of 32767, clean, skips quietly: ok\n", (int)peak);
}

int main(void) {
    setenv("TZ", CLOCK_UK_TZ, 1);
    tzset();
    printf("Clock rule:\n");
    test_first_set_needs_two_agreeing_looks();
    test_no_gps_time_never_sets();
    test_rmc_time_before_fix();
    test_set_before_fix();
    test_boot_utc_ms_and_resync();
    test_stopped_gps_time_is_ignored();
    test_old_sentence_after_a_pause();
    test_midnight_date_mix_up();
    test_real_drift_is_reset();
    test_backlog_starts_again();
    printf("Wake watch:\n");
    test_guard_time();
    test_clean_byte();
    test_report_before_byte();
    test_report_after_byte();
    test_all_garbled();
    test_report_left_from_before_start();
    test_guard_across_wrap();
    test_bytes_are_text();
    printf("Tick schedule:\n");
    test_ticks_on_time();
    test_ticks_after_stall();
    test_ticks_after_recording_start();
    test_ticks_after_long_stall();
    test_ticks_across_wrap();
    test_gps_slices();
    test_motion_slices();
    printf("Local time:\n");
    test_local_time_and_offset();
    test_offset_kept_across_clock_change();
    test_clock_not_set();
    printf("Wi-Fi Files & ZIP stream:\n");
    test_wifi_filename_validation();
    test_wifi_option_validation();
    test_wifi_name_order();
    test_device_name();
    test_wifi_qr_size_json();
    test_wifi_apple_sign_in();
    test_zip_stream_empty_and_multi();
    printf("Keys:\n");
    test_key_map();
    test_tca8418_keys();
    test_tca8418_lost_events();
    test_button_debounce();
    printf("Splash animation:\n");
    test_splash_anim();
    printf("Write queue:\n");
    test_write_queue_order();
    test_write_queue_full_and_clear();
    printf("GSR audio:\n");
    test_gsr_audio_settle_and_scale_invariance();
    test_gsr_audio_arousal_relax_and_gait_filter();
    test_gsr_audio_modes_click_free_render();
    test_gsr_audio_rain_drops_and_bowl_note();
    test_gsr_audio_relax_goes_on_and_stays();
    test_gsr_audio_settling_minute();
    test_gsr_audio_fast_steps_are_heard();
    test_gsr_audio_echo_only_on_struck_notes();
    test_gsr_audio_chord_opens_from_rest();
    test_gsr_audio_chimes_hold_steady();
    printf("Hold to stop:\n");
    test_hold_to_stop_needed();
    test_hold_to_stop_full_hold();
    test_hold_to_stop_let_go_early();
    test_hold_to_stop_cancel_and_wrap();
    test_hold_to_stop_tap_then_pause();
    test_hold_to_stop_waits_for_keys_up();
    test_hold_to_stop_face_down();
    printf("Armed start:\n");
    test_armed_start_ready_when_accurate();
    test_armed_start_ready_after_settling();
    test_armed_start_records_at_lock();
    test_armed_start_enter_again_cancels();
    test_armed_start_gps_already_ready();
    test_armed_start_fanfare_alone();
    test_armed_start_after_earlier_fanfare();
    test_armed_start_quiet_while_recording();
    printf("Orientation:\n");
    test_orientation_hold();
    test_orientation_walk_never_flips();
    test_orientation_across_wrap();
    printf("Motion sums:\n");
    test_motion_sums_average_and_take();
    test_motion_sums_markers_left_out();
    test_motion_sums_add();
    test_motion_gyr_cas();
    printf("Processor speed:\n");
    test_cpu_speed_rule();
    printf("Speaker DSP:\n");
    test_speaker_dsp();
    test_splash_chime();
    printf("All Cardputer rule tests passed.\n");
    return 0;
}
