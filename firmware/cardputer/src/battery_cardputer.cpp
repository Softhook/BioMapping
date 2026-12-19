#include "battery_cardputer.h"

#include <Preferences.h>
#include <esp_system.h>
#include <math.h>
#include <stdio.h>

#include "backlight_cardputer.h"
#include "battery_icon.h"
#include "battery_log_cardputer.h"
#include "battery_rules.h"
#include "cpu_cardputer.h"
#include "keys.h"
#include "load_test.h"

// ── When tests run ──────────────────────────────────────────────────────
static const uint32_t CYCLE_MS = 10000;      // once settled, a test every 10 s
static const uint32_t FAST_CYCLE_MS = 1500;  // while checking, one every 1.5 s
// Between tests, a quick reading this often. If it has moved
// BATTERY_STEP_MV from the last counted test, something changed (switch,
// cable), so a test runs now.
static const uint32_t WATCH_MS = 500;
// A quick reading that moved, then a whole test that didn't: the reading is
// jumpy (with the switch off, some USB ports give a jumpy 4.28 V). Quick
// readings rest this long; the 10 s tests still catch any real change.
static const uint32_t WATCH_PAUSE_MS = 60000;
// The level for the percentage, and the one saved when a recording stops:
// the mean of this many readings 1 ms apart. Straight after a recording the
// card has only just written its last block, and a short reading could
// catch that; a longer one also halves the noise of the 32 ms quick reading.
static const int LEVEL_READINGS = 128;

// ── Screen ──────────────────────────────────────────────────────────────
static const uint32_t START_VIEW_MS = 3000;      // the start-up view, once the first answer is in
static const uint32_t START_VIEW_MAX_MS = 8000;  // ...but never longer than this
static const uint32_t START_VIEW_FRAME_MS = BATTERY_ICON_FRAME_MS / 2;
// The menu left alone: the screen goes off after Options > Screen Timeout
// (default 20 s) with a settled battery answer, after at least 60 s when
// it isn't sure, and stays on while checking, once it has seen the switch
// go off, or when Screen Timeout is OFF (screen_timeout_menu_off_ms()).
static const uint32_t REDRAW_MS = 1000;  // the clock and the battery on the menu

// ── The chip's own memory ───────────────────────────────────────────────
// The level last seen with the switch on (on battery, charging or full),
// kept across power-offs. Forgotten after a start-up by USB (a flash):
// another firmware may have run and charged the battery since, and a stale
// low level would make it say "Turn on" with the switch on. Battery Log and
// Screen Timeout are kept here too: they belong to this Cardputer, not to
// the SD card.
static const char* const NVS_SPACE = "battlog";
static const char* const NVS_LAST_MV = "last_mv";
static const char* const NVS_LOG = "log";
static const char* const NVS_SCREEN_TIMEOUT = "scr_to";

// ── State ───────────────────────────────────────────────────────────────
static BatteryRules g_rules;
static ScreenTimeout g_screen_timeout = ScreenTimeout20s;
static float g_level_mv = NAN;  // the last counted test's level, kept across breaks

static uint32_t g_tests = 0;  // tests that ran to the end
static uint32_t g_test_due_from_ms = 0;  // the next test is due a period after this
static uint32_t g_last_watch_ms = 0;
static bool g_watch_paused = false;
static uint32_t g_watch_paused_ms = 0;
static bool g_on_menu = true;       // tests were allowed on the last poll
static bool g_after_break = false;  // no test has run to the end since the menu came back

static uint32_t g_screen_since = 0;  // the last key, or the screen coming back on
static bool g_was_dark = false;
static uint32_t g_last_draw_ms = 0;

// The start-up view's keys.
static bool g_skip = false;
static bool g_prev_pressed = false;

static void (*g_menu_idle)(void) = nullptr;

// ── The chip's own memory ───────────────────────────────────────────────

struct NvsPrefs {
    Preferences prefs;
    bool open = false;
    NvsPrefs() { open = prefs.begin(NVS_SPACE, false); }
    ~NvsPrefs() { if(open) prefs.end(); }
};

static void save_last_mv(int mv) {
    NvsPrefs nvs;
    if(nvs.open) nvs.prefs.putInt(NVS_LAST_MV, mv);
}

// ── Testing ─────────────────────────────────────────────────────────────

enum TestResult {
    TestStopped,  // a key stopped it: thrown away
    TestDone,
    TestMoved,  // done, and the reading moved BATTERY_STEP_MV since the last counted test
};

static BatteryShow current_show(void) {
    return battery_show_for(g_rules.verdict, g_rules.low);
}

static uint32_t test_period_ms(void) {
    return battery_rules_wants_fast(&g_rules) ? FAST_CYCLE_MS : CYCLE_MS;
}

static void wake_screen(void) {
    backlight_cardputer_set_menu_off(false);
    g_screen_since = millis();
}

// What the next test is for, in the log.
static const char* next_why(void) {
    if(g_tests == 0) return "start";
    if(g_after_break) return "break";
    return battery_rules_wants_fast(&g_rules) ? "fast" : "timer";
}

// Runs one test at 240 MHz and decides again.
static TestResult run_test(uint32_t now, bool (*idle)(void), const char* why) {
    M5Cardputer.Display.waitDisplay();  // the screen's own current, finished before the test
    cpu_cardputer_battery_test(true);
    BatteryTest t = {};
    bool whole = load_test_run(&t, idle);
    cpu_cardputer_battery_test(false);
    if(!whole) return TestStopped;
    t.start_ms = now;
    t.screen_on = !backlight_cardputer_dark();
    BatteryVerdict was = g_rules.verdict;
    BatteryUpdate u = battery_rules_update(&g_rules, &t);
    g_tests++;
    if(u.used) g_level_mv = t.level_mv;
    if(u.save) save_last_mv(u.save_mv);
    if(u.wake) wake_screen();
    if(g_rules.verdict != was) {
        Serial.printf("[Battery] %s: %.0f mV, dip %.1f mV\n", battery_verdict_name(g_rules.verdict),
                      (double)t.level_mv, (double)t.dip_mv);
    }
    battery_log_write(g_tests, g_rules, t, u.used, why);
    return u.moved ? TestMoved : TestDone;
}

// On the menu: the main loop's own work, and stop for any key.
static bool menu_test_idle(void) {
    if(g_menu_idle) g_menu_idle();
    return keys_waiting();
}

// The level for the percentage from a reading of LEVEL_READINGS ms, when
// the switch is known to be on (with it off and USB in, the reading is the
// charger's, not the battery's). After a walk or a Live Stream the last
// test's level is an hour or more old, and Wi-Fi Files shows the percentage
// at once, often before a test has run. Returns the reading, or -1 if not
// taken.
static int refresh_level(void) {
    if(g_rules.off != BatteryOffNone || !g_rules.switch_on_known) return -1;
    float mv = load_test_level(LEVEL_READINGS);
    g_level_mv = mv;
    return (int)lroundf(mv);
}

// A quick reading between tests: has it moved from the last counted test?
static bool quick_reading_moved(void) {
    if(isnan(g_rules.prev_level)) return false;
    return fabsf(load_test_quick_level() - g_rules.prev_level) >= BATTERY_STEP_MV;
}

// How long the screen stays on once the menu is left alone; 0 = stays on.
static uint32_t off_after_ms(void) {
    return screen_timeout_menu_off_ms(g_screen_timeout, g_rules.verdict, g_rules.off);
}

// ── Start-up ────────────────────────────────────────────────────────────

void battery_cardputer_begin(void) {
    load_test_begin();
    int boot_last_mv = -1;
    bool boot_forgot = false;
    bool logging = false;
    {
        NvsPrefs nvs;
        if(nvs.open) {
            boot_last_mv = nvs.prefs.getInt(NVS_LAST_MV, -1);
            // Started by USB: just flashed (see NVS_SPACE). Removed, not just
            // ignored, so a power-off before the next save doesn't bring it back.
            boot_forgot = boot_last_mv > 0 && esp_reset_reason() == ESP_RST_USB;
            if(boot_forgot) nvs.prefs.remove(NVS_LAST_MV);
            logging = nvs.prefs.getBool(NVS_LOG, false);
            uint8_t saved_to = nvs.prefs.getUChar(NVS_SCREEN_TIMEOUT, (uint8_t)ScreenTimeout20s);
            if(saved_to < (uint8_t)ScreenTimeoutCount) {
                g_screen_timeout = (ScreenTimeout)saved_to;
            }
        }
    }
    battery_rules_init(&g_rules, boot_forgot ? -1 : boot_last_mv);
    BatteryLogTiming timing = {CYCLE_MS, FAST_CYCLE_MS, WATCH_PAUSE_MS};
    battery_log_begin(logging, boot_last_mv, boot_forgot, timing);
    // The first test is due at once.
    g_test_due_from_ms = millis() - FAST_CYCLE_MS;
    Serial.printf("[Battery] last level %d mV%s, Battery Log %s, Screen Timeout %s\n", boot_last_mv,
                  boot_forgot ? " (forgotten: started by USB)" : "", logging ? "on" : "off",
                  screen_timeout_label(g_screen_timeout));
}

// Any key on the keyboard, or G0, ends the start-up view. A key already
// down when it starts doesn't: it needs a fresh press.
static void poll_start_keys(void) {
    if(keys_poll_fresh_press(&g_prev_pressed)) g_skip = true;
}

static bool start_view_idle(void) {
    poll_start_keys();
    return g_skip;
}

static void draw_start_view(M5Canvas& canvas, uint32_t now) {
    canvas.fillSprite(TFT_BLACK);
    battery_icon_flash(canvas, current_show(), battery_cardputer_pct(), now);
    canvas.pushSprite(0, 0);
}

void battery_cardputer_start_view(M5Canvas& canvas) {
    const uint32_t t0 = millis();
    g_test_due_from_ms = t0 - FAST_CYCLE_MS;  // first test is due at once
    bool has_answer = false;
    uint32_t first_answer_ms = 0;
    uint32_t last_frame_ms = t0;
    g_skip = false;
    keys_update();
    g_prev_pressed = keys_is_pressed();
    draw_start_view(canvas, t0);
    // Tests go on while checking; once an answer is in, just hold and
    // animate the view without blocking it for another 1.2 s test.
    for(;;) {
        uint32_t now = millis();
        if(!g_skip && g_rules.verdict == BatteryChecking &&
           now - g_test_due_from_ms >= test_period_ms()) {
            g_test_due_from_ms = now;
            run_test(now, start_view_idle, next_why());
            now = millis();
            last_frame_ms = now - START_VIEW_FRAME_MS;  // show the answer at once
        }
        if(g_rules.verdict != BatteryChecking && !has_answer) {
            has_answer = true;
            first_answer_ms = now;
        }
        poll_start_keys();
        if(g_skip || (has_answer && now - first_answer_ms >= START_VIEW_MS) ||
           now - t0 >= START_VIEW_MAX_MS) {
            break;
        }
        if(now - last_frame_ms >= START_VIEW_FRAME_MS) {
            last_frame_ms = now;
            draw_start_view(canvas, now);
        }
        delay(10);
    }
    keys_drain_skip(g_skip);
    g_on_menu = true;
    uint32_t done_ms = millis();
    g_screen_since = done_ms;
    g_last_draw_ms = done_ms;
    g_last_watch_ms = done_ms;
}

// ── The main loop ───────────────────────────────────────────────────────

bool battery_cardputer_poll(bool on_menu, bool can_test, void (*idle)(void)) {
    uint32_t now = millis();
    bool dark = backlight_cardputer_dark();
    if(g_was_dark && !dark) g_screen_since = now;  // face up again, or woken
    g_was_dark = dark;

    if(!on_menu) {
        if(g_on_menu) battery_log_close();
        g_on_menu = false;
        backlight_cardputer_set_menu_off(false);
        return false;
    }
    bool redraw = false;
    if(!g_on_menu) {
        // Back from something else: start again, as at power-on (see
        // BATTERY_RISE_HOLD_MS). The first test waits a moment, as keys
        // often follow; the percentage is brought up to date now.
        g_on_menu = true;
        refresh_level();
        battery_rules_restart(&g_rules, now, BATTERY_RISE_HOLD_MS);
        g_after_break = true;
        g_test_due_from_ms = now;
        g_watch_paused = false;
        g_screen_since = now;
        redraw = true;
    }

    // A test when one is due (and no redraw/wake transition is pending);
    // between tests, a quick reading.
    if(g_watch_paused && now - g_watch_paused_ms >= WATCH_PAUSE_MS) g_watch_paused = false;
    const char* why = nullptr;
    bool from_watch = false;
    if(can_test) {
        if(now - g_test_due_from_ms >= test_period_ms()) {
            why = next_why();
        } else if(!g_watch_paused && now - g_last_watch_ms >= WATCH_MS) {
            g_last_watch_ms = now;
            from_watch = quick_reading_moved();
            if(from_watch) why = "step";
        }
    }
    if(why) {
        g_test_due_from_ms = now;
        g_menu_idle = idle;
        TestResult r = run_test(now, menu_test_idle, why);
        g_menu_idle = nullptr;
        if(r != TestStopped) {
            g_after_break = false;
            redraw = true;
        }
        if(from_watch && r == TestDone) {
            g_watch_paused = true;
            g_watch_paused_ms = millis();
        }
        now = millis();
    }

    // The menu left alone: the screen goes off.
    uint32_t off = off_after_ms();
    if(!dark && off && now - g_screen_since >= off) backlight_cardputer_set_menu_off(true);

    // Often enough for the charging picture to move; otherwise once a second.
    uint32_t every = battery_show_animates(current_show()) ? BATTERY_ICON_FRAME_MS / 2 : REDRAW_MS;
    if(!dark && now - g_last_draw_ms >= every) {
        g_last_draw_ms = now;
        redraw = true;
    }
    return redraw;
}

bool battery_cardputer_sleep_due(uint32_t may_sleep_since_ms) {
    uint32_t now = millis();
    uint32_t idle = now - g_screen_since;
    if(now - may_sleep_since_ms < idle) idle = now - may_sleep_since_ms;
    return battery_rules_sleep_due(&g_rules, idle, battery_cardputer_on_usb(), battery_log_enabled());
}

bool battery_cardputer_key(void) {
    g_screen_since = millis();
    battery_rules_forget_direction(&g_rules);
    bool was_dark = backlight_cardputer_dark() || backlight_cardputer_menu_off();
    if(!was_dark) return false;
    backlight_cardputer_set_menu_off(false);
    return true;
}

void battery_cardputer_recording_ended(void) {
    int mv = refresh_level();
    if(mv < 0) return;
    g_rules.last_battery_mv = mv;
    save_last_mv(mv);
    Serial.printf("[Battery] level remembered: %d mV\n", mv);
}

// ── What it shows ───────────────────────────────────────────────────────

int battery_cardputer_draw_header(M5Canvas& canvas, int y_mid, bool large) {
    return battery_icon_header(canvas, current_show(), battery_cardputer_pct(), y_mid, millis(), large);
}

int battery_cardputer_pct(void) {
    if(g_rules.verdict == BatterySwitchOff) return -1;
    return battery_pct(g_level_mv);
}

bool battery_cardputer_low_for_recording(void) {
    bool on_usb = battery_cardputer_on_usb();
    float mv = g_level_mv;
    // No level yet (a key skipped the start-up check): a plain reading, no
    // load. Not kept as the level: with the switch off it is the charger's.
    if(isnan(mv) && !on_usb) mv = load_test_level(LEVEL_READINGS);
    return battery_rules_low_for_recording(&g_rules, mv, on_usb);
}

bool battery_cardputer_on_usb(void) {
    return Serial.isPlugged() || g_rules.power == BatteryPowerUsb;
}

const char* battery_cardputer_state_name(void) {
    return battery_verdict_name(g_rules.verdict);
}

float battery_cardputer_level_mv(void) {
    return g_level_mv;
}

bool battery_cardputer_logging(void) {
    return battery_log_enabled();
}

void battery_cardputer_set_logging(bool on) {
    battery_log_set_enabled(on);
    {
        NvsPrefs nvs;
        if(nvs.open) nvs.prefs.putBool(NVS_LOG, on);
    }
    Serial.printf("[Battery] Battery Log %s\n", on ? "on" : "off");
}

ScreenTimeout battery_cardputer_screen_timeout(void) {
    return g_screen_timeout;
}

void battery_cardputer_set_screen_timeout(ScreenTimeout timeout) {
    if((int)timeout < 0 || timeout >= ScreenTimeoutCount) timeout = ScreenTimeout20s;
    g_screen_timeout = timeout;
    if(timeout == ScreenTimeoutOff) backlight_cardputer_set_menu_off(false);
    {
        NvsPrefs nvs;
        if(nvs.open) nvs.prefs.putUChar(NVS_SCREEN_TIMEOUT, (uint8_t)timeout);
    }
    Serial.printf("[Battery] Screen Timeout %s\n", screen_timeout_label(timeout));
}
