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

static void begin(void) {
    now_ms = 5000;
    resistor_test_init(&t, now_ms);
}

static ResistorTestKeyResult key(SessionKey k) {
    cue = BioMapCueCount;
    return resistor_test_key(&t, k, &cue);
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
            .ns = !counts || gone ? 9e5f : ns + (ticks % 2 ? wobble : -wobble),
            .counts = !counts || gone ? -7e5f : ns * 2.0f,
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
    assert(resistor_test_values[0].ohms == 10000 && resistor_test_values[19].ohms == 9000000);
    assert(resistor_test_values[RESISTOR_TEST_LAST_PCT].ohms == 1000000);
    for(int i = 0; i < RESISTOR_TEST_POINTS; i++) {
        // The name says the same as the number.
        char unit = 0;
        float n = 0;
        assert(sscanf(resistor_test_values[i].name, "%f%c", &n, &unit) == 2);
        assert(near(n * (unit == 'M' ? 1e6f : 1e3f), (float)resistor_test_values[i].ohms, 1.0f));
        // A neighbour connected by mistake is always noticed, both ways.
        if(i > 0) {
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
        int ticks = measure_well(i == 4 ? -0.25f : 0.1f);
        assert(ticks == RESISTOR_TEST_TICKS && t.ns.all == RESISTOR_TEST_READ_TICKS);
        const ResistorTestResult* r = &t.results[i];
        assert(r->done && r->doubt == ResistorDoubtNone && r->pga == 4);
        assert(near(resistor_test_error_pct(r, i), i == 4 ? -0.25f : 0.1f, 0.01f));
        assert(near(r->noise_ns, 0.5f, 0.05f));
        assert(near(r->counts, r->reading_ns * 2.0f, 1.0f));
        assert(r->at_s == (now_ms - 5000) / 1000);
        assert(cue == (i == 19 ? BioMapCueSuccess : BioMapCueConfirm));
    }
    assert(t.step == ResistorTestEnd && resistor_test_count(&t) == 20);
    assert(resistor_test_worst(&t, 0, 19, true) == 4);
    assert(resistor_test_worst(&t, 5, 19, false) == 5);  // the same percentage: the largest in nS
    assert(key(SessionKeyOk) == ResistorTestKeySave);
    assert(t.step == ResistorTestEnd);  // until it is on the card
    resistor_test_saved(&t);
    assert(key(SessionKeyLeft) == ResistorTestKeyIgnored);
    assert(key(SessionKeyOk) == ResistorTestKeyLeave);
    printf("  -> Pass\n");
}

static void test_going_back_and_skipping(void) {
    printf("Running test_going_back_and_skipping...\n");
    begin();
    assert(key(SessionKeyLeft) == ResistorTestKeyIgnored);
    assert(key(SessionKeyUp) == ResistorTestKeyIgnored);
    measure_well(1.0f);
    measure_well(1.0f);
    assert(key(SessionKeyRight) == ResistorTestKeyHandled && t.index == 3);  // 22k passed over
    measure_well(1.0f);
    assert(t.index == 4);

    // Back to the first. Stopping part-way keeps the result it had.
    for(int i = 0; i < 4; i++) key(SessionKeyLeft);
    assert(t.index == 0);
    key(SessionKeyOk);
    for(int i = 0; i < 60; i++) {
        ResistorTestReading r = {.ok = true, .ns = 1.0f};
        if(resistor_test_tick(&t, &r, now_ms += 100, &cue) == ResistorTestTickBias) resistor_test_bias(&t, 0.5f);
    }
    assert(key(SessionKeyOk) == ResistorTestKeyIgnored);
    assert(key(SessionKeyRight) == ResistorTestKeyIgnored);
    assert(key(SessionKeyBack) == ResistorTestKeyHandled && t.step == ResistorTestChoose);
    assert(near(resistor_test_error_pct(&t.results[0], 0), 1.0f, 0.01f));
    // Measured again: the new result, and on to the first without one.
    measure_well(2.0f);
    assert(near(resistor_test_error_pct(&t.results[0], 0), 2.0f, 0.01f));
    assert(resistor_test_count(&t) == 3 && t.index == 2);

    // The last one ends the test, with others passed over.
    while(t.index < 19) assert(key(SessionKeyRight) == ResistorTestKeyHandled);
    assert(key(SessionKeyRight) == ResistorTestKeyIgnored);
    measure_well(1.0f);
    assert(t.step == ResistorTestEnd && resistor_test_count(&t) == 4);
    assert(resistor_test_worst(&t, 4, 18, true) == -1);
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
    assert(doubt_at(13, 9.5f, 0, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(13, -9.5f, 0, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(13, 10.5f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(doubt_at(13, -10.5f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(doubt_at(19, -100.0f, 0, 0, 0.5f) == ResistorDoubtWrong);  // nothing connected
    // Noise: 10 nS for the high ones, half a percent (500 nS at 10k) for the low.
    assert(doubt_at(13, 0, 9.5f, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(13, 0, 10.5f, 0, 0.5f) == ResistorDoubtUnsteady);
    assert(doubt_at(0, 0, 480.0f, 0, 0.5f) == ResistorDoubtNone);
    assert(doubt_at(0, 0, 520.0f, 0, 0.5f) == ResistorDoubtUnsteady);
    // The sensor going away, however briefly, is said even if the readings it
    // did give look right.
    assert(doubt_at(13, 0, 0, 1, 0.5f) == ResistorDoubtSensor);
    assert(near(t.latest.reading_ns, 1000.0f, 0.1f));
    assert(doubt_at(13, 0, 0, RESISTOR_TEST_READ_TICKS, 0.5f) == ResistorDoubtSensor);
    assert(doubt_at(13, 0, 0, 0, NAN) == ResistorDoubtSensor);
    assert(doubt_at(13, 0, 0, 0, 0.44f) == ResistorDoubtSensor);

    // Enter: again, with nothing taken. Right: kept, with the reason.
    assert(doubt_at(13, 50.0f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(key(SessionKeyLeft) == ResistorTestKeyIgnored);
    assert(key(SessionKeyOk) == ResistorTestKeyHandled);
    assert(t.step == ResistorTestChoose && t.index == 13 && resistor_test_count(&t) == 0);
    assert(doubt_at(13, 50.0f, 0, 0, 0.5f) == ResistorDoubtWrong);
    assert(key(SessionKeyRight) == ResistorTestKeyHandled);
    assert(t.step == ResistorTestChoose && t.index == 14 && resistor_test_count(&t) == 1);
    assert(t.results[13].doubt == ResistorDoubtWrong);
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
    measure_well(0.25f);
    measure(resistor_test_expected_ns(1) * 2.0f, 0, 0, NAN);
    key(SessionKeyRight);  // kept all the same
    ResistorTestInfo in = info();
    int len = resistor_test_text(&t, &in, text, sizeof(text));
    assert(len > 0 && (size_t)len == strlen(text) && text[len - 1] == '\n');
    static const char* const LINES[] = {
        "# GSR Resistor Test:v1\n# TestStarted:2026-12-17 14:32:05\n# DeviceName:Cardputer\n",
        "\n# OwnName:scary-cozy\n# HardwareAddress:DC:54:75:0C:2A:03\n",
        "\n# Processor:ESP32-S3 v0.2,flash_mb:8\n# Firmware:Cardputer 1.0.0 (396a8f1)\n",
        "\n# GPSChipID:axis slang boast putt chunk\n",
        "\n# GSR Sensor:ADS1115,reads_per_s:996,reads_ok_pct:100.0\n",
        "\n# GSR Calibration: gain:1.0007,zero_counts:-3.2,r2:1.0000,noise_ns:0.11,0.18,0.54,cal_time:1765900000\n",
        "\n# Battery at start:battery,mv:3981,pct:85,usb_link:0\n# Measured:2 of 20\n",
        "\nresistor,ohms,expected_ns,reading_ns,error_ns,error_pct,noise_ns,counts,bias_mv,pga,at_s,note\n"
        "10k,10000,100000.00,100250.01,250.01,0.250,0.503,200500.0,500.00,4,12,\n"
        "15k,15000,66666.67,133333.33,66666.66,100.000,0.000,266666.7,,4,24,sensor fault\n",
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
        float e = t.index < 14 ? -0.1f - 0.03f * (float)t.index : -0.6f - 0.2f * (float)(t.index - 13);
        measure_well(e);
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
