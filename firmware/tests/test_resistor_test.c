// Host tests for the Cardputer's GSR Resistor Test
// (cardputer/src/resistor_test.c): the steps, which readings are questioned,
// what the file says, and saving it on a card that fails.

#include <assert.h>
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pretend_card.h"

static int fs_unlink(const char* path) {
    assert(!fs.is_open);
    if(!fs.exists || strcmp(path, fs.path) != 0) {
        errno = ENOENT;
        return -1;
    }
    fs.exists = false;
    return 0;
}

// card_file.c and resistor_test.c are built into this file, with their file
// calls going to the pretend card.
#define open      fs_open
#define write     fs_write
#define fsync     fs_fsync
#define lseek     fs_lseek
#define ftruncate fs_ftruncate
#define close     fs_close
#define unlink    fs_unlink
#include "cardputer/src/card_file.c"
#include "cardputer/src/resistor_test.c"
#undef open
#undef write
#undef fsync
#undef lseek
#undef ftruncate
#undef close
#undef unlink

static ResistorTest t;
static uint32_t     now_ms;
static BioMapCue    cue;

// The calibration in use: what the counts have to lose before they are nS.
#define CAL_GAIN 0.999f
#define CAL_ZERO -3.75f

static void begin(void) {
    now_ms = 5000;
    resistor_test_init(&t, now_ms, CAL_GAIN, CAL_ZERO);
}

// A resistor's place in the list.
static int at(uint32_t ohms) {
    for(int i = 0; i < RESISTOR_TEST_POINTS; i++) {
        if(resistor_test_values[i].ohms == ohms) return i;
    }
    assert(false);
    return -1;
}

static ResistorTestKeyResult key(SessionKey k) {
    cue = BioMapCueCount;
    return resistor_test_key(&t, k, &cue);
}

// What the sensor counts: for no resistor, what it takes to read `ns` (which
// may be below 0); for a resistor, anything, as its nS come from the sensor.
static float counts_for(float ns) {
    if(!resistor_test_no_resistor(t.index)) return ns * 2.0f;
    return ns / CAL_GAIN * 15040000.0f / 5000000.0f + CAL_ZERO;
}

// Measures the resistor the test is asking for. The sensor reads `ns`, give
// or take `wobble`, and is gone for `lost` ticks; the bias check reads `bias_v`.
// Every reading that must not count is wildly wrong. Returns the ticks taken.
static int measure(float ns, float wobble, int lost, float bias_v) {
    assert(key(SessionKeyOk) == ResistorTestKeyHandled && cue == BioMapCueClick);
    assert(t.step == ResistorTestMeasuring);
    int ticks = 0, after_bias = -1;
    for(;;) {
        now_ms += 100;
        ticks++;
        assert(ticks < 1000);
        bool counts = after_bias >= CAL_POST_BIAS_FLUSH_TICKS;
        bool gone = counts && after_bias - CAL_POST_BIAS_FLUSH_TICKS < lost;
        ResistorTestReading r = {
            .ok = !gone,
            // Never below 0, like the sensor's own.
            .ns = !counts || gone ? 9e5f : fmaxf(0.0f, ns + (ticks % 2 ? wobble : -wobble)),
            .counts = !counts || gone ? -7e5f : counts_for(ns) + (ticks % 2 ? wobble : -wobble),
            .pga = 4,
        };
        if(after_bias >= 0) after_bias++;
        cue = BioMapCueCount;
        ResistorTestTickResult result = resistor_test_tick(&t, &r, now_ms, &cue);
        if(result == ResistorTestTickBias) {
            assert(after_bias < 0);  // once
            resistor_test_bias(&t, bias_v);
            after_bias = 0;
        }
        if(result == ResistorTestTickFinished) {
            assert(after_bias >= 0 && cue != BioMapCueCount);
            return ticks;
        }
        assert(t.step == ResistorTestMeasuring && cue == BioMapCueCount);
    }
}

static int measure_well(float error_pct) {
    return measure(resistor_test_expected_ns(t.index) * (1.0f + error_pct / 100.0f), 0.5f, 0, 0.5f);
}

static bool near(float a, float b, float by) { return fabsf(a - b) <= by; }

// ── Steps ───────────────────────────────────────────────────────────────

static void test_the_list(void) {
    printf("Running test_the_list...\n");
    assert(resistor_test_no_resistor(RESISTOR_TEST_OPEN) && resistor_test_no_resistor(RESISTOR_TEST_LEADS));
    assert(strcmp(resistor_test_values[RESISTOR_TEST_OPEN].name, "open") == 0);
    assert(strcmp(resistor_test_values[RESISTOR_TEST_LEADS].name, "leads") == 0);
    assert(resistor_test_values[2].ohms == 4700);
    assert(resistor_test_values[RESISTOR_TEST_FIRST_PCT].ohms == 10000);
    assert(resistor_test_values[RESISTOR_TEST_LAST_PCT].ohms == 1000000);
    assert(resistor_test_values[RESISTOR_TEST_POINTS - 1].ohms == 9000000);
    for(int i = 2; i < RESISTOR_TEST_POINTS; i++) {
        // The name says the same as the number.
        char unit = 0;
        float n = 0;
        assert(sscanf(resistor_test_values[i].name, "%f%c", &n, &unit) == 2);
        assert(near(n * (unit == 'M' ? 1e6f : 1e3f), (float)resistor_test_values[i].ohms, 1.0f));
        // A neighbour connected by mistake is always noticed, both ways.
        if(i > 2) {
            float a = resistor_test_expected_ns(i - 1), b = resistor_test_expected_ns(i);
            assert(100.0f * (a - b) / a > RESISTOR_TEST_WRONG_PCT + 5.0f);
            assert(100.0f * (a - b) / b > RESISTOR_TEST_WRONG_PCT + 5.0f);
        }
    }
    printf("  -> Pass\n");
}

static void test_a_whole_test(void) {
    printf("Running test_a_whole_test...\n");
    begin();
    for(int i = 0; i < RESISTOR_TEST_POINTS; i++) {
        assert(t.step == ResistorTestChoose && t.index == i && resistor_test_count(&t) == i);
        int ticks = measure_well(i == at(47000) ? -0.25f : 0.1f);
        assert(ticks == RESISTOR_TEST_TICKS && t.ns.all == RESISTOR_TEST_READ_TICKS);
        const ResistorTestResult* r = &t.results[i];
        assert(r->done && r->doubt == ResistorDoubtNone && r->pga == 4);
        if(resistor_test_no_resistor(i)) {
            assert(near(r->reading_ns, 0.0f, 0.01f) && near(r->counts, CAL_ZERO, 0.01f));
        } else {
            assert(near(resistor_test_error_pct(r, i), i == at(47000) ? -0.25f : 0.1f, 0.01f));
            assert(near(r->noise_ns, 0.5f, 0.05f));
            assert(near(r->counts, r->reading_ns * 2.0f, 1.0f));
        }
        assert(r->at_s == (now_ms - 5000) / 1000);
        assert(cue == (i == RESISTOR_TEST_POINTS - 1 ? BioMapCueSuccess : BioMapCueConfirm));
    }
    assert(t.step == ResistorTestEnd && resistor_test_count(&t) == RESISTOR_TEST_POINTS);
    assert(resistor_test_worst(&t, RESISTOR_TEST_FIRST_PCT, RESISTOR_TEST_LAST_PCT, true) == at(47000));
    // The same percentage: the largest in nS.
    assert(resistor_test_worst(&t, at(68000), RESISTOR_TEST_POINTS - 1, false) == at(68000));
    assert(key(SessionKeyOk) == ResistorTestKeySave);
    assert(t.step == ResistorTestEnd);  // until it is on the card
    resistor_test_saved(&t);
    assert(key(SessionKeyLeft) == ResistorTestKeyIgnored);
    assert(key(SessionKeyOk) == ResistorTestKeyLeave);
    printf("  -> Pass\n");
}

// With no resistor the reading comes from the counts, as the sensor's own
// stops at 0: a zero that is too low has to show.
static void test_no_resistor(void) {
    printf("Running test_no_resistor...\n");
    begin();
    measure(0.2f, 0.3f, 0, 0.5f);
    const ResistorTestResult* open = &t.results[RESISTOR_TEST_OPEN];
    assert(open->done && near(open->reading_ns, 0.2f, 0.01f) && near(open->noise_ns, 0.1f, 0.01f));
    measure(-2.0f, 0.3f, 0, 0.5f);
    const ResistorTestResult* leads = &t.results[RESISTOR_TEST_LEADS];
    assert(leads->done && leads->doubt == ResistorDoubtNone);
    assert(near(leads->reading_ns, -2.0f, 0.01f) && near(leads->counts, -9.77f, 0.01f));
    assert(near(t.live_ns, -2.0f, 0.11f));
    assert(t.index == 2 && resistor_test_values[2].ohms == 4700);
    // Not among the worst: neither has a percentage.
    assert(resistor_test_worst(&t, RESISTOR_TEST_FIRST_PCT, RESISTOR_TEST_POINTS - 1, false) == -1);

    // Not calibrated: the counts as they are.
    resistor_test_init(&t, now_ms, 1.0f, 0.0f);
    ResistorTestReading r = {.ok = true, .ns = 0.0f, .counts = -3.0f};
    resistor_test_tick(&t, &r, now_ms, &cue);
    assert(near(t.live_ns, -0.997f, 0.001f));
    // A resistor's reading is the sensor's own.
    t.index = at(1000000);
    r.ns = 123.0f;
    resistor_test_tick(&t, &r, now_ms, &cue);
    assert(t.live_ns == 123.0f);
    printf("  -> Pass\n");
}

// Live readings while choosing, `ticks` of them, give or take `wobble`.
// True as soon as a measurement starts, with the ticks it took in `*took`.
static bool live(float ns, float wobble, int ticks, bool ok, int* took) {
    for(int i = 1; i <= ticks; i++) {
        ResistorTestReading r = {.ok = ok, .ns = ns + (i % 2 ? wobble : -wobble), .counts = ns * 2.0f, .pga = 4};
        cue = BioMapCueCount;
        ResistorTestTickResult result = resistor_test_tick(&t, &r, now_ms += 100, &cue);
        if(took) *took = i;
        if(result == ResistorTestTickStarted) {
            assert(t.step == ResistorTestMeasuring && cue == BioMapCueRecordingStarted);
            return true;
        }
        assert(result == ResistorTestTickOn && t.step == ResistorTestChoose && cue == BioMapCueCount);
    }
    return false;
}

static void test_starts_by_itself(void) {
    printf("Running test_starts_by_itself...\n");
    int took = 0;
    // Never with no resistor: 0 is also what it reads before the leads are in.
    begin();
    assert(!resistor_test_starts_itself(&t) && !resistor_test_looks_right(&t));
    assert(!live(0.0f, 0.1f, 100, true, NULL));
    key(SessionKeyRight);
    assert(t.index == RESISTOR_TEST_LEADS && !live(0.0f, 0.1f, 100, true, NULL));

    // Every resistor, with the noise of the first real test. The one before
    // it, still connected, never starts it, and nor does nothing at all.
    for(int i = 2; i < RESISTOR_TEST_POINTS; i++) {
        begin();
        t.index = i;
        float expected = resistor_test_expected_ns(i);
        assert(resistor_test_starts_itself(&t));
        assert(!live(0.0f, 0.5f, 60, true, NULL));
        if(i > 2) assert(!live(resistor_test_expected_ns(i - 1), 0.5f, 60, true, NULL));
        if(i + 1 < RESISTOR_TEST_POINTS) assert(!live(resistor_test_expected_ns(i + 1), 0.5f, 60, true, NULL));
        assert(!resistor_test_looks_right(&t));
        assert(live(expected, expected > 5e4f ? 5.0f : 2.0f, 60, true, &took));
        assert(took == RESISTOR_TEST_STEADY_TICKS);
    }

    // The whole measurement still follows: its wait, the bias, every reading.
    begin();
    t.index = at(100000);
    assert(live(10300.0f, 0.5f, 60, true, NULL) && t.ticks == 0);
    int ticks = 0;
    while(t.step == ResistorTestMeasuring) {
        ResistorTestReading r = {.ok = true, .ns = 10000.0f, .counts = 1.0f, .pga = 4};
        if(resistor_test_tick(&t, &r, now_ms += 100, &cue) == ResistorTestTickBias) resistor_test_bias(&t, 0.5f);
        ticks++;
    }
    assert(ticks == RESISTOR_TEST_TICKS && t.ns.all == RESISTOR_TEST_READ_TICKS);
    assert(near(t.results[at(100000)].reading_ns, 10000.0f, 0.01f));  // none of the 10300s

    // In range but moving, as with fingers on it: it waits. Then lets go.
    begin();
    t.index = at(100000);
    assert(!live(10200.0f, 30.0f, 100, true, NULL));
    assert(live(10000.0f, 0.5f, 60, true, &took) && took == RESISTOR_TEST_STEADY_TICKS);
    // Slowly drifting is moving too, down or up.
    for(int sign = -1; sign <= 1; sign += 2) {
        begin();
        t.index = at(100000);
        for(int i = 0; i < 100; i++) assert(!live(10000.0f + 2.0f * (float)(i * sign), 0, 1, true, NULL));
    }
    // A moment's break starts the wait again.
    begin();
    t.index = at(100000);
    assert(!live(10000.0f, 0, RESISTOR_TEST_STEADY_TICKS - 1, true, NULL) && !live(0.0f, 0, 1, true, NULL));
    assert(live(10000.0f, 0, 60, true, &took) && took == RESISTOR_TEST_STEADY_TICKS);
    // So does asking for another one: this reading is in range for both.
    begin();
    t.index = at(47000);
    assert(!live(19400.0f, 0, RESISTOR_TEST_STEADY_TICKS - 1, true, NULL) && key(SessionKeyRight));
    assert(t.index == at(56000));
    assert(live(19400.0f, 0, 60, true, &took) && took == RESISTOR_TEST_STEADY_TICKS);

    // 10 % out either way is the limit; a worse one waits for Enter.
    for(int sign = -1; sign <= 1; sign += 2) {
        begin();
        t.index = at(1000000);
        assert(!live(1000.0f + 101.0f * (float)sign, 0, 100, true, NULL));
        assert(live(1000.0f + 99.0f * (float)sign, 0, 60, true, NULL));
    }
    // Not while the sensor isn't answering.
    begin();
    t.index = at(1000000);
    assert(!live(1000.0f, 0, 100, false, NULL));
    assert(live(1000.0f, 0, 60, true, NULL));

    // Stopped with Esc: not again while it stays connected, whatever the
    // sensor does. Enter starts it, and so does connecting it again.
    assert(key(SessionKeyBack) == ResistorTestKeyHandled && !resistor_test_starts_itself(&t));
    assert(!live(1000.0f, 0, 100, true, NULL));
    assert(!live(0.0f, 0, 10, false, NULL) && !live(1000.0f, 0, 100, true, NULL));
    assert(key(SessionKeyOk) == ResistorTestKeyHandled && t.step == ResistorTestMeasuring);
    key(SessionKeyBack);
    assert(!live(0.0f, 0, 3, true, NULL) && resistor_test_starts_itself(&t));
    assert(live(1000.0f, 0, 60, true, NULL));

    // Going back to one that has a result: Enter, as it may still be connected.
    begin();
    t.index = at(1000000);
    measure_well(0.5f);
    assert(t.index == at(1500000));
    key(SessionKeyLeft);
    assert(!resistor_test_starts_itself(&t) && !live(1000.0f, 0, 100, true, NULL));
    // "Try again" after an unsteady one starts as soon as it is steady.
    begin();
    t.index = at(1000000);
    measure(1000.0f, 15.0f, 0, 0.5f);
    assert(t.step == ResistorTestCheck && key(SessionKeyOk) == ResistorTestKeyHandled);
    assert(!live(1000.0f, 15.0f, 100, true, NULL));
    assert(live(1000.0f, 0.5f, 60, true, NULL));
    printf("  -> Pass\n");
}

static void test_going_back_and_skipping(void) {
    printf("Running test_going_back_and_skipping...\n");
    begin();
    assert(key(SessionKeyLeft) == ResistorTestKeyIgnored);
    assert(key(SessionKeyUp) == ResistorTestKeyIgnored);
    const int first = at(10000);
    for(int i = 0; i < first; i++) assert(key(SessionKeyRight) == ResistorTestKeyHandled);
    assert(t.index == first);
    measure_well(1.0f);
    measure_well(1.0f);
    assert(key(SessionKeyRight) == ResistorTestKeyHandled && t.index == first + 3);  // 22k passed over
    measure_well(1.0f);
    assert(t.index == first + 4);

    // Back to the first. Stopping part-way keeps the result it had.
    for(int i = 0; i < 4; i++) key(SessionKeyLeft);
    assert(t.index == first);
    key(SessionKeyOk);
    for(int i = 0; i < 60; i++) {
        ResistorTestReading r = {.ok = true, .ns = 1.0f};
        if(resistor_test_tick(&t, &r, now_ms += 100, &cue) == ResistorTestTickBias) resistor_test_bias(&t, 0.5f);
    }
    assert(key(SessionKeyOk) == ResistorTestKeyIgnored);
    assert(key(SessionKeyRight) == ResistorTestKeyIgnored);
    assert(key(SessionKeyBack) == ResistorTestKeyHandled && t.step == ResistorTestChoose);
    assert(near(resistor_test_error_pct(&t.results[first], first), 1.0f, 0.01f));
    // Measured again: the new result, and on to the first without one.
    measure_well(2.0f);
    assert(near(resistor_test_error_pct(&t.results[first], first), 2.0f, 0.01f));
    assert(resistor_test_count(&t) == 3 && t.index == first + 2);

    // The last one ends the test, with others passed over.
    while(t.index < RESISTOR_TEST_POINTS - 1) assert(key(SessionKeyRight) == ResistorTestKeyHandled);
    assert(key(SessionKeyRight) == ResistorTestKeyIgnored);
    measure_well(1.0f);
    assert(t.step == ResistorTestEnd && resistor_test_count(&t) == 4);
    assert(resistor_test_worst(&t, first + 4, RESISTOR_TEST_POINTS - 2, true) == -1);
    printf("  -> Pass\n");
}

static void test_results_are_not_lost_by_mistake(void) {
    printf("Running test_results_are_not_lost_by_mistake...\n");
    begin();
    assert(key(SessionKeyBack) == ResistorTestKeyLeave);  // nothing to lose yet
    begin();
    measure_well(0.0f);
    // However often Esc is pressed, it never throws anything away.
    for(int i = 0; i < 9; i++) assert(key(SessionKeyBack) == ResistorTestKeyHandled);
    assert(t.step == ResistorTestEnd || t.step == ResistorTestDiscard);
    if(t.step == ResistorTestDiscard) key(SessionKeyBack);
    // Nor does Enter, which saves.
    assert(key(SessionKeyOk) == ResistorTestKeySave);
    assert(key(SessionKeyLeft) == ResistorTestKeyHandled);  // not saved: carry on
    assert(t.step == ResistorTestChoose && resistor_test_count(&t) == 1);
    key(SessionKeyBack);
    key(SessionKeyBack);
    assert(t.step == ResistorTestDiscard && key(SessionKeyRight) == ResistorTestKeyIgnored);
    assert(key(SessionKeyOk) == ResistorTestKeyLeave && cue == BioMapCueReset);
    printf("  -> Pass\n");
}

static ResistorTestDoubt doubt_at(int index, float error_pct, float wobble, int lost, float bias_v) {
    begin();
    t.index = index;
    measure(resistor_test_expected_ns(index) * (1.0f + error_pct / 100.0f), wobble, lost, bias_v);
    ResistorTestDoubt d = t.latest.doubt;
    // Never both taken and questioned.
    assert((t.step == ResistorTestCheck) == (d != ResistorDoubtNone));
    assert(t.results[index].done == (d == ResistorDoubtNone));
    assert((cue == BioMapCueError) == (d != ResistorDoubtNone));
    return d;
}

static void test_doubtful_readings(void) {
    printf("Running test_doubtful_readings...\n");
    assert(doubt_at(at(1000000), 9.5f, 0, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(at(1000000), -9.5f, 0, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(at(1000000), 10.5f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(doubt_at(at(1000000), -10.5f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(doubt_at(at(9000000), -100.0f, 0, 0, 0.5f) == ResistorDoubtWrong);  // nothing connected
    // Noise: 10 nS for the high ones, half a percent (500 nS at 10k) for the low.
    assert(doubt_at(at(1000000), 0, 9.5f, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(at(1000000), 0, 10.5f, 0, 0.5f) == ResistorDoubtUnsteady);
    assert(doubt_at(at(10000), 0, 480.0f, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(at(10000), 0, 520.0f, 0, 0.5f) == ResistorDoubtUnsteady);
    // The sensor going away, however briefly, is said even if the readings it
    // did give look right.
    assert(doubt_at(at(1000000), 0, 0, 1, 0.5f) == ResistorDoubtSensor);
    assert(near(t.latest.reading_ns, 1000.0f, 0.1f));
    assert(doubt_at(at(1000000), 0, 0, RESISTOR_TEST_READ_TICKS, 0.5f) == ResistorDoubtSensor);
    assert(doubt_at(at(1000000), 0, 0, 0, NAN) == ResistorDoubtSensor);
    assert(doubt_at(at(1000000), 0, 0, 0, 0.44f) == ResistorDoubtSensor);

    // No resistor: 20 nS either way, however the calibration is out.
    static const struct { float ns; ResistorTestDoubt doubt; } OPEN[] = {
        {19.5f, ResistorDoubtNone},  {-19.5f, ResistorDoubtNone},
        {20.5f, ResistorDoubtWrong}, {-104.0f, ResistorDoubtWrong},
    };
    for(size_t i = 0; i < sizeof(OPEN) / sizeof(OPEN[0]); i++) {
        begin();
        measure(OPEN[i].ns, 0, 0, 0.5f);
        assert(t.latest.doubt == OPEN[i].doubt && near(t.latest.reading_ns, OPEN[i].ns, 0.15f));
    }
    begin();
    measure(0.0f, 40.0f, 0, 0.5f);
    assert(t.latest.doubt == ResistorDoubtUnsteady);

    // Enter: again, with nothing taken. Right: kept, with the reason.
    assert(doubt_at(at(1000000), 50.0f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(key(SessionKeyLeft) == ResistorTestKeyIgnored);
    assert(key(SessionKeyOk) == ResistorTestKeyHandled);
    assert(t.step == ResistorTestChoose && t.index == at(1000000) && resistor_test_count(&t) == 0);
    assert(doubt_at(at(1000000), 50.0f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(key(SessionKeyRight) == ResistorTestKeyHandled);
    assert(t.step == ResistorTestChoose && t.index == at(1500000) && resistor_test_count(&t) == 1);
    assert(t.results[at(1000000)].doubt == ResistorDoubtWrong);
    printf("  -> Pass\n");
}

static void test_countdown(void) {
    printf("Running test_countdown...\n");
    begin();
    key(SessionKeyOk);
    uint32_t last = resistor_test_seconds_left(&t);
    assert(last == 13);
    while(t.step == ResistorTestMeasuring) {
        ResistorTestReading r = {.ok = true, .ns = 100000.0f};
        assert(resistor_test_seconds_left(&t) > 0);
        if(resistor_test_tick(&t, &r, now_ms += 100, &cue) == ResistorTestTickBias) resistor_test_bias(&t, 0.5f);
        uint32_t left = resistor_test_seconds_left(&t);
        assert(left == last || left == last - 1);
        last = left;
    }
    assert(last == 0);
    printf("  -> Pass\n");
}

// ── The file ────────────────────────────────────────────────────────────

static ResistorTestInfo info(void) {
    static const float noise[CAL_POINTS] = {0.11f, 0.18f, 0.54f};
    return (ResistorTestInfo){
        .started = "2026-12-17 14:32:05",
        .device_name = "Cardputer",
        .own_name = "scary-cozy",
        .hardware_address = "DC:54:75:0C:2A:03",
        .processor = "ESP32-S3 v0.2,flash_mb:8",
        .firmware = "Cardputer 1.0.0 (396a8f1)",
        .gps_chip_id = "axis slang boast putt chunk",
        .sensor = "ADS1115",
        .reads_per_s = 996.0f,
        .reads_ok_pct = 100.0f,
        .cal_active = true,
        .cal = biomap_calibration_make(1.0007f, -3.25f, 1765900000, 0.99999f, noise),
        .battery_state = "battery",
        .battery_mv = 3981.0f,
        .battery_pct = 85,
    };
}

static char text[RESISTOR_TEST_TEXT_MAX];

static void test_the_file(void) {
    printf("Running test_the_file...\n");
    begin();
    measure(0.1f, 0, 0, 0.5f);
    measure(-2.0f, 0, 0, 0.5f);
    key(SessionKeyRight);  // 4.7k passed over
    measure_well(0.25f);
    measure(resistor_test_expected_ns(at(15000)) * 2.0f, 0, 0, NAN);
    key(SessionKeyRight);  // kept all the same
    ResistorTestInfo in = info();
    int len = resistor_test_text(&t, &in, text, sizeof(text));
    assert(len > 0 && (size_t)len == strlen(text) && text[len - 1] == '\n');
    static const char* const LINES[] = {
        "# GSR Resistor Test:v2\n# TestStarted:2026-12-17 14:32:05\n# DeviceName:Cardputer\n",
        "\n# OwnName:scary-cozy\n# HardwareAddress:DC:54:75:0C:2A:03\n",
        "\n# Processor:ESP32-S3 v0.2,flash_mb:8\n# Firmware:Cardputer 1.0.0 (396a8f1)\n",
        "\n# GPSChipID:axis slang boast putt chunk\n",
        "\n# GSR Sensor:ADS1115,reads_per_s:996,reads_ok_pct:100.0\n",
        "\n# GSR Calibration: gain:1.0007,zero_counts:-3.2,r2:1.0000,noise_ns:0.11,0.18,0.54,cal_time:1765900000\n",
        "\n# Battery at start:battery,mv:3981,pct:85,usb_link:0\n# Measured:4 of 25\n",
        "\nresistor,ohms,expected_ns,reading_ns,error_ns,error_pct,noise_ns,counts,bias_mv,pga,at_s,note\n"
        "open,,0.00,0.10,0.10,,0.000,-3.4,500.00,4,12,\n"
        "leads,,0.00,-2.00,-2.00,,0.000,-9.8,500.00,4,24,\n"
        "10k,10000,100000.00,100250.01,250.01,0.250,0.503,200500.0,500.00,4,36,\n"
        "15k,15000,66666.67,133333.33,66666.66,100.000,0.000,266666.7,,4,48,sensor fault\n",
    };
    for(size_t i = 0; i < sizeof(LINES) / sizeof(LINES[0]); i++) {
        if(!strstr(text, LINES[i])) {
            printf("not in the file: %s\nthe file:\n%s", LINES[i], text);
            assert(false);
        }
    }

    // Nothing known: it says so, rather than leaving a line out.
    ResistorTestInfo none = {.battery_mv = NAN, .battery_pct = -1, .usb_link = true, .gps_chip_id = ""};
    assert(resistor_test_text(&t, &none, text, sizeof(text)) > 0);
    assert(strstr(text, "\n# TestStarted:unknown\n# DeviceName:unknown\n"));
    assert(strstr(text, "\n# GPSChipID:unknown\n"));
    assert(strstr(text, "\n# GSR Calibration: none\n# Battery at start:unknown,usb_link:1\n"));
    printf("  -> Pass\n");
}

static void test_the_longest_file_fits(void) {
    printf("Running test_the_longest_file_fits...\n");
    begin();
    for(int i = 0; i < RESISTOR_TEST_POINTS; i++) {
        t.results[i] = (ResistorTestResult){.done = true, .doubt = ResistorDoubtSensor,
            .reading_ns = -34000000.0f, .noise_ns = 34000000.0f, .counts = -320000.0f,
            .bias_v = 0.55f, .pga = 5, .at_s = 4000000000u};
    }
    char longest[60];
    memset(longest, 'x', sizeof(longest) - 1);
    longest[sizeof(longest) - 1] = '\0';
    ResistorTestInfo in = info();
    in.started = in.device_name = in.own_name = in.hardware_address = in.processor = longest;
    in.firmware = in.gps_chip_id = in.sensor = in.battery_state = longest;
    in.cal.zero_counts = -2000.0f;
    in.cal.timestamp = UINT32_MAX;
    int len = resistor_test_text(&t, &in, text, sizeof(text));
    printf("  the longest file is %d of %d bytes\n", len, RESISTOR_TEST_TEXT_MAX);
    assert(len > 0);
    // Too small a space is noticed wherever it runs out, never written past.
    static char small[RESISTOR_TEST_TEXT_MAX];
    for(int cap = 1; cap <= len; cap++) {
        memset(small, 0x5A, sizeof(small));
        assert(resistor_test_text(&t, &in, small, (size_t)cap) == -1);
        assert((unsigned char)small[cap] == 0x5A);
    }
    assert(resistor_test_text(&t, &in, small, (size_t)len + 1) == len);
    printf("  -> Pass\n");
}

// The graph script reads this one (run_tests.sh).
static void write_an_example(void) {
    begin();
    while(t.step != ResistorTestEnd) {
        // Like the 18 November sweep: a little low, more so high up.
        int n = t.index - RESISTOR_TEST_FIRST_PCT, high = t.index - RESISTOR_TEST_LAST_PCT;
        if(t.index == RESISTOR_TEST_OPEN) measure(0.1f, 0.3f, 0, 0.5f);
        else if(t.index == RESISTOR_TEST_LEADS) measure(-1.9f, 0.3f, 0, 0.5f);
        else measure_well(high <= 0 ? -0.1f - 0.025f * (float)n : -0.6f - 0.2f * (float)high);
    }
    ResistorTestInfo in = info();
    int len = resistor_test_text(&t, &in, text, sizeof(text));
    FILE* f = fopen("build/gsr_test_scary-cozy_0001.csv", "wb");
    assert(f && fwrite(text, 1, (size_t)len, f) == (size_t)len && fclose(f) == 0);
}

// ── Saving ──────────────────────────────────────────────────────────────

static bool on_card(const char* path, int len) {
    return fs.exists && !fs.is_open && strcmp(fs.path, path) == 0 && fs.saved_size == (uint32_t)len &&
           memcmp(fs.data, text, (size_t)len) == 0;
}

static void test_saving(void) {
    printf("Running test_saving...\n");
    begin();
    measure_well(0.0f);
    ResistorTestInfo in = info();
    int len = resistor_test_text(&t, &in, text, sizeof(text));
    char name[RESISTOR_TEST_NAME_MAX];

    fs_reset();
    assert(resistor_test_save("/sd/biomapping", "scary-cozy", text, (size_t)len, name));
    assert(strcmp(name, "gsr_test_scary-cozy_0001.csv") == 0);
    assert(on_card("/sd/biomapping/gsr_test_scary-cozy_0001.csv", len));
    // The next one gets the next number, never the same file.
    assert(resistor_test_save("/sd/biomapping", "scary-cozy", text, (size_t)len, name));
    assert(strcmp(name, "gsr_test_scary-cozy_0002.csv") == 0);

    // Each write to the card fails in turn. Either the whole file is there
    // and it says so, or nothing is and it says that. Then it works again.
    int failures = 0;
    for(long bad = 0;; bad++) {
        fs_reset();
        fs.bad_from = bad;
        fs.bad_count = 1;
        bool saved = resistor_test_save("/sd/biomapping", "scary-cozy", text, (size_t)len, name);
        if(fs.block_writes <= bad) {
            assert(saved);
            break;  // it never got as far as the failure
        }
        assert(!saved && !fs.exists && !fs.is_open);
        failures++;
        assert(resistor_test_save("/sd/biomapping", "scary-cozy", text, (size_t)len, name));
        assert(on_card("/sd/biomapping/gsr_test_scary-cozy_0001.csv", len));
    }
    assert(failures >= 4);  // three or more blocks and the list of files

    // A full card, and one that doesn't answer.
    fs_reset();
    fs.room = 700;
    assert(!resistor_test_save("/sd/biomapping", "scary-cozy", text, (size_t)len, name) && !fs.exists);
    fs_reset();
    fs.stuck = true;
    assert(!resistor_test_save("/sd/biomapping", "scary-cozy", text, (size_t)len, name));
    printf("  -> Pass\n");
}

int main(void) {
    test_the_list();
    test_a_whole_test();
    test_no_resistor();
    test_starts_by_itself();
    test_going_back_and_skipping();
    test_results_are_not_lost_by_mistake();
    test_doubtful_readings();
    test_countdown();
    test_the_file();
    test_the_longest_file_fits();
    test_saving();
    write_an_example();
    printf("All resistor test tests passed.\n");
    return 0;
}
