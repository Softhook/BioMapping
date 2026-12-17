#include "resistor_test_cardputer.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "battery_cardputer.h"
#include "clock_cardputer.h"
#include "cues_cardputer.h"
#include "device_cardputer.h"
#include "gps_cardputer.h"
#include "gsr_cardputer.h"
#include "resistor_test.h"
#include "sd_cardputer.h"
#include "settings_cardputer.h"
#include "ui_theme.h"

static const uint32_t TICK_MS = 1000 / TICK_HZ;

static ResistorTest     g_test = {};
static ResistorTestInfo g_info = {};
static GsrSensor*       g_gsr = nullptr;
static const char*      g_problem = nullptr;  // why the test can't run
static bool             g_save_failed = false;
static uint32_t         g_last_tick_ms = 0;
static char             g_started[28] = "";
static char             g_processor[32] = "";
static char             g_file_name[RESISTOR_TEST_NAME_MAX] = "";

static void play_cue(BioMapCue cue) {
    cues_cardputer_play(g_settings.sound_enabled, cue);
}

// ── Opening and closing ─────────────────────────────────────────────────

// Everything about this Cardputer that the file will say. The battery and the
// USB link are as they are now; the sensor's own figures come at the end.
static void collect_info(void) {
    g_info = {};
    // First, as it can take a few seconds: the test starts after it.
    g_info.gps_chip_id = gps_cardputer_chip_id(g_settings.nav_model, g_settings.super_s);

    g_started[0] = '\0';
    if(clock_cardputer_is_set()) {
        SessionDateTime now;
        clock_cardputer_now(&now);
        snprintf(g_started, sizeof(g_started), "%04u-%02u-%02u %02u:%02u:%02u", now.year, now.month,
                 now.day, now.hour, now.minute, now.second);
    }
    unsigned rev = ESP.getChipRevision();
    snprintf(g_processor, sizeof(g_processor), "%s v%u.%u,flash_mb:%u", ESP.getChipModel(), rev / 100,
             rev % 100, (unsigned)(ESP.getFlashChipSize() >> 20));

    g_info.started = g_started;
    g_info.device_name = CARDPUTER_DEVICE_NAME;
    g_info.own_name = device_cardputer_own_name();
    g_info.hardware_address = device_cardputer_hardware_address();
    g_info.processor = g_processor;
    g_info.firmware = CARDPUTER_FIRMWARE_TEXT;
    g_info.sensor = "ADS1115";
    g_info.cal_active = g_settings.cal_active;
    g_info.cal = biomap_calibration_make(g_settings.cal_gain, g_settings.cal_zero_counts,
                                         g_settings.cal_timestamp, g_settings.cal_r_squared,
                                         g_settings.cal_noise_std_dev);
    g_info.battery_state = battery_cardputer_state_name();
    g_info.battery_mv = battery_cardputer_level_mv();
    g_info.battery_pct = battery_cardputer_pct();
    g_info.usb_link = Serial.isPlugged();
}

static void stop_sensor(void) {
    if(g_gsr) gsr_cardputer_stop(g_gsr);
    g_gsr = nullptr;
}

void resistor_test_cardputer_open(void) {
    g_problem = nullptr;
    g_save_failed = false;
    settings_cardputer_load_missing();  // the calibration, above all
    if(!sd_card_mount()) {
        // Found out now, not after measuring them all.
        g_problem = "No SD card to save the results on.";
    } else {
        collect_info();
        g_gsr = gsr_cardputer_start();
        if(!gsr_sensor_available(g_gsr)) {
            stop_sensor();
            g_problem = "No GSR sensor found.";
        }
    }
    if(g_problem) {
        Serial.printf("[Resistor test] %s\n", g_problem);
        play_cue(BioMapCueError);
        return;
    }
    gsr_sensor_set_calibration(g_gsr, g_info.cal_active, g_info.cal.gain, g_info.cal.zero_counts);
    resistor_test_init(&g_test, millis(), g_info.cal_active ? g_info.cal.gain : 1.0f,
                       g_info.cal_active ? g_info.cal.zero_counts : 0.0f);
    g_last_tick_ms = millis();
}

// ── The 10 Hz tick ──────────────────────────────────────────────────────

static void log_result(const ResistorTestResult& r, int index) {
    char pct[20] = "";
    if(!resistor_test_no_resistor(index)) {
        snprintf(pct, sizeof(pct), " (%+.3f%%)", (double)resistor_test_error_pct(&r, index));
    }
    Serial.printf("[Resistor test] %s: %.2f nS%s noise %.3f nS pga %u%s\n",
                  resistor_test_values[index].name, (double)r.reading_ns, pct, (double)r.noise_ns,
                  (unsigned)r.pga, r.doubt == ResistorDoubtNone ? "" : " (looks wrong)");
}

bool resistor_test_cardputer_poll(void) {
    if(g_problem || !resistor_test_reading(&g_test)) return false;
    uint32_t now = millis();
    if(now - g_last_tick_ms < TICK_MS) return false;
    g_last_tick_ms += TICK_MS;
    if(now - g_last_tick_ms >= TICK_MS) g_last_tick_ms = now;

    gsr_sensor_tick(g_gsr);
    ResistorTestReading reading = {};
    reading.ok = gsr_sensor_available(g_gsr);
    reading.ns = gsr_sensor_get_raw(g_gsr);
    reading.counts = (float)gsr_sensor_get_mean_count(g_gsr);
    reading.pga = gsr_sensor_get_pga_index(g_gsr);

    const int index = g_test.index;
    BioMapCue cue = BioMapCueCount;
    switch(resistor_test_tick(&g_test, &reading, now, &cue)) {
    case ResistorTestTickOn:
        break;
    case ResistorTestTickStarted:
        Serial.printf("[Resistor test] %s: started by itself\n", resistor_test_values[index].name);
        play_cue(cue);
        g_last_tick_ms = millis();
        break;
    case ResistorTestTickBias: {
        bool done = gsr_sensor_run_bias_check(g_gsr, GSR_BIAS_CHECK_TIMEOUT_MS);
        resistor_test_bias(&g_test, done ? gsr_sensor_get_bias_measured_volts(g_gsr) : NAN);
        g_last_tick_ms = millis();  // it took a few ticks' time: no catching up
        break;
    }
    case ResistorTestTickFinished:
        log_result(g_test.latest, index);
        play_cue(cue);
        g_last_tick_ms = millis();
        break;
    }
    return true;
}

// ── Keys ────────────────────────────────────────────────────────────────

static bool save(void) {
    // As they were in the last second of the test.
    g_info.reads_per_s = gsr_sensor_get_worker_hz(g_gsr);
    g_info.reads_ok_pct = gsr_sensor_get_success_rate(g_gsr);
    char* text = static_cast<char*>(malloc(RESISTOR_TEST_TEXT_MAX));
    if(!text) return false;
    int len = resistor_test_text(&g_test, &g_info, text, RESISTOR_TEST_TEXT_MAX);
    bool ok = len > 0 && resistor_test_save(SD_BIOMAP_DIR, g_info.own_name, text, (size_t)len, g_file_name);
    free(text);
    return ok;
}

ResistorTestScreenKey resistor_test_cardputer_key(SessionKey key) {
    if(g_problem) {
        if(key != SessionKeyOk && key != SessionKeyBack) return ResistorTestScreenKey::Ignored;
        play_cue(BioMapCueBack);
        return ResistorTestScreenKey::Closed;
    }
    BioMapCue cue = BioMapCueCount;
    ResistorTestKeyResult result = resistor_test_key(&g_test, key, &cue);
    switch(result) {
    case ResistorTestKeyIgnored:
        return ResistorTestScreenKey::Ignored;
    case ResistorTestKeyHandled:
        g_save_failed = false;  // moved on: no longer what the screen should say
        break;
    case ResistorTestKeySave:
        g_save_failed = !save();
        if(g_save_failed) {
            Serial.println("[Resistor test] could not save the file");
            cue = BioMapCueError;
        } else {
            Serial.printf("[Resistor test] saved %s\n", g_file_name);
            resistor_test_saved(&g_test);
            cue = BioMapCueConfirm;
        }
        break;
    case ResistorTestKeyLeave:
        stop_sensor();
        break;
    }
    play_cue(cue);
    g_last_tick_ms = millis();
    return result == ResistorTestKeyLeave ? ResistorTestScreenKey::Closed : ResistorTestScreenKey::Handled;
}

// ── Drawing ─────────────────────────────────────────────────────────────

static const char* const TITLE = "Resistor Test";
static const int LINE_1 = 30;
static const int LINE_2 = 52;
static const int LINE_3 = 74;
static const int LINE_4 = 96;

static void draw_line(M5Canvas& canvas, int y, uint16_t col, const char* text) {
    canvas.setTextColor(col);
    canvas.drawString(text, 8, y);
}

static void draw_result(M5Canvas& canvas, int y, int index) {
    const ResistorTestResult* r = &g_test.results[index];
    char buf[64];
    int len = snprintf(buf, sizeof(buf), "%s read %.1f nS", resistor_test_values[index].name,
                       (double)r->reading_ns);
    if(!resistor_test_no_resistor(index)) {
        snprintf(buf + len, sizeof(buf) - (size_t)len, " (%+.2f%%)",
                 (double)resistor_test_error_pct(r, index));
    }
    draw_line(canvas, y, r->doubt == ResistorDoubtNone ? TFT_GREEN : TFT_ORANGE, buf);
}

static void draw_choose(M5Canvas& canvas) {
    const int i = g_test.index;
    char buf[64];
    if(i == RESISTOR_TEST_OPEN) {
        snprintf(buf, sizeof(buf), "Unplug the leads, press Enter");
    } else if(i == RESISTOR_TEST_LEADS) {
        snprintf(buf, sizeof(buf), "Leads in, no resistor: Enter");
    } else if(resistor_test_starts_itself(&g_test)) {
        snprintf(buf, sizeof(buf), "Connect %s: starts by itself", resistor_test_values[i].name);
    } else {
        snprintf(buf, sizeof(buf), "Connect %s, then press Enter", resistor_test_values[i].name);
    }
    draw_line(canvas, LINE_1, TFT_YELLOW, buf);
    const bool right = resistor_test_looks_right(&g_test);
    snprintf(buf, sizeof(buf), "Reading now: %.*f nS%s", resistor_test_no_resistor(i) ? 1 : 0,
             (double)g_test.live_ns, right ? " - let go" : "");
    draw_line(canvas, LINE_2, right ? TFT_GREEN : TFT_WHITE, buf);
    // This one's own result after going back to it, or else the one before.
    if(g_test.results[i].done) {
        draw_result(canvas, LINE_3, i);
    } else if(i > 0 && g_test.results[i - 1].done) {
        draw_result(canvas, LINE_3, i - 1);
    }
    ui_draw_footer(canvas, "Enter: Measure   , /: Pick   Esc: End");
}

static void draw_measuring(M5Canvas& canvas) {
    char buf[64];
    snprintf(buf, sizeof(buf), "Measuring %s...", resistor_test_values[g_test.index].name);
    draw_line(canvas, 28, TFT_CYAN, buf);
    draw_line(canvas, 48, TFT_LIGHTGREY, "Don't touch anything");
    uint32_t left = resistor_test_seconds_left(&g_test);
    snprintf(buf, sizeof(buf), "%lus left   (%.*f nS)", (unsigned long)left,
             resistor_test_no_resistor(g_test.index) ? 1 : 0, (double)g_test.live_ns);
    draw_line(canvas, 68, TFT_WHITE, buf);
    ui_draw_progress_bar(canvas, 92, (int)g_test.ticks, RESISTOR_TEST_TICKS);
    ui_draw_footer(canvas, "Esc: Stop");
}

static void draw_check(M5Canvas& canvas) {
    const int i = g_test.index;
    const ResistorTestResult* r = &g_test.latest;
    char buf[64];
    snprintf(buf, sizeof(buf), "%s read %.1f nS", resistor_test_values[i].name, (double)r->reading_ns);
    draw_line(canvas, LINE_1, TFT_RED, buf);
    if(resistor_test_no_resistor(i)) {
        snprintf(buf, sizeof(buf), "Expected 0 nS");
    } else {
        snprintf(buf, sizeof(buf), "Expected %.0f nS (%+.1f%%)", (double)resistor_test_expected_ns(i),
                 (double)resistor_test_error_pct(r, i));
    }
    draw_line(canvas, LINE_2, TFT_WHITE, buf);
    switch(r->doubt) {
    case ResistorDoubtUnsteady:
        snprintf(buf, sizeof(buf), "Unsteady: moving by %.1f nS", (double)r->noise_ns);
        break;
    case ResistorDoubtSensor:
        snprintf(buf, sizeof(buf), "The sensor had a fault");
        break;
    default:
        snprintf(buf, sizeof(buf), resistor_test_no_resistor(i) ? "Is something still connected?"
                                                                : "Wrong resistor or loose wire?");
        break;
    }
    draw_line(canvas, LINE_3, TFT_YELLOW, buf);
    ui_draw_footer(canvas, "Enter: Try again   /: Keep it");
}

// The furthest out of the resistors from `first` to `last`.
static void draw_worst(M5Canvas& canvas, int y, int first, int last, bool in_pct) {
    int worst = resistor_test_worst(&g_test, first, last, in_pct);
    if(worst < 0) return;
    const ResistorTestResult* r = &g_test.results[worst];
    char error[20];
    if(in_pct) {
        snprintf(error, sizeof(error), "%+.2f%%", (double)resistor_test_error_pct(r, worst));
    } else {
        snprintf(error, sizeof(error), "%+.1f nS", (double)resistor_test_error_ns(r, worst));
    }
    char buf[64];
    snprintf(buf, sizeof(buf), "%s to %s: worst %s (%s)", resistor_test_values[first].name,
             resistor_test_values[last].name, error, resistor_test_values[worst].name);
    draw_line(canvas, y, TFT_WHITE, buf);
}

// What it read with nothing plugged in, and with only the leads.
static void draw_no_resistor(M5Canvas& canvas, int y) {
    char buf[64] = "";
    size_t len = 0;
    for(int i : {RESISTOR_TEST_OPEN, RESISTOR_TEST_LEADS}) {
        const ResistorTestResult* r = &g_test.results[i];
        if(!r->done) continue;
        len += (size_t)snprintf(buf + len, sizeof(buf) - len, "%s%s %+.1f nS", len ? ", " : "",
                                resistor_test_values[i].name, (double)r->reading_ns);
    }
    draw_line(canvas, y, TFT_WHITE, buf);
}

static void draw_end(M5Canvas& canvas) {
    char buf[64];
    if(g_save_failed) {
        draw_line(canvas, LINE_1, TFT_RED, "Couldn't save to the SD card");
    } else {
        snprintf(buf, sizeof(buf), "%d of %d measured", resistor_test_count(&g_test), RESISTOR_TEST_POINTS);
        draw_line(canvas, LINE_1, TFT_GREEN, buf);
    }
    draw_worst(canvas, LINE_2, RESISTOR_TEST_FIRST_PCT, RESISTOR_TEST_LAST_PCT, true);
    draw_worst(canvas, LINE_3, RESISTOR_TEST_LAST_PCT + 1, RESISTOR_TEST_POINTS - 1, false);
    draw_no_resistor(canvas, LINE_4);
    ui_draw_footer(canvas, g_save_failed ? "Enter: Try again   Esc: Discard"
                                         : "Enter: Save   ,: Go on   Esc: Discard");
}

static void draw_discard(M5Canvas& canvas) {
    char buf[64];
    snprintf(buf, sizeof(buf), "Throw away %d results?", resistor_test_count(&g_test));
    draw_line(canvas, LINE_1, TFT_YELLOW, buf);
    draw_line(canvas, LINE_2, TFT_WHITE, "They haven't been saved.");
    ui_draw_footer(canvas, "Enter: Throw away   Esc: Keep them");
}

static void draw_saved(M5Canvas& canvas) {
    draw_line(canvas, LINE_1, TFT_GREEN, "Saved as:");
    draw_line(canvas, LINE_2, TFT_WHITE, g_file_name);
    draw_line(canvas, LINE_3, UI_COL_MUTED, "Download it with Wi-Fi Files");
    ui_draw_footer(canvas, "Enter / Esc: Back");
}

void resistor_test_cardputer_draw(M5Canvas& canvas) {
    if(g_problem) {
        ui_draw_header(canvas, TITLE, "Can't start", TFT_RED);
        draw_line(canvas, LINE_1, TFT_RED, g_problem);
        ui_draw_footer(canvas, "Enter / Esc: Back");
        return;
    }
    char badge[16];
    snprintf(badge, sizeof(badge), "%d/%d", g_test.index + 1, RESISTOR_TEST_POINTS);
    bool one_resistor = resistor_test_reading(&g_test) || g_test.step == ResistorTestCheck;
    ui_draw_header(canvas, TITLE, one_resistor ? badge : nullptr, TFT_CYAN);
    switch(g_test.step) {
    case ResistorTestChoose:    draw_choose(canvas);    break;
    case ResistorTestMeasuring: draw_measuring(canvas); break;
    case ResistorTestCheck:     draw_check(canvas);     break;
    case ResistorTestEnd:       draw_end(canvas);       break;
    case ResistorTestDiscard:   draw_discard(canvas);   break;
    case ResistorTestSaved:     draw_saved(canvas);     break;
    }
}
