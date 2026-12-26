// Host tests for the battery rules (cardputer/src/battery_rules.c): how each
// battery test's results become an answer. Each test here feeds in a short
// made-up story, one battery test every 10 s, and checks the answer. The
// stories follow what was seen on two Cardputers
// (docs/findings/cardputer_charge_detection_2026_12_11.md).

#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "cardputer/src/battery_rules.h"

typedef struct {
    BatteryRules  r;
    BatteryUpdate u;
    uint32_t      ms;
    bool          screen;
    int           wakes;
    int           saves;
    int           last_save;
} Sim;

static void start(Sim* s, int last_battery_mv) {
    memset(s, 0, sizeof(*s));
    battery_rules_init(&s->r, last_battery_mv);
    s->ms = 600;
    s->last_save = -1;
}

static void feed(Sim* s, float mv, float dip, float spread, bool disturbed) {
    BatteryTest t = {s->ms, mv, dip, spread, disturbed, s->screen, 80};
    s->u = battery_rules_update(&s->r, &t);
    if(s->u.wake) s->wakes++;
    if(s->u.save) {
        s->saves++;
        s->last_save = s->u.save_mv;
    }
    s->ms += 10000;
}

// n clean tests at the same level and dip. Returns the answer after them.
static BatteryVerdict run(Sim* s, int n, float mv, float dip) {
    for(int i = 0; i < n; i++) feed(s, mv, dip, 1.0f, false);
    return s->r.verdict;
}

// A test that a change (switch, cable) fell in the middle of: its two
// halves disagree, so it doesn't count.
static void mid_change(Sim* s, float mv) {
    feed(s, mv, 2.0f, 40.0f, false);
}

// Charging on USB power, rising `per_test` mV a test from `from` to `to`.
static void charge_up(Sim* s, float from, float to, float per_test) {
    for(float mv = from; mv <= to; mv += per_test) feed(s, mv, 2.0f, 1.0f, false);
}

// ── The dip ─────────────────────────────────────────────────────────────

static void test_on_battery(void) {
    Sim s;
    start(&s, -1);
    assert(battery_rules_wants_fast(&s.r));
    assert(run(&s, 1, 3900, 14) == BatteryChecking);  // needs two dips
    assert(run(&s, 1, 3900, 14) == BatteryOnBattery);
    assert(!battery_rules_wants_fast(&s.r));
    assert(s.wakes == 1);
    assert(s.saves == 1 && s.last_save == 3900);  // saved when the answer came
    // Then saved every BATTERY_SAVE_EVERY tests while it stays the same.
    run(&s, BATTERY_SAVE_EVERY - 1, 3900, 14);
    assert(s.saves == 1);
    run(&s, 1, 3890, 14);
    assert(s.saves == 2 && s.last_save == 3890);
    // A verdict change resets the save counter so it doesn't double-save on
    // the very next test.
    run(&s, BATTERY_SAVE_EVERY - 2, 3890, 14);       // save_count = 28
    assert(s.saves == 2);
    assert(run(&s, 1, 3890, 2) == BatteryOnBattery); // dips [14,14,2] -> 14, save_count = 29
    assert(s.saves == 2);
    assert(run(&s, 1, 3890, 2) == BatteryCharging);  // dips [14,2,2] -> 2, verdict changed -> saves & resets
    assert(s.saves == 3);
    run(&s, BATTERY_SAVE_EVERY - 1, 3890, 2);        // full cadence before next save
    assert(s.saves == 3);
    run(&s, 1, 3895, 2);
    assert(s.saves == 4 && s.last_save == 3895);
    printf("  on battery, saved at once then every %u tests: ok\n", BATTERY_SAVE_EVERY);
}

static void test_in_between_dip_with_no_answer_is_battery(void) {
    // BioMapping-2C6C's battery dip is only 9-10 mV with the screen on.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 4120, 9.5f) == BatteryOnBattery);
    printf("  in between with no answer yet: on battery at once: ok\n");
}

static void test_tests_that_dont_count(void) {
    Sim s;
    start(&s, -1);
    for(int i = 0; i < 5; i++) feed(&s, 3900, 14, 1.0f, true);   // a key or the screen
    for(int i = 0; i < 5; i++) feed(&s, 3900, 14, 20.0f, false);  // halves disagree
    assert(s.r.verdict == BatteryChecking && !s.u.used);
    assert(run(&s, 2, 3900, 14) == BatteryOnBattery && s.u.used);
    printf("  disturbed tests, and halves that disagree, don't count: ok\n");
}

// ── Charging and the end of a charge ────────────────────────────────────

static void test_charging(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    assert(s.r.switch_on_known && s.wakes == 1 && s.last_save == 3950);
    printf("  USB power below %.2f V: charging: ok\n", BATTERY_FULL_MV / 1000.0);
}

static void test_full_when_the_charger_stops(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3951, 4200, 1);  // 6 mV a minute, up to 4.2 V
    assert(s.r.verdict == BatteryCharging && s.r.top >= 4199);
    // The charger stops: the reading falls about 10 mV. 5 mV isn't enough.
    assert(run(&s, 3, 4195, 2) == BatteryCharging);
    assert(run(&s, 3, 4190, 2) == BatteryFull);
    assert(s.wakes == 1);  // no wake between charging and full
    printf("  full once the reading falls %.0f mV below its top, no wake: ok\n", BATTERY_STOP_FALL_MV);
}

static void test_full_when_flat_for_30_minutes(void) {
    // Switched on already full: the reading doesn't climb.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3975, 4185, 25);
    assert(run(&s, 170, 4190, 2) == BatteryCharging);
    assert(run(&s, 20, 4190, 2) == BatteryFull);
    printf("  full when it hasn't climbed %.0f mV in %u minutes: ok\n", BATTERY_CLIMB_MV, BATTERY_FLAT_MS / 60000u);
}

// ── The direction ───────────────────────────────────────────────────────

static void test_rising_in_between_dip_is_usb(void) {
    // A dip in between, at first taken as the battery, then a steady rise of
    // 2 mV a minute: a charger that can't quite keep up.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 9.5f) == BatteryOnBattery);
    for(int i = 1; i <= 20; i++) feed(&s, 3950 + i / 3.0f, 9.5f, 1.0f, false);
    assert(s.r.slope >= BATTERY_RISE_MV_PER_MIN);
    assert(s.r.verdict == BatteryCharging);
    printf("  in between and rising: USB power: ok\n");
}

static void test_flat_in_between_dip_keeps_its_answer(void) {
    // Near 4.16 V on a wall charger, still charging: the dip creeps up to
    // 7.3-9.5 mV and the rise is under 1 mV a minute.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3960, 4150, 10);
    assert(run(&s, 30, 4150, 9.0f) == BatteryCharging);
    // A clear fall in between means the battery.
    for(int i = 1; i <= 30; i++) feed(&s, 4150 - i / 3.0f, 9.0f, 1.0f, false);
    assert(s.r.verdict == BatteryOnBattery);
    printf("  in between and flat keeps its answer; falling means battery: ok\n");
}

static void test_screen_change_empties_the_direction(void) {
    Sim s;
    start(&s, -1);
    run(&s, 2, 3950, 9.5f);
    for(int i = 1; i <= 20; i++) feed(&s, 3950 + i / 3.0f, 9.5f, 1.0f, false);
    assert(!isnan(s.r.slope));
    s.screen = true;
    run(&s, 1, 3957, 9.5f);
    assert(isnan(s.r.slope));
    printf("  the screen turning on empties the direction: ok\n");
}

// ── The switch ──────────────────────────────────────────────────────────

static void test_switch_off_or_full_at_start_up(void) {
    // Plugged in with the switch off: the charger's own output, 4.16 V.
    Sim s;
    start(&s, 3850);  // last seen low: can't be full
    assert(run(&s, 2, 4160, 1.5f) == BatterySwitchOff && s.r.off == BatteryOffOldReading);
    assert(s.saves == 0);  // the switch isn't known to be on
    start(&s, 4100);  // last seen nearly full
    assert(run(&s, 2, 4160, 1.5f) == BatteryFullOrOff);
    start(&s, -1);  // nothing saved, or forgotten after a flash
    assert(run(&s, 2, 4160, 1.5f) == BatteryFullOrOff);
    // Last seen at 3.97 V at the end of a walk (read while it worked), then
    // switched on plugged in: charging reads about 0.09 V higher, 4.09 V.
    // The switch is on, so not "Turn on".
    start(&s, 3970);
    assert(run(&s, 2, 4090, 2.0f) == BatteryFullOrOff && s.r.off == BatteryOffNone);
    printf("  high on USB at start-up: switch off if last seen low, else full or off: ok\n");
    printf("  last seen at 3.97 V, then charging at 4.09 V: not \"Turn on\": ok\n");
}

static void test_jumps(void) {
    // Plugged in and switched off within seconds, while the answer was still
    // the battery: the jump up says switch off.
    Sim s;
    start(&s, -1);
    assert(run(&s, 3, 3900, 14) == BatteryOnBattery);
    mid_change(&s, 4050);
    assert(run(&s, 2, 4160, 1.5f) == BatterySwitchOff && s.r.off == BatteryOffSeen);
    // Switched on again: the drop says the switch is on.
    mid_change(&s, 4050);
    assert(run(&s, 2, 3990, 2) == BatteryCharging && s.r.switch_on_known);
    printf("  a jump of %.0f mV up is switch off, down is switch on: ok\n", BATTERY_JUMP_MV);
}

static void test_switch_on_near_full(void) {
    // "Turn on" at start-up (the battery last seen low, 3.85 V, as
    // BioMapping-2C6C once remembered from before a charge), then switched on
    // near full: the reading drops only 70 mV, under the 100 mV jump.
    Sim s;
    start(&s, 3850);
    assert(run(&s, 6, 4160, 1.5f) == BatterySwitchOff);
    mid_change(&s, 4120);
    assert(run(&s, 2, 4090, 2) == BatteryCharging);
    assert(s.r.off == BatteryOffNone && s.r.switch_on_known);
    // And after a jump to the jumpy 4.28 V, back on at 4.19 V (-90 mV).
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3970, 4180, 15);
    mid_change(&s, 4230);
    assert(run(&s, 3, 4280, 1.5f) == BatterySwitchOff);
    mid_change(&s, 4230);
    assert(run(&s, 3, 4190, 2) == BatteryCharging);
    printf("  switched on near full (a move under %.0f mV): charging: ok\n", BATTERY_JUMP_MV);
}

static void test_switch_off_near_the_end_of_a_charge(void) {
    // Switched off near the end of a charge: the reading moves only 40 mV.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3952, 4120, 2);
    mid_change(&s, 4140);
    assert(run(&s, 2, 4160, 1.5f) == BatterySwitchOff && s.r.off == BatteryOffSeen);
    assert(s.wakes == 2);
    printf("  switched off at 4.12 V while charging (+40 mV): switch off: ok\n");
}

static void test_off_and_on_within_one_test(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3952, 4120, 2);
    mid_change(&s, 4160);
    assert(run(&s, 3, 4121, 2) == BatteryCharging);
    assert(s.wakes == 1);
    // Same thing with a >BATTERY_JUMP_MV (+110 mV) transient inside one
    // uncounted mid-change test (e.g. a 4.28 V port): must not latch
    // BatteryOffSeen once the voltage settles back to 4121 mV.
    mid_change(&s, 4235);
    assert(run(&s, 3, 4121, 2) == BatteryCharging);
    assert(s.r.off == BatteryOffNone && s.r.switch_on_known && s.wakes == 1);
    // And in reverse: a >BATTERY_JUMP_MV (-110 mV) transient while switch is
    // off must not latch switch_on_known once the voltage settles back.
    start(&s, 3850);
    assert(run(&s, 2, 4280, 1.5f) == BatterySwitchOff);
    mid_change(&s, 4160);
    assert(run(&s, 3, 4280, 1.5f) == BatterySwitchOff);
    assert(!s.r.switch_on_known && s.r.off == BatteryOffOldReading);
    printf("  switched off and on within one test (including >100 mV): no false latch: ok\n");
}

static void test_unplugged_while_charging(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3952, 4120, 2);
    feed(&s, 4060, 8, 40.0f, false);
    assert(run(&s, 2, 4000, 15) == BatteryOnBattery);
    assert(s.r.off == BatteryOffNone && s.r.switch_on_known);
    printf("  unplugged while charging: on battery, no switch flip: ok\n");
}

static void test_jumpy_switch_off_stays_off(void) {
    // Some USB ports give a jumpy 4.28 V with the switch off: readings within
    // about 10 mV of each other must not look like the switch.
    Sim s;
    start(&s, -1);
    assert(run(&s, 3, 3900, 14) == BatteryOnBattery);
    for(int i = 0; i < 120; i++) feed(&s, 4285.0f + (float)((i * 7) % 21 - 10), 1.5f, 1.0f, false);
    assert(s.r.verdict == BatterySwitchOff && s.wakes == 2);
    printf("  jumpy 4.28 V with the switch off: stays switch off: ok\n");
}

static void test_unknown_switch_stays_unknown(void) {
    // Full or switch off, then a 30 mV move: it could be either way round.
    Sim s;
    start(&s, -1);
    assert(run(&s, 3, 4160, 1.5f) == BatteryFullOrOff);
    mid_change(&s, 4175);
    assert(run(&s, 3, 4190, 2) == BatteryFullOrOff);
    printf("  a move with the switch unknown leaves it unknown: ok\n");
}

// ── A steady rise ───────────────────────────────────────────────────────

// Plugged in at `mv`, rising `per_min` mV a minute, for `minutes`. Returns
// the level reached.
static float rise(Sim* s, float mv, float per_min, int minutes) {
    for(int i = 0; i < minutes * 6; i++) {
        feed(s, mv, 2.0f, 1.0f, false);
        mv += per_min / 6.0f;
    }
    return mv;
}

static void test_steady_rise_means_charging(void) {
    // Switched on already plugged in, nearly full: FULL? at first. Charging
    // at 1 mV a minute, the average of each 5 minutes rises 5 mV.
    Sim s;
    start(&s, -1);
    float mv = rise(&s, 4100, 1.0f, 15);
    assert(s.r.verdict == BatteryFullOrOff && !s.r.switch_on_known);
    assert(s.wakes == 1 && s.saves == 0);
    mv = rise(&s, mv, 1.0f, 1);  // the third block ends at 15.2 min
    assert(s.r.verdict == BatteryCharging && s.r.switch_on_known);
    assert(s.wakes == 1);  // no wake: the screen looked full either way
    assert(s.saves == 1 && s.last_save > 4110);
    // Then it follows the charge to its end as usual.
    rise(&s, mv, 1.0f, 80);
    assert(s.r.verdict == BatteryCharging);
    assert(run(&s, 3, 4180, 2) == BatteryFull);
    assert(s.wakes == 1);
    printf("  full or switch off, rising %.0f mV a block twice in a row: charging, no wake: ok\n",
           BATTERY_RISE_BLOCK_MV);
}

static void test_slow_creep_isnt_charging(void) {
    // Switched on with the battery too full for the charger to start: the
    // reading creeps up a little as the battery settles.
    Sim s;
    start(&s, -1);
    rise(&s, 4108, 0.3f, 60);
    assert(s.r.verdict == BatteryFullOrOff && s.wakes == 1);
    printf("  creeping up 0.3 mV a minute: still full or switch off: ok\n");
}

// The next of a fixed run of made-up readings: 4285 mV, give or take 10.
static float jumpy(uint32_t* seed) {
    *seed = *seed * 1103515245u + 12345u;
    return 4275.0f + (float)((*seed >> 16) % 2001u) / 100.0f;
}

static void test_jumpy_switch_off_never_rises(void) {
    // Ten nights with the switch off on a port that gives the jumpy 4.28 V,
    // about half the tests not counted. By chance the average of a block
    // sometimes rises 2 mV twice in a row; the readings aren't smooth, so
    // that doesn't count.
    uint32_t seed = 1;
    for(int night = 0; night < 10; night++) {
        Sim s;
        start(&s, -1);
        for(int i = 0; i < 12 * 360; i++) {
            float spread = (seed >> 20) % 2u ? 1.0f : 25.0f;
            feed(&s, jumpy(&seed), 1.5f, spread, false);
            assert(s.r.verdict != BatteryCharging);
        }
        assert(s.r.verdict == BatteryFullOrOff && s.wakes == 1);
    }
    printf("  jumpy switch-off reading, ten 12-hour nights: never charging: ok\n");
}

static void test_screen_change_restarts_the_rise(void) {
    // The screen's own current shifts the reading, so blocks either side of
    // a change can't be compared: turned on every 4 minutes, it never
    // finishes a block.
    Sim s;
    start(&s, -1);
    float mv = 4100;
    for(int i = 0; i < 10; i++) {
        s.screen = !s.screen;
        mv = rise(&s, mv, 1.0f, 4);
    }
    assert(s.r.verdict == BatteryFullOrOff && !s.screen);
    // Then the screen stays on: three whole blocks from the change.
    s.screen = true;
    mv = rise(&s, mv, 1.0f, 15);
    assert(s.r.verdict == BatteryFullOrOff);
    rise(&s, mv, 1.0f, 1);
    assert(s.r.verdict == BatteryCharging);
    // Stale low NVS reading (BatteryOffOldReading) is only a guess: a genuine
    // smooth 15-minute rise must still self-correct to Charging.
    start(&s, 3850);
    assert(run(&s, 2, 4100, 2) == BatterySwitchOff && s.r.off == BatteryOffOldReading);
    mv = rise(&s, 4100, 1.0f, 16);
    assert(s.r.verdict == BatteryCharging && s.r.off == BatteryOffNone && s.r.switch_on_known);
    printf("  a screen change starts the watch again (and old-reading self-corrects): ok\n");
}

// ── The rest ────────────────────────────────────────────────────────────

// ── A break between tests (the main firmware) ───────────────────────────
// The main firmware tests only on its menu, so a walk, a Live Stream or
// Wi-Fi Files leaves a gap. s->ms jumps over it, as the clock would.

static void test_break_while_charging_keeps_charging(void) {
    // Charging above 4.08 V, then 40 minutes of Live Stream while still
    // plugged in: the reading is 35 mV higher afterwards. Compared with the
    // test before, that would look like the switch going off.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3960, 4100, 5);
    assert(s.r.verdict == BatteryCharging && s.r.switch_on_known);
    s.ms += 40u * 60u * 1000u;
    battery_rules_restart(&s.r, s.ms, BATTERY_RISE_HOLD_MS);
    assert(s.r.verdict == BatteryChecking && s.r.switch_on_known);
    assert(run(&s, 1, 4135, 2) == BatteryChecking);
    assert(run(&s, 1, 4135, 2) == BatteryCharging);
    assert(run(&s, 30, 4136, 2) == BatteryCharging);
    assert(s.r.off == BatteryOffNone && s.r.switch_on_known);
    printf("  a break while charging: still charging, not \"turn on\": ok\n");
}

static void test_break_near_the_top_starts_the_climb_again(void) {
    // Charging near the top, then 30 minutes away. The climb timer would
    // have run out unseen and said full at once; after the break the charge
    // is followed afresh.
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3950, 2) == BatteryCharging);
    charge_up(&s, 3975, 4185, 25);
    assert(run(&s, 3, 4186, 2) == BatteryCharging);
    s.ms += 30u * 60u * 1000u;
    battery_rules_restart(&s.r, s.ms, BATTERY_RISE_HOLD_MS);
    assert(run(&s, 2, 4188, 2) == BatteryCharging);
    assert(isnan(s.r.top) == false && s.r.top < 4189);
    // Still charging, climbing slowly: stays charging.
    charge_up(&s, 4189, 4200, 0.2f);
    assert(s.r.verdict == BatteryCharging);
    // The charger stops: full.
    assert(run(&s, 3, 4190, 2) == BatteryFull);
    printf("  a break near the top: charging, then full when the charger stops: ok\n");
}

static void test_break_holds_rising(void) {
    // A Cardputer whose battery dip lands in between the bands, back on the
    // menu after a walk. The battery recovers: the reading rises 2 mV a
    // minute for a while. That must not read as USB power.
    Sim s;
    start(&s, -1);
    assert(run(&s, 30, 3900, 9.5f) == BatteryOnBattery);
    s.ms += 60u * 60u * 1000u;
    battery_rules_restart(&s.r, s.ms, BATTERY_RISE_HOLD_MS);
    for(int i = 0; i < 60; i++) feed(&s, 3800 + i / 3.0f, 9.5f, 1.0f, false);  // 10 minutes
    assert(s.r.slope >= BATTERY_RISE_MV_PER_MIN);
    assert(s.r.verdict == BatteryOnBattery);
    // Once the hold is over, a rise counts again: a charger that can't
    // quite keep up.
    for(int i = 60; i < 120; i++) feed(&s, 3800 + i / 3.0f, 9.5f, 1.0f, false);
    assert(s.r.verdict == BatteryCharging);
    printf("  after a break, rising doesn't count for %u minutes: ok\n", BATTERY_RISE_HOLD_MS / 60000u);
}

static void test_disturbed_tests_dont_mutate_state(void) {
    // Switch off on USB: a disturbed test reading below BATTERY_FULL_MV must
    // not flip the verdict to charging, mark the switch on, or save to NVS.
    Sim s;
    start(&s, 3800);
    assert(run(&s, 2, 4090, 2) == BatterySwitchOff);
    feed(&s, 4070, 2, 1.0f, true);  // disturbed, under 4080 mV (step < 30 mV)
    assert(!s.u.used && !s.u.moved && !s.u.save);
    assert(s.r.verdict == BatterySwitchOff && !s.r.switch_on_known);
    // Even with a big step or jump, a disturbed test (screen switch or too few
    // readings) must not trigger a move, reset to checking, or flip the switch.
    feed(&s, 3950, 2, 1.0f, true);  // -140 mV jump, but disturbed
    assert(!s.u.used && !s.u.moved && !s.u.save);
    assert(s.r.verdict == BatterySwitchOff && s.r.off == BatteryOffOldReading && !s.r.switch_on_known);

    // On battery: a disturbed test with NAN (0 readings), a big jump, or a low
    // dip must not flip the switch, reset the verdict, raise low-battery, or
    // save to NVS.
    start(&s, -1);
    assert(run(&s, 2, 3900, 14) == BatteryOnBattery);
    assert(!s.r.low);
    feed(&s, NAN, NAN, NAN, true);
    assert(!s.u.used && !s.u.moved && !s.u.save && !s.r.low);
    feed(&s, 4160, 2, 1.0f, true);  // +260 mV jump, but disturbed
    assert(!s.u.used && !s.u.moved && !s.u.save);
    assert(s.r.verdict == BatteryOnBattery && s.r.off == BatteryOffNone && s.r.switch_on_known);
    feed(&s, 3400, 14, 20.0f, false);  // bad spread -> not used
    assert(!s.u.used && !s.u.save && !s.r.low);
    // On battery with rise_held expiring on a disturbed test: power must not
    // flip to USB out of sync with verdict.
    start(&s, -1);
    assert(run(&s, 2, 3900, 9.5f) == BatteryOnBattery);
    battery_rules_restart(&s.r, s.ms, BATTERY_RISE_HOLD_MS);
    for(int i = 0; i < 20; i++) feed(&s, 3800 + i / 3.0f, 9.5f, 1.0f, false);
    assert(s.r.slope >= BATTERY_RISE_MV_PER_MIN && s.r.verdict == BatteryOnBattery);
    s.ms += BATTERY_RISE_HOLD_MS;
    feed(&s, 3807, 9.5f, 1.0f, true);  // disturbed after hold expired
    assert(s.r.power == BatteryPowerBattery && s.r.verdict == BatteryOnBattery);
    printf("  disturbed tests don't flip verdict, switch, power, low, or save: ok\n");
}

static void test_key_forgets_the_direction(void) {
    // In between the bands, on battery and flat. A key turns the Backlight
    // option to DIM, and the reading steps up 6 mV and stays there. Fitted
    // through the step, that is a rise of over 1.5 mV a minute.
    Sim s;
    start(&s, -1);
    assert(run(&s, 30, 3900, 9.5f) == BatteryOnBattery);
    battery_rules_forget_direction(&s.r);
    assert(isnan(s.r.slope) && s.r.trend_count == 0);
    assert(run(&s, 30, 3906, 9.5f) == BatteryOnBattery);

    // In FULL?, a key (e.g. Backlight ON -> DIM) also resets the steady-rise
    // watch so a brightness step can't fake a charge.
    start(&s, -1);
    assert(run(&s, 2, 4100, 2) == BatteryFullOrOff);
    run(&s, 30, 4100, 2);  // first 5-minute block
    assert(s.r.rise_n > 0);
    battery_rules_forget_direction(&s.r);
    assert(s.r.rise_n == 0 && isnan(s.r.rise_prev) && s.r.rise_count == 0);
    printf("  a key empties the direction and steady-rise watch: ok\n");
}

static void test_low_battery(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3490, 14) == BatteryOnBattery);  // 18%
    assert(s.r.low);
    run(&s, 1, 3510, 14);  // 21%: still low
    assert(s.r.low);
    run(&s, 1, 3520, 14);  // 23%: back to normal
    assert(!s.r.low);
    printf("  low under %d%%, back from %d%%: ok\n", BATTERY_LOW_PCT, BATTERY_LOW_CLEAR_PCT);
}

static void test_low_for_recording(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 2, 3490, 14) == BatteryOnBattery && s.r.low);
    assert(battery_rules_low_for_recording(&s.r, 3490, false));
    assert(!battery_rules_low_for_recording(&s.r, 3490, true));  // a computer on USB
    assert(battery_rules_low_for_recording(&s.r, 3540, false));  // still red: one better reading isn't enough
    run(&s, 2, 3800, 14);
    assert(!s.r.low && !battery_rules_low_for_recording(&s.r, 3800, false));

    // In a GPS + GSR visit the menu's tests stop, and the verdict with them:
    // the reading taken when the last recording stopped decides too.
    assert(s.r.verdict == BatteryOnBattery && !s.r.low);
    assert(battery_rules_low_for_recording(&s.r, 3480, false));
    assert(!battery_rules_low_for_recording(&s.r, 3540, false));
    assert(!battery_rules_low_for_recording(&s.r, NAN, false));

    // Back on the menu after a walk, before the first test has an answer.
    battery_rules_restart(&s.r, s.ms, BATTERY_RISE_HOLD_MS);
    assert(s.r.verdict == BatteryChecking && s.r.switch_on_known);
    assert(battery_rules_low_for_recording(&s.r, 3480, false));
    // The edge: 3500 mV is 19 %, 3505 mV is 20 %.
    assert(battery_rules_low_for_recording(&s.r, 3500, false));
    assert(!battery_rules_low_for_recording(&s.r, 3505, false));
    assert(!battery_rules_low_for_recording(&s.r, 3540, false));
    assert(!battery_rules_low_for_recording(&s.r, NAN, false));
    assert(!battery_rules_low_for_recording(&s.r, 3480, true));

    // Just switched on, no answer yet (a key skipped the start-up check):
    // the reading alone decides. Switch off on a charger reads high.
    start(&s, -1);
    assert(s.r.verdict == BatteryChecking && !s.r.switch_on_known);
    assert(battery_rules_low_for_recording(&s.r, 3480, false));
    assert(!battery_rules_low_for_recording(&s.r, 4200, false));
    // Signs that the switch is off: the reading isn't the battery's.
    s.r.off = BatteryOffSeen;
    assert(!battery_rules_low_for_recording(&s.r, 3480, false));
    // Charging, known now: never.
    start(&s, -1);
    assert(run(&s, 3, 3700, 2) == BatteryCharging);
    assert(!battery_rules_low_for_recording(&s.r, 3480, true));
    printf("  low before a recording: red picture or the newest reading: ok\n");
}

// A visit to GPS + GSR opened on a charger, then unplugged: the answer stays
// what it was on the menu, so the newest reading decides.
static void test_low_after_unplugging_in_a_session(void) {
    Sim s;
    start(&s, -1);
    assert(run(&s, 3, 3550, 2) == BatteryCharging);
    assert(battery_rules_low_for_recording(&s.r, 3480, false));
    assert(!battery_rules_low_for_recording(&s.r, 3540, false));
    // Full, or full or switch off: the same.
    s.r.verdict = BatteryFull;
    assert(battery_rules_low_for_recording(&s.r, 3480, false));
    start(&s, -1);
    assert(run(&s, 3, 4200, 2) == BatteryFullOrOff);
    assert(battery_rules_low_for_recording(&s.r, 3480, false));
    // The switch off and still plugged in: the charger's reading, never low.
    assert(!battery_rules_low_for_recording(&s.r, 4200, false));
    printf("  unplugged in a session: the newest reading decides: ok\n");
}

static void check_low_text_as(bool large, int pct, const char* want1, const char* want2) {
    char line1[40];
    const char* line2 = NULL;
    battery_low_text(pct, large, line1, sizeof(line1), &line2);
    if(strcmp(line1, want1) || strcmp(line2, want2)) {
        printf("battery_low_text(%d, %s): \"%s\" / \"%s\"\n", pct, large ? "large" : "normal",
               line1, line2);
        assert(0);
    }
}

static void check_low_text(int pct, const char* want1, const char* want2) {
    check_low_text_as(false, pct, want1, want2);
}

static void check_low_text_large(int pct, const char* want1, const char* want2) {
    check_low_text_as(true, pct, want1, want2);
}

static void test_low_text(void) {
    // Hours of face-down recording, rounded down: 19% of 29 h is 5.5 h.
    check_low_text(22, "About 6 hours of recording left.", "Charge it before a long walk.");
    check_low_text(19, "About 5 hours of recording left.", "Charge it before a long walk.");
    check_low_text(10, "About 2 hours of recording left.", "Charge it before a long walk.");  // 2.9 h
    check_low_text(7, "About 2 hours of recording left.", "Charge it before a long walk.");
    check_low_text(6, "About 1 hour of recording left.", "Charge it first.");
    check_low_text(4, "About 1 hour of recording left.", "Charge it first.");
    check_low_text(3, "Under an hour of recording left.", "Charge it first.");
    check_low_text(0, "Under an hour of recording left.", "Charge it first.");
    // Level not known (a plain reading decided): no number.
    check_low_text(-1, "It may run out during the", "recording. Charge it first.");
    // The low edge, through the table: 3.50 V is 19%, about 5 hours.
    check_low_text(battery_pct(3500), "About 5 hours of recording left.", "Charge it before a long walk.");
    printf("  Battery low text: hours left from the percentage: ok\n");
}

static void test_low_text_large(void) {
    // The same hours as the normal text, in fewer words.
    check_low_text_large(22, "About 6 hours left", "Charge it soon.");
    check_low_text_large(19, "About 5 hours left", "Charge it soon.");
    check_low_text_large(10, "About 2 hours left", "Charge it soon.");
    check_low_text_large(7, "About 2 hours left", "Charge it soon.");
    check_low_text_large(6, "About 1 hour left", "Charge it first.");
    check_low_text_large(3, "Under an hour left", "Charge it first.");
    check_low_text_large(0, "Under an hour left", "Charge it first.");
    check_low_text_large(-1, "It may run out", "Charge it first.");
    printf("  Battery low text, Large Interface: ok\n");
}

static void test_sleep_when_forgotten(void) {
    const uint32_t hour = BATTERY_IDLE_SLEEP_MS;
    BatteryIdle idle = {0};
    battery_idle_touch(&idle, 5000);
    assert(idle.screen_ms == 5000);  // a key keeps the menu's screen on too
    assert(!battery_rules_sleep_due(&idle, 5000 + hour - 1, 0, false, false));
    assert(battery_rules_sleep_due(&idle, 5000 + hour, 0, false, false));
    assert(!battery_rules_sleep_due(&idle, 5000 + hour, 0, false, true));  // Battery Log on
    // The screen only became one that may sleep later: a fresh hour from then.
    assert(!battery_rules_sleep_due(&idle, 9000 + hour - 1, 9000, false, false));
    assert(battery_rules_sleep_due(&idle, 9000 + hour, 9000, false, false));
    // A key: a fresh hour.
    battery_idle_touch(&idle, 9000 + hour);
    assert(!battery_rules_sleep_due(&idle, 9000 + 2 * hour - 1, 9000, false, false));
    assert(battery_rules_sleep_due(&idle, 9000 + 2 * hour, 9000, false, false));
    // The clock starting again from 0, after 49 days, changes nothing.
    battery_idle_touch(&idle, UINT32_MAX - 1000);
    assert(!battery_rules_sleep_due(&idle, hour - 1002, UINT32_MAX - 1000, false, false));
    assert(battery_rules_sleep_due(&idle, hour - 1001, UINT32_MAX - 1000, false, false));
    printf("  sleep when forgotten: an hour after the last key: ok\n");
}

// Turning face up lights the screen but isn't a key.
static void test_sleep_turned_over_in_a_bag(void) {
    const uint32_t hour = BATTERY_IDLE_SLEEP_MS;
    const uint32_t minute = 60u * 1000u;
    BatteryIdle idle = {0};
    battery_idle_touch(&idle, 0);
    // Every 10 minutes: still asleep once the hour is up and the screen has
    // been on for BATTERY_LOOK_MS.
    uint32_t slept_at = 0;
    for(uint32_t ms = 0; ms <= 3 * hour && !slept_at; ms += 1000) {
        if(ms % (10 * minute) == 0) idle.screen_ms = ms;
        if(battery_rules_sleep_due(&idle, ms, 0, false, false)) slept_at = ms;
    }
    assert(slept_at == hour + BATTERY_LOOK_MS);
    // Picked up to be read at 59 min 30 s: not switched off in the hand.
    battery_idle_touch(&idle, 0);
    idle.screen_ms = hour - 30000;
    assert(!battery_rules_sleep_due(&idle, hour, 0, false, false));
    assert(battery_rules_sleep_due(&idle, hour - 30000 + BATTERY_LOOK_MS, 0, false, false));
    printf("  sleep when forgotten: turning over in a bag doesn't stop it: ok\n");
}

static void test_sleep_after_unplugging(void) {
    const uint32_t hour = BATTERY_IDLE_SLEEP_MS;
    BatteryIdle idle = {0};
    battery_idle_touch(&idle, 0);
    // Two hours on USB power: never.
    uint32_t ms = 0;
    for(; ms < 2 * hour; ms += 1000) assert(!battery_rules_sleep_due(&idle, ms, 0, true, false));
    uint32_t last_on_usb = ms - 1000;
    // Unplugged: the hour starts then, rather than being long over.
    assert(!battery_rules_sleep_due(&idle, ms, 0, false, false));
    assert(!battery_rules_sleep_due(&idle, last_on_usb + hour - 1, 0, false, false));
    assert(battery_rules_sleep_due(&idle, last_on_usb + hour, 0, false, false));
    printf("  sleep when forgotten: the hour starts when the cable comes out: ok\n");
}

static void test_pct_names_and_rules_text(void) {
    assert(battery_pct(NAN) == -1);
    assert(battery_pct(3000) == 0 && battery_pct(3200) == 0 && battery_pct(3300) == 2);
    assert(battery_pct(3400) == 8);
    assert(battery_pct(3500) == 19 && battery_pct(3505) == 20 && battery_pct(3600) == 39);
    assert(battery_pct(3700) == 53 && battery_pct(3850) == 69 && battery_pct(4050) == 90);
    assert(battery_pct(4100) == 96 && battery_pct(4190) == 100 && battery_pct(4300) == 100);
    for(int mv = 3100; mv < 4300; mv++) assert(battery_pct((float)mv + 1) >= battery_pct((float)mv));
    assert(!strcmp(battery_verdict_name(BatteryChecking), "checking"));
    assert(!strcmp(battery_verdict_name(BatteryFullOrOff), "full_or_switch_off"));
    assert(!strcmp(battery_verdict_name(BatterySwitchOff), "switch_off"));
    char text[1100];
    battery_rules_describe(text, sizeof(text));
    assert(strstr(text, "median of the last 3 counted dips: at or under 7.0 is USB power") == text);
    assert(strstr(text, "between charging and full") && strlen(text) < sizeof(text) - 1);
    printf("  percentage, log names and the rules text: ok\n");
}

static void test_screen_timeout_menu_off(void) {
    assert(strcmp(screen_timeout_label(ScreenTimeout20s), "20s") == 0);
    assert(strcmp(screen_timeout_label(ScreenTimeout60s), "60s") == 0);
    assert(strcmp(screen_timeout_label(ScreenTimeoutOff), "OFF") == 0);
    assert(screen_timeout_ms(ScreenTimeout20s) == 20000u);
    assert(screen_timeout_ms(ScreenTimeout60s) == 60000u);
    assert(screen_timeout_ms(ScreenTimeoutOff) == 0u);

    // 20s: settled answers use 20s, unsure answers use 60s, checking and
    // confirmed switch-off stay on.
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatteryOnBattery, BatteryOffNone) == 20000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatteryCharging, BatteryOffNone) == 20000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatteryFull, BatteryOffNone) == 20000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatteryFullOrOff, BatteryOffNone) == 60000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatterySwitchOff, BatteryOffOldReading) == 60000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatterySwitchOff, BatteryOffSeen) == 0u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout20s, BatteryChecking, BatteryOffNone) == 0u);

    // 60s: settled and unsure both use 60s; checking and confirmed switch-off
    // still stay on.
    assert(screen_timeout_menu_off_ms(ScreenTimeout60s, BatteryOnBattery, BatteryOffNone) == 60000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout60s, BatteryFullOrOff, BatteryOffNone) == 60000u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout60s, BatterySwitchOff, BatteryOffSeen) == 0u);
    assert(screen_timeout_menu_off_ms(ScreenTimeout60s, BatteryChecking, BatteryOffNone) == 0u);

    // OFF: never times out on the menu, whatever the battery answer is.
    assert(screen_timeout_menu_off_ms(ScreenTimeoutOff, BatteryOnBattery, BatteryOffNone) == 0u);
    assert(screen_timeout_menu_off_ms(ScreenTimeoutOff, BatteryCharging, BatteryOffNone) == 0u);
    assert(screen_timeout_menu_off_ms(ScreenTimeoutOff, BatteryFull, BatteryOffNone) == 0u);
    assert(screen_timeout_menu_off_ms(ScreenTimeoutOff, BatteryFullOrOff, BatteryOffNone) == 0u);
    assert(screen_timeout_menu_off_ms(ScreenTimeoutOff, BatterySwitchOff, BatteryOffOldReading) == 0u);
    printf("  screen timeout menu off: ok\n");
}

int main(void) {
    printf("Battery rules:\n");
    test_on_battery();
    test_in_between_dip_with_no_answer_is_battery();
    test_tests_that_dont_count();
    test_charging();
    test_full_when_the_charger_stops();
    test_full_when_flat_for_30_minutes();
    test_rising_in_between_dip_is_usb();
    test_flat_in_between_dip_keeps_its_answer();
    test_screen_change_empties_the_direction();
    test_switch_off_or_full_at_start_up();
    test_jumps();
    test_switch_on_near_full();
    test_switch_off_near_the_end_of_a_charge();
    test_off_and_on_within_one_test();
    test_unplugged_while_charging();
    test_jumpy_switch_off_stays_off();
    test_unknown_switch_stays_unknown();
    test_steady_rise_means_charging();
    test_slow_creep_isnt_charging();
    test_jumpy_switch_off_never_rises();
    test_screen_change_restarts_the_rise();
    test_break_while_charging_keeps_charging();
    test_break_near_the_top_starts_the_climb_again();
    test_break_holds_rising();
    test_disturbed_tests_dont_mutate_state();
    test_key_forgets_the_direction();
    test_low_battery();
    test_low_for_recording();
    test_low_after_unplugging_in_a_session();
    test_low_text();
    test_low_text_large();
    test_sleep_when_forgotten();
    test_sleep_turned_over_in_a_bag();
    test_sleep_after_unplugging();
    test_pct_names_and_rules_text();
    test_screen_timeout_menu_off();
    printf("all battery rules tests passed\n");
    return 0;
}
