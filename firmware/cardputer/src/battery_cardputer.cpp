#include "battery_cardputer.h"

#include <Preferences.h>
#include <dirent.h>
#include <errno.h>
#include <esp_mac.h>
#include <esp_system.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "backlight_cardputer.h"
#include "battery_icon.h"
#include "battery_rules.h"
#include "clock_cardputer.h"
#include "cpu_cardputer.h"
#include "device_cardputer.h"
#include "keys.h"
#include "load_test.h"
#include "sd_cardputer.h"

// ── When tests run (as in the battery logger) ───────────────────────────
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
// The menu left alone: the screen goes off after this long with an answer
// that needs nothing doing (on battery, charging, full), after
// UNSURE_OFF_MS when it isn't sure ("full", which may be the switch off, and
// "Turn on" from an old reading), and stays on while checking or once it
// has seen the switch go off.
static const uint32_t CALM_OFF_MS = 20000;
static const uint32_t UNSURE_OFF_MS = 60000;
static const uint32_t REDRAW_MS = 1000;  // the clock and the battery on the menu

// ── The chip's own memory ───────────────────────────────────────────────
// The level last seen with the switch on (on battery, charging or full),
// kept across power-offs. The battery logger uses the same place.
// Forgotten after a start-up by USB (a flash): another firmware may have
// run and charged the battery since, and a stale low level would make it
// say "Turn on" with the switch on. Battery Log's setting is kept here too:
// it belongs to this Cardputer, not to the SD card.
static const char* const NVS_SPACE = "battlog";
static const char* const NVS_LAST_MV = "last_mv";
static const char* const NVS_LOG = "log";

// ── State ───────────────────────────────────────────────────────────────
static BatteryRules g_rules;
static float g_level_mv = NAN;  // the last counted test's level, kept across breaks
static int g_boot_last_mv = -1;     // as found at start-up, for the log
static bool g_boot_forgot = false;  // ...and forgotten, as it started by USB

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
static bool (*g_splash_frame)(void) = nullptr;

// Battery Log.
static bool g_logging = false;
static int g_fd = -1;
static char g_log_name[32] = "";  // the file this power-on writes to, "" before the first row
static bool g_log_failed = false;  // couldn't make a file; tried again when switched off and on
static uint32_t g_write_errors = 0;  // reported on the first

// ── The chip's own memory ───────────────────────────────────────────────

static void save_last_mv(int mv) {
    Preferences p;
    if(!p.begin(NVS_SPACE, false)) return;
    p.putInt(NVS_LAST_MV, mv);
    p.end();
}

// ── Battery Log ─────────────────────────────────────────────────────────

static const char* reset_text(esp_reset_reason_t r) {
    switch(r) {
    case ESP_RST_POWERON: return "power on";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "BROWNOUT";
    case ESP_RST_USB: return "USB";
    default: return "other";
    }
}

// Writes a whole line and saves the file at once, so a flat battery loses
// nothing that was written.
static void log_text(const char* text) {
    if(g_fd < 0) return;
    size_t len = strlen(text);
    if(sd_write_all(g_fd, text, len) == len && fsync(g_fd) == 0) return;
    if(g_write_errors++ == 0) Serial.printf("[Battery] Battery Log: writing to %s failed\n", g_log_name);
}

// One more than the highest battery_NNNN file there, from either firmware.
static unsigned next_log_number(void) {
    unsigned top = 0;
    DIR* d = opendir(SD_BIOMAP_DIR);
    if(!d) return 1;
    while(struct dirent* e = readdir(d)) {
        unsigned n = 0;
        if(sscanf(e->d_name, "battery_%u", &n) == 1 && n > top) top = n;
    }
    closedir(d);
    return top + 1;
}

static const char LOG_COLUMNS[] =
    "cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,top_mv,usb_link,screen,used,verdict,readings\n";

struct LogHeaderText {
    char rules[1100];
    char head[3600];
};

// The header's text is built in memory borrowed for the moment, not on the
// stack: the first header is often written during the start-up animation,
// whose own state already sits on setup()'s 8 KB stack.
static void write_log_header(void) {
    LogHeaderText* text = static_cast<LogHeaderText*>(malloc(sizeof(LogHeaderText)));
    if(!text) {
        Serial.println("[Battery] Battery Log: no memory for the file's notes; column names only");
        log_text(LOG_COLUMNS);
        return;
    }
    uint8_t m[6] = {0};
    esp_read_mac(m, ESP_MAC_WIFI_STA);
    char last[16];
    if(g_boot_last_mv > 0) snprintf(last, sizeof(last), "%d", g_boot_last_mv);
    else snprintf(last, sizeof(last), "none");
    char clock[64];
    if(clock_cardputer_is_set()) {
        SessionDateTime now;
        clock_cardputer_now(&now);
        snprintf(clock, sizeof(clock), "at ms=%lu the clock read %04u-%02u-%02u %02u:%02u:%02u (local)",
                 (unsigned long)millis(), now.year, now.month, now.day, now.hour, now.minute, now.second);
    } else {
        snprintf(clock, sizeof(clock), "not set yet when this file began");
    }
    battery_rules_describe(text->rules, sizeof(text->rules));
    int len = snprintf(text->head, sizeof(text->head),
             "# Battery test log\n"
             "# Firmware:%s (Battery Log)\n"
             "# HardwareAddress:%02X:%02X:%02X:%02X:%02X:%02X\n"
             "# Start:reset=%s,last_battery_mv=%s,forgotten=%d\n"
             "# forgotten = 1: started by USB (a flash), so last_battery_mv isn't used: another firmware may "
             "have run since\n"
             "# Clock:ms counts from power-on; %s\n"
             "# Cycle:one test, the load (IR LED and one core busy) off %lu ms then on %lu ms, %d times, reading "
             "every 1 ms from %lu ms into each half, at 240 MHz; during the start-up animation once its chime "
             "has rung out (its frames are drawn inside the test), then only on the menu screens; every %lu ms once "
             "settled, every %lu ms while checking, and at once when a quick reading between tests has moved "
             "%.0f mV; when the test then finds no such move, quick readings rest %lu s; a key stops a test "
             "and it isn't written; back on the menu after anything else the check starts again, and a rising "
             "reading doesn't count for %lu min\n"
             "# why = what started the test: splash (during the start-up animation), start, timer, fast "
             "(checking), step (the reading moved) or break (the first test back on the menu)\n"
             "# batt_mv = battery reading (G10, the charger's side of the power switch), mean of the load-off "
             "readings\n"
             "# dip_mv = how far the reading fell under the load; big when the battery feeds the Cardputer, "
             "small on USB power\n"
             "# spread_mv = how far apart the load-off readings of the test's first and second half were; "
             "used = 1 if the test counted (spread under %.0f, at least %lu readings in every half, and the "
             "screen didn't turn on or off during it)\n"
             "# slope_mv_min = direction of batt_mv over up to %lu s of counted tests, blank until it covers "
             "%lu s; emptied when the screen turns on or off, or a key is pressed\n"
             "# top_mv = highest level of this charge (middle of the last %d counted levels), followed on USB "
             "power with the switch on from %.0f mV; blank otherwise\n"
             "# Rules:%s\n"
             "# usb_link = 1 while a computer is talking to it over USB (a wall plug gives 0)\n"
             "# screen = 1 if the screen was on during the test\n"
             "# readings = the fewest readings any half of the test got: about 80 when nothing else runs, fewer "
             "when the work done between readings (the animation's frames) takes the time\n"
             "%s",
             CARDPUTER_FIRMWARE_TEXT, m[0], m[1], m[2], m[3], m[4], m[5], reset_text(esp_reset_reason()),
             last, g_boot_forgot ? 1 : 0, clock, (unsigned long)LOAD_TEST_HALF_MS,
             (unsigned long)LOAD_TEST_HALF_MS, LOAD_TEST_REPS, (unsigned long)LOAD_TEST_SKIP_MS,
             (unsigned long)CYCLE_MS, (unsigned long)FAST_CYCLE_MS, (double)BATTERY_STEP_MV,
             (unsigned long)(WATCH_PAUSE_MS / 1000), (unsigned long)(BATTERY_RISE_HOLD_MS / 60000),
             (double)BATTERY_SPREAD_MV, (unsigned long)LOAD_TEST_MIN_READINGS,
             (unsigned long)(BATTERY_SLOPE_WINDOW_MS / 1000),
             (unsigned long)(BATTERY_SLOPE_SPAN_MS / 1000), BATTERY_KEEP, (double)BATTERY_FULL_MV,
             text->rules, LOG_COLUMNS);
    if(len >= (int)sizeof(text->head)) Serial.println("[Battery] Battery Log: the file's notes were cut short");
    log_text(text->head);
    free(text);
}

// The file is open only while the menu shows: Wi-Fi Files can delete
// files, and a recording has the card to itself. Back on the menu it
// carries on in the same file, or starts a new one if that has gone.
static bool log_open(void) {
    if(g_fd >= 0) return true;
    if(g_log_failed || !sd_card_mount()) return false;
    char path[64];
    if(g_log_name[0]) {
        snprintf(path, sizeof(path), "%s/%s", SD_BIOMAP_DIR, g_log_name);
        g_fd = open(path, O_WRONLY | O_APPEND);
        if(g_fd >= 0) return true;
    }
    // O_EXCL never overwrites a file; a clash moves to the next number.
    unsigned n = next_log_number();
    for(int tries = 0; tries < 10 && g_fd < 0; tries++, n++) {
        snprintf(g_log_name, sizeof(g_log_name), "battery_%04u.csv", n);
        snprintf(path, sizeof(path), "%s/%s", SD_BIOMAP_DIR, g_log_name);
        g_fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666);
        if(g_fd < 0 && errno != EEXIST) break;
    }
    if(g_fd < 0) {
        g_log_name[0] = '\0';
        g_log_failed = true;
        Serial.println("[Battery] Battery Log: could not make a file on the card");
        return false;
    }
    Serial.printf("[Battery] Battery Log: writing to %s\n", g_log_name);
    write_log_header();
    return true;
}

static void log_close(void) {
    if(g_fd < 0) return;
    close(g_fd);
    g_fd = -1;
}

static void log_test(const BatteryTest& t, bool used, const char* why) {
    if(!g_logging || !log_open()) return;
    char slope[16] = "";
    if(!isnan(g_rules.slope)) snprintf(slope, sizeof(slope), "%.2f", (double)g_rules.slope);
    char top[16] = "";
    if(!isnan(g_rules.top)) snprintf(top, sizeof(top), "%.1f", (double)g_rules.top);
    char line[184];
    snprintf(line, sizeof(line), "%lu,%lu,%s,%.1f,%.2f,%.1f,%s,%s,%d,%d,%d,%s,%u\n", (unsigned long)g_tests,
             (unsigned long)t.start_ms, why, (double)t.level_mv, (double)t.dip_mv, (double)t.spread_mv, slope,
             top, Serial.isPlugged() ? 1 : 0, t.screen_on ? 1 : 0, used ? 1 : 0,
             battery_verdict_name(g_rules.verdict), (unsigned)t.readings);
    log_text(line);
    Serial.printf("[Battery] %s", line);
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
    log_test(t, u.used, why);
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
    switch(g_rules.verdict) {
    case BatteryOnBattery:
    case BatteryCharging:
    case BatteryFull:
        return CALM_OFF_MS;
    case BatteryFullOrOff:
        return UNSURE_OFF_MS;
    case BatterySwitchOff:  // stays on once it saw the switch go off
        return g_rules.off == BatteryOffOldReading ? UNSURE_OFF_MS : 0;
    case BatteryChecking:
        break;
    }
    return 0;
}

// ── Start-up ────────────────────────────────────────────────────────────

void battery_cardputer_begin(void) {
    load_test_begin();
    Preferences p;
    if(p.begin(NVS_SPACE, false)) {
        g_boot_last_mv = p.getInt(NVS_LAST_MV, -1);
        // Started by USB: just flashed (see NVS_SPACE). Removed, not just
        // ignored, so a power-off before the next save doesn't bring it back.
        g_boot_forgot = g_boot_last_mv > 0 && esp_reset_reason() == ESP_RST_USB;
        if(g_boot_forgot) p.remove(NVS_LAST_MV);
        g_logging = p.getBool(NVS_LOG, false);
        p.end();
    }
    battery_rules_init(&g_rules, g_boot_forgot ? -1 : g_boot_last_mv);
    // The first test is due at once.
    g_test_due_from_ms = millis() - FAST_CYCLE_MS;
    Serial.printf("[Battery] last level %d mV%s, Battery Log %s\n", g_boot_last_mv,
                  g_boot_forgot ? " (forgotten: started by USB)" : "", g_logging ? "on" : "off");
}

// While a test runs during the animation: its frames go on, and the test
// stops when it ends.
static bool splash_test_idle(void) {
    return g_splash_frame();
}

void battery_cardputer_during_splash(bool quiet, bool (*frame)(void)) {
    if(!quiet) return;
    uint32_t now = millis();
    uint32_t period = battery_rules_wants_fast(&g_rules) ? FAST_CYCLE_MS : CYCLE_MS;
    if(now - g_test_due_from_ms < period) return;
    uint32_t was_due_from = g_test_due_from_ms;
    g_test_due_from_ms = now;
    g_splash_frame = frame;
    // A test cut off by the animation ending doesn't use up its turn: the
    // battery view starts the next one at once.
    if(run_test(now, splash_test_idle, "splash") == TestStopped) g_test_due_from_ms = was_due_from;
    g_splash_frame = nullptr;
}

// Any key on the keyboard, or G0, ends the start-up view. A key already
// down when it starts doesn't: it needs a fresh press.
static void poll_start_keys(void) {
    M5Cardputer.update();
    bool pressed = M5Cardputer.Keyboard.isPressed();
    if((pressed && !g_prev_pressed) || M5Cardputer.BtnA.wasPressed()) g_skip = true;
    g_prev_pressed = pressed;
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
    // Drawing the animation may load the battery a little differently from
    // this view and the menu, shifting the reading: a direction across the
    // two could be that, not the battery.
    battery_rules_forget_direction(&g_rules);
    const uint32_t t0 = millis();
    uint32_t first_answer_ms = 0;
    uint32_t last_frame_ms = t0;
    g_skip = false;
    M5Cardputer.update();
    g_prev_pressed = M5Cardputer.Keyboard.isPressed();
    draw_start_view(canvas, t0);
    // Tests go on as during the animation: back to back until there is an
    // answer, which usually came during it.
    for(;;) {
        uint32_t now = millis();
        uint32_t period = battery_rules_wants_fast(&g_rules) ? FAST_CYCLE_MS : CYCLE_MS;
        if(!g_skip && now - g_test_due_from_ms >= period) {
            g_test_due_from_ms = now;
            run_test(now, start_view_idle, next_why());
            now = millis();
            last_frame_ms = now - START_VIEW_FRAME_MS;  // show the answer at once
        }
        if(g_rules.verdict != BatteryChecking && first_answer_ms == 0) first_answer_ms = now;
        poll_start_keys();
        if(g_skip || (first_answer_ms != 0 && now - first_answer_ms >= START_VIEW_MS) ||
           now - t0 >= START_VIEW_MAX_MS) {
            break;
        }
        if(now - last_frame_ms >= START_VIEW_FRAME_MS) {
            last_frame_ms = now;
            draw_start_view(canvas, now);
        }
        delay(10);
    }
    g_on_menu = true;
    g_screen_since = millis();
}

// ── The main loop ───────────────────────────────────────────────────────

bool battery_cardputer_poll(bool on_menu, void (*idle)(void)) {
    uint32_t now = millis();
    bool dark = backlight_cardputer_dark();
    if(g_was_dark && !dark) g_screen_since = now;  // face up again, or woken
    g_was_dark = dark;

    if(!on_menu) {
        if(g_on_menu) log_close();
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

    // A test when one is due; between tests, a quick reading.
    uint32_t period = battery_rules_wants_fast(&g_rules) ? FAST_CYCLE_MS : CYCLE_MS;
    if(g_watch_paused && now - g_watch_paused_ms >= WATCH_PAUSE_MS) g_watch_paused = false;
    const char* why = nullptr;
    bool from_watch = false;
    if(now - g_test_due_from_ms >= period) {
        why = next_why();
    } else if(!g_watch_paused && now - g_last_watch_ms >= WATCH_MS) {
        g_last_watch_ms = now;
        from_watch = quick_reading_moved();
        if(from_watch) why = "step";
    }
    if(why) {
        g_test_due_from_ms = now;
        g_menu_idle = idle;
        TestResult r = run_test(now, menu_test_idle, why);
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

    // The menu left alone: the screen goes off. A fresh time: a key read
    // inside the test may have set g_screen_since after `now`.
    uint32_t off = off_after_ms();
    if(!dark && off && millis() - g_screen_since >= off) backlight_cardputer_set_menu_off(true);

    // Often enough for the charging picture to move; otherwise once a second.
    uint32_t every = battery_show_animates(current_show()) ? BATTERY_ICON_FRAME_MS / 2 : REDRAW_MS;
    if(!dark && now - g_last_draw_ms >= every) {
        g_last_draw_ms = now;
        redraw = true;
    }
    return redraw;
}

bool battery_cardputer_key(void) {
    g_screen_since = millis();
    battery_rules_forget_direction(&g_rules);
    if(!backlight_cardputer_menu_off()) return false;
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

int battery_cardputer_draw_header(M5Canvas& canvas, int y_mid) {
    return battery_icon_header(canvas, current_show(), battery_cardputer_pct(), y_mid, millis());
}

int battery_cardputer_pct(void) {
    return battery_pct(g_level_mv);
}

const char* battery_cardputer_state_name(void) {
    return battery_verdict_name(g_rules.verdict);
}

float battery_cardputer_level_mv(void) {
    return g_level_mv;
}

bool battery_cardputer_logging(void) {
    return g_logging;
}

void battery_cardputer_set_logging(bool on) {
    g_logging = on;
    Preferences p;
    if(p.begin(NVS_SPACE, false)) {
        p.putBool(NVS_LOG, on);
        p.end();
    }
    if(!on) {
        // Switched on again later: a new file.
        log_close();
        g_log_name[0] = '\0';
    }
    g_log_failed = false;
    Serial.printf("[Battery] Battery Log %s\n", on ? "on" : "off");
}
