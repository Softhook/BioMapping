// Battery logger: a small test firmware for the Cardputer ADV. It shows on
// the screen whether the battery is charging, turns the screen off once that
// has settled, and saves the battery reading to the SD card about every 10 s,
// one file per power-on, so each Cardputer builds up its own charge and
// discharge curves. See README.md in this folder, and
// docs/findings/cardputer_charge_detection_2026_12_11.md for the tests behind
// it.
//
// The parts it shares with the main firmware are built from
// ../cardputer/src/, so both use the same copy:
//   battery_rules.h  how each test's results become an answer (plain C,
//                    host-tested in tests/test_battery_rules.c)
//   battery_icon.h   the battery pictures
//   load_test.h      the test itself: a short extra load, and the readings
// This file holds what only the logger needs: when tests run, the screen
// and keys, the SD log and the USB commands.

#include <M5Cardputer.h>
#include <Preferences.h>
#include <SD.h>
#include <SPI.h>
#include <dirent.h>
#include <errno.h>
#include <esp_mac.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "battery_icon.h"
#include "battery_rules.h"
#include "load_test.h"

#ifndef BATTERY_GIT_REV
#define BATTERY_GIT_REV "unknown"
#endif

static const char* const FIRMWARE = "battery-logger 0.7 (" BATTERY_GIT_REV ")";

// ── When tests run ──────────────────────────────────────────────────────
static const uint32_t CYCLE_MS = 10000;      // once settled, a cycle starts every 10 s
static const uint32_t FAST_CYCLE_MS = 1500;  // while checking, cycles run back to back
// Between cycles, a quick reading this often. If it has moved BATTERY_STEP_MV
// from the last counted test, something changed (switch, cable), so a cycle
// starts now.
static const uint32_t WATCH_MS = 500;
// A quick reading that moved, then a whole test that didn't: the reading is
// jumpy (with the switch off, some USB ports give a jumpy 4.28 V), and quick
// readings would start test after test. So they rest this long; the 10 s
// cycles still catch any real change.
static const uint32_t WATCH_PAUSE_MS = 60000;

// ── Screen ──────────────────────────────────────────────────────────────
static const uint8_t BRIGHTNESS = 80;
static const uint32_t START_VIEW_MS = 3000;      // the big battery view, once the first answer is in
static const uint32_t START_VIEW_MAX_MS = 8000;  // ...but never longer than this after start-up
static const uint32_t CALM_OFF_MS = 20000;       // charging, full, on battery
static const uint32_t UNSURE_OFF_MS = 60000;     // "full?" and "switch off?"
// The header bar, in the main firmware's colours (ui_theme.h there).
static const uint16_t COL_HEADER_BG = 0x10A4;
static const uint16_t COL_HEADER_EDGE = 0x07FF;
static const uint16_t UI_GREY = 0x8410;

// ── Files ───────────────────────────────────────────────────────────────
// Next to the main firmware's recordings, so its Wi-Fi Files page can fetch
// them: /sd/biomapping/battery_0001.csv, one per power-on. There is no clock,
// so rows count milliseconds from power-on.
static const char* const MOUNT = "/sd";
static const char* const LOG_DIR = "/sd/biomapping";
static const uint32_t SD_HZ = 25000000;

// The battery level last seen with the switch on (on battery, charging or
// full), kept across power-offs (BatteryUpdate.save). While charging it
// reads up to 0.1 V above the battery's own level, which only ever makes it
// say FULL? where it could have said SWITCH OFF?. Forgotten after a start-up
// by USB (a flash): another firmware may have run and charged the battery
// since, and a stale low level would make it say SWITCH OFF with the switch
// on.
static const char* const NVS_SPACE = "battlog";
static const char* const NVS_LAST_MV = "last_mv";

// ── State ───────────────────────────────────────────────────────────────
static M5Canvas canvas(&M5Cardputer.Display);
static Preferences prefs;

static BatteryRules g_rules;
// The last test, with NAN readings before the first.
static BatteryTest g_test = {0, NAN, NAN, NAN, false, false};
static bool g_used = false;  // the last test counted

static bool g_sd_ok = false;
static int g_fd = -1;
static char g_name[40] = "";
static uint32_t g_rows = 0;
static uint32_t g_write_errors = 0;
static int g_boot_last_mv = -1;     // as found in NVS at start-up, for the log
static bool g_boot_forgot = false;  // ...and forgotten, as it started by USB

static uint32_t g_cycle = 0;
static uint32_t g_cycle_start_ms = 0;
static const char* g_why = "start";  // what started this cycle: start, timer, fast or step

// Quick readings rest after a false alarm (see WATCH_PAUSE_MS).
static bool g_watch_paused = false;
static uint32_t g_watch_paused_ms = 0;

static bool g_screen_on = true;
static uint32_t g_screen_since = 0;
static uint32_t g_first_answer_ms = 0;  // when the first answer came, 0 before
static bool g_start_view_done = false;  // the big start-up view has been shown
// For checking the pictures: a state forced over USB ("show"/"start"), or -1.
static int g_preview = -1;
static bool g_preview_start = false;

static char g_serial_line[48];
static size_t g_serial_len = 0;

// ── Screen ──────────────────────────────────────────────────────────────

static void draw(void);
static void render(uint32_t now);

// Off means the light off and the screen's own chip (ST7789V2) asleep, which
// is what Display.sleep() does; Display.wakeup() undoes both, back at
// BRIGHTNESS. The chip's datasheet asks for 120 ms between a sleep and a
// wake command, and 5 ms after waking before it is sent anything else. The
// library doesn't wait, so these do. A wait only happens when the screen
// switches twice within 120 ms, and a switch already keeps that test from
// counting.
static const uint32_t CHIP_SWITCH_GAP_MS = 120;
static const uint32_t CHIP_WAKE_SETTLE_MS = 5;
static uint32_t g_chip_switched_ms = 0;

static void chip_gap(void) {
    uint32_t since = millis() - g_chip_switched_ms;
    if(since < CHIP_SWITCH_GAP_MS) delay(CHIP_SWITCH_GAP_MS - since);
}

static void screen_on(void) {
    g_screen_since = millis();
    if(g_screen_on) return;
    chip_gap();
    M5Cardputer.Display.wakeup();
    g_chip_switched_ms = millis();
    delay(CHIP_WAKE_SETTLE_MS);
    g_screen_on = true;
    load_test_disturb();
    draw();
}

static void screen_off(void) {
    if(!g_screen_on) return;
    chip_gap();
    M5Cardputer.Display.sleep();
    g_chip_switched_ms = millis();
    g_screen_on = false;
    load_test_disturb();
}

// How long the screen stays on once the answer has settled; 0 = stays on.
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

// ── Keyboard ────────────────────────────────────────────────────────────
// Copy of keys_unstick_poll() in ../cardputer/src/keys.cpp, which explains
// why: the ADV's keyboard chip can be left with its "events waiting" line
// held low, and then no key is read until it is restarted.
static void keys_unstick_poll(void) {
    static const int KEY_INT_PIN = 11;
    static uint32_t low_passes = 0;
    static uint32_t low_since_ms = 0;
    if(M5.getBoard() != m5::board_t::board_M5CardputerADV) return;
    if(digitalRead(KEY_INT_PIN) != LOW) {
        low_passes = 0;
        return;
    }
    if(low_passes++ == 0) low_since_ms = millis();
    if(low_passes < 20 || millis() - low_since_ms < 100) return;
    low_passes = 0;
    detachInterrupt(digitalPinToInterrupt(KEY_INT_PIN));
    M5Cardputer.Keyboard.begin();
    M5Cardputer.Keyboard.updateKeyList();
    M5Cardputer.Keyboard.updateKeysState();
}

static bool has_char(const Keyboard_Class::KeysState& st, char a, char b) {
    for(char c : st.word) {
        if(c == a || c == b) return true;
    }
    return false;
}

// Any key turns the screen on (and does nothing else while it was off), and
// ends the start-up view; D turns it off.
static void poll_keys(void) {
    M5Cardputer.update();
    keys_unstick_poll();
    if(!(M5Cardputer.Keyboard.isChange() && M5Cardputer.Keyboard.isPressed())) return;
    g_start_view_done = true;
    if(!g_screen_on) {
        screen_on();
        return;
    }
    if(has_char(M5Cardputer.Keyboard.keysState(), 'd', 'D')) {
        screen_off();
        return;
    }
    screen_on();  // restarts the time until it goes off
}

// ── Testing ─────────────────────────────────────────────────────────────

// The keys, while a test runs.
static bool idle_keys(void) {
    poll_keys();
    return false;  // the logger never stops a test early
}

// Runs one test and decides again. Returns true if the reading moved
// BATTERY_STEP_MV since the last counted test.
static bool run_cycle(uint32_t now) {
    load_test_run(&g_test, idle_keys);
    g_test.start_ms = now;
    g_test.screen_on = g_screen_on;
    BatteryUpdate u = battery_rules_update(&g_rules, &g_test);
    g_used = u.used;
    if(u.save) prefs.putInt(NVS_LAST_MV, u.save_mv);
    if(g_rules.verdict != BatteryChecking && g_first_answer_ms == 0) g_first_answer_ms = millis();
    if(u.wake) screen_on();
    return u.moved;
}

// A quick reading between cycles: has it moved from the last counted test?
static bool quick_reading_moved(void) {
    if(isnan(g_rules.prev_level)) return false;
    return fabsf(load_test_quick_level() - g_rules.prev_level) >= BATTERY_STEP_MV;
}

// ── SD card ─────────────────────────────────────────────────────────────

static bool sd_mount(void) {
    int cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    SPI.begin(M5.getPin(m5::pin_name_t::sd_spi_sclk), M5.getPin(m5::pin_name_t::sd_spi_miso),
              M5.getPin(m5::pin_name_t::sd_spi_mosi), cs);
    if(!SD.begin(cs, SPI, SD_HZ, MOUNT)) return false;
    return mkdir(LOG_DIR, 0777) == 0 || errno == EEXIST;
}

static bool write_all(const char* p, size_t len) {
    while(len > 0) {
        ssize_t n = write(g_fd, p, len);
        if(n <= 0) return false;
        p += n;
        len -= (size_t)n;
    }
    return true;
}

// Writes a whole line and saves the file at once, so a flat battery loses
// nothing that was written.
static void log_text(const char* text) {
    if(g_fd < 0) return;
    if(!write_all(text, strlen(text)) || fsync(g_fd) != 0) g_write_errors++;
}

// One more than the highest battery_NNNN file there.
static unsigned next_log_number(void) {
    unsigned top = 0;
    DIR* d = opendir(LOG_DIR);
    if(!d) return 1;
    while(struct dirent* e = readdir(d)) {
        unsigned n = 0;
        if(sscanf(e->d_name, "battery_%u", &n) == 1 && n > top) top = n;
    }
    closedir(d);
    return top + 1;
}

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

static void open_log(void) {
    // O_EXCL never overwrites a file; a clash moves to the next number.
    unsigned n = next_log_number();
    for(int tries = 0; tries < 10 && g_fd < 0; tries++, n++) {
        snprintf(g_name, sizeof(g_name), "battery_%04u.csv", n);
        char path[80];
        snprintf(path, sizeof(path), "%s/%s", LOG_DIR, g_name);
        g_fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666);
        if(g_fd < 0 && errno != EEXIST) break;
    }
    if(g_fd < 0) {
        g_name[0] = '\0';
        return;
    }
    uint8_t m[6] = {0};
    esp_read_mac(m, ESP_MAC_WIFI_STA);
    char last[24];
    if(g_boot_last_mv > 0) snprintf(last, sizeof(last), "%d", g_boot_last_mv);
    else snprintf(last, sizeof(last), "none");
    char rules[1100];
    battery_rules_describe(rules, sizeof(rules));
    char head[3000];
    snprintf(head, sizeof(head),
             "# Battery test log\n"
             "# Firmware:%s\n"
             "# HardwareAddress:%02X:%02X:%02X:%02X:%02X:%02X\n"
             "# Start:reset=%s,last_battery_mv=%s,forgotten=%d\n"
             "# forgotten = 1: started by USB (a flash), so last_battery_mv isn't used: another firmware may "
             "have run since\n"
             "# Clock:none; ms counts from power-on\n"
             "# Cycle:one test, the load (IR LED and one core busy) off %lu ms then on %lu ms, %d times, reading "
             "every 1 ms from %lu ms into each half; every %lu ms once settled, every %lu ms while checking, and "
             "at once when a quick reading between cycles has moved %.0f mV; when the test then finds no such "
             "move, quick readings rest %lu s\n"
             "# why = what started the cycle: start, timer, fast (checking) or step (the reading moved)\n"
             "# batt_mv = battery reading (G10, the charger's side of the power switch), mean of the load-off readings\n"
             "# dip_mv = how far the reading fell under the load; big when the battery feeds the Cardputer, "
             "small on USB power\n"
             "# spread_mv = how far apart the load-off readings of the test's first and second half were; "
             "used = 1 if the cycle counted "
             "(spread under %.0f, at least %lu readings in every half, and no key or screen change during it)\n"
             "# slope_mv_min = direction of batt_mv over up to %lu s of counted cycles, blank until it covers %lu s; "
             "emptied when the screen turns on or off\n"
             "# top_mv = highest level of this charge (middle of the last %d counted levels), followed on USB "
             "power with the switch on from %.0f mV; blank otherwise\n"
             "# Rules:%s\n"
             "# usb_link = 1 while a computer is talking to it over USB (a wall plug gives 0)\n"
             "# screen = 1 if the screen was on at the end of the cycle\n"
             "# readings = the fewest readings any half of the test got: about 80 when nothing else runs\n"
             "cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,top_mv,usb_link,screen,used,verdict,readings\n",
             FIRMWARE, m[0], m[1], m[2], m[3], m[4], m[5], reset_text(esp_reset_reason()), last,
             g_boot_forgot ? 1 : 0, (unsigned long)LOAD_TEST_HALF_MS, (unsigned long)LOAD_TEST_HALF_MS,
             LOAD_TEST_REPS, (unsigned long)LOAD_TEST_SKIP_MS, (unsigned long)CYCLE_MS, (unsigned long)FAST_CYCLE_MS,
             BATTERY_STEP_MV, (unsigned long)(WATCH_PAUSE_MS / 1000), BATTERY_SPREAD_MV,
             (unsigned long)LOAD_TEST_MIN_READINGS, (unsigned long)(BATTERY_SLOPE_WINDOW_MS / 1000),
             (unsigned long)(BATTERY_SLOPE_SPAN_MS / 1000),
             BATTERY_KEEP, BATTERY_FULL_MV, rules);
    log_text(head);
}

static void log_cycle(void) {
    char slope[16] = "";
    if(!isnan(g_rules.slope)) snprintf(slope, sizeof(slope), "%.2f", g_rules.slope);
    char top[16] = "";
    if(!isnan(g_rules.top)) snprintf(top, sizeof(top), "%.1f", g_rules.top);
    char line[184];
    snprintf(line, sizeof(line), "%lu,%lu,%s,%.1f,%.2f,%.1f,%s,%s,%d,%d,%d,%s,%u\n", (unsigned long)g_cycle,
             (unsigned long)g_cycle_start_ms, g_why, g_test.level_mv, g_test.dip_mv, g_test.spread_mv, slope, top,
             Serial.isPlugged() ? 1 : 0, g_screen_on ? 1 : 0, g_used ? 1 : 0, battery_verdict_name(g_rules.verdict),
             (unsigned)g_test.readings);
    if(g_fd >= 0) {
        log_text(line);
        g_rows++;
    }
    Serial.printf("[Battery] %s", line);
}

// ── USB serial commands ─────────────────────────────────────────────────
// For reading the logs without taking the card out:
//   list          the battery logs on the card, with sizes
//   dump <n>      prints battery_<n>.csv

// The answers are long, so they wait for the computer to take each piece
// (the rest of the time, sending never waits: nobody may be listening).
static void cmd_list(void) {
    Serial.setTxTimeoutMs(500);
    DIR* d = opendir(LOG_DIR);
    if(!d) {
        Serial.println("# no card");
        Serial.setTxTimeoutMs(0);
        return;
    }
    while(struct dirent* e = readdir(d)) {
        if(strncmp(e->d_name, "battery_", 8) != 0) continue;
        char path[300];
        snprintf(path, sizeof(path), "%s/%s", LOG_DIR, e->d_name);
        struct stat st;
        long size = stat(path, &st) == 0 ? (long)st.st_size : -1;
        Serial.printf("# %s %ld\n", e->d_name, size);
    }
    closedir(d);
    Serial.println("# end of list");
    Serial.setTxTimeoutMs(0);
}

static void cmd_dump(unsigned n) {
    char path[80];
    snprintf(path, sizeof(path), "%s/battery_%04u.csv", LOG_DIR, n);
    FILE* f = fopen(path, "r");
    if(!f) {
        Serial.printf("# no file %s\n", path);
        return;
    }
    Serial.setTxTimeoutMs(500);
    Serial.printf("# ---- %s ----\n", path);
    char buf[256];
    size_t got;
    while((got = fread(buf, 1, sizeof(buf), f)) > 0) {
        Serial.write((const uint8_t*)buf, got);
        Serial.flush();
    }
    fclose(f);
    Serial.println("# ---- end ----");
    Serial.flush();
    Serial.setTxTimeoutMs(0);
}

// Forces one of the pictures onto the screen, to check how it looks without
// plugging in and out: 0 checking, 1 on battery, 2 low, 3 charging, 4 full,
// 5 turn on (the order of BatteryShow). start = the big start-up view.
static void cmd_preview(int n, bool start) {
    if(n > BATT_SHOW_TURN_ON) {
        Serial.println("# show and start take 0-5");
        return;
    }
    g_preview = n;
    g_preview_start = start;
    screen_on();
    draw();
}

// Sends what the screen shows: a "# shot <w> <h>" line, then w x h pixels of
// RGB565 as the screen stores them (high byte first), then "# end shot".
static void cmd_shot(void) {
    render(millis());
    Serial.setTxTimeoutMs(500);
    Serial.printf("# shot %d %d\n", (int)canvas.width(), (int)canvas.height());
    const uint8_t* p = (const uint8_t*)canvas.getBuffer();
    size_t left = (size_t)canvas.width() * canvas.height() * 2;
    while(left > 0) {
        size_t n = left < 256 ? left : 256;
        Serial.write(p, n);
        Serial.flush();
        p += n;
        left -= n;
    }
    Serial.println("\n# end shot");
    Serial.flush();
    Serial.setTxTimeoutMs(0);
}

static void poll_serial(void) {
    while(Serial.available() > 0) {
        char c = (char)Serial.read();
        if(c == '\r' || c == '\n') {
            g_serial_line[g_serial_len] = '\0';
            unsigned n = 0;
            if(strcmp(g_serial_line, "list") == 0) cmd_list();
            else if(sscanf(g_serial_line, "dump %u", &n) == 1) cmd_dump(n);
            else if(strcmp(g_serial_line, "shot") == 0) cmd_shot();
            else if(strcmp(g_serial_line, "show off") == 0) cmd_preview(-1, false);
            else if(sscanf(g_serial_line, "show %u", &n) == 1) cmd_preview((int)n, false);
            else if(sscanf(g_serial_line, "start %u", &n) == 1) cmd_preview((int)n, true);
            else if(g_serial_len > 0) Serial.println("# commands: list, dump <n>, show <0-5>, start <0-5>, show off, shot");
            g_serial_len = 0;
        } else if(g_serial_len + 1 < sizeof(g_serial_line)) {
            g_serial_line[g_serial_len++] = c;
        }
    }
}

// ── Drawing ─────────────────────────────────────────────────────────────

// The big view at start-up: while checking, then START_VIEW_MS once the
// first answer is in, unless a key ends it sooner. Never longer than
// START_VIEW_MAX_MS: if it is still checking then, the normal screen says so
// with the measurements, rather than looking stuck.
static bool start_view_showing(uint32_t now) {
    if(g_start_view_done) return false;
    if(g_first_answer_ms != 0 && now - g_first_answer_ms >= START_VIEW_MS) g_start_view_done = true;
    if(now >= START_VIEW_MAX_MS) g_start_view_done = true;
    return !g_start_view_done;
}

static void draw(void) {
    if(!g_screen_on) return;
    render(millis());
    canvas.pushSprite(0, 0);
}

// The state on the screen: the real one, or one forced over USB.
static BatteryShow current_show(void) {
    return g_preview >= 0 ? (BatteryShow)g_preview : battery_show_for(g_rules.verdict, g_rules.low);
}

static void render(uint32_t now) {
    const BatteryShow show = current_show();
    const float level = g_test.level_mv;
    int pct = battery_pct(level);
    if(g_preview >= 0) pct = show == BATT_SHOW_LOW ? 12 : 63;
    canvas.fillSprite(TFT_BLACK);
    if(g_preview >= 0 ? g_preview_start : start_view_showing(now)) {
        battery_icon_flash(canvas, show, pct, now);
        return;
    }

    // The header as in the main firmware, with the battery at the top right.
    canvas.fillRect(0, 0, canvas.width(), 22, COL_HEADER_BG);
    canvas.drawFastHLine(0, 22, canvas.width(), COL_HEADER_EDGE);
    canvas.setFont(&fonts::Font2);
    canvas.setTextDatum(textdatum_t::top_left);
    canvas.setTextColor(TFT_WHITE);
    canvas.drawString("Battery test", 6, 3);
    canvas.drawString("Battery test", 7, 3);  // bold
    battery_icon_header(canvas, show, pct, 11, now);

    // What it means, in words.
    canvas.setFont(&fonts::Font4);
    canvas.setTextColor(battery_show_colour(show));
    canvas.drawString(battery_show_title(show), 6, 28);
    char line[64];
    battery_show_line(show, pct, line, sizeof(line));
    // A computer is talking to it, yet the battery is feeding it: plugged in
    // while running, which doesn't charge (see README.md).
    if(g_rules.verdict == BatteryOnBattery && Serial.isPlugged()) {
        snprintf(line, sizeof(line), "Switch OFF then ON to charge");
    }
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);
    canvas.drawString(line, 6, 57);

    // The measurements behind it, for testing.
    canvas.setTextColor(UI_GREY);
    int y = 79;
    if(isnan(level)) {
        snprintf(line, sizeof(line), "Battery: measuring");
    } else if(isnan(g_rules.slope)) {
        snprintf(line, sizeof(line), "Battery %.2f V", level / 1000.0f);
    } else {
        snprintf(line, sizeof(line), "Battery %.2f V, %+.1f mV/min", level / 1000.0f, g_rules.slope);
    }
    canvas.drawString(line, 6, y);
    y += 17;
    if(!isnan(g_test.dip_mv)) {
        snprintf(line, sizeof(line), "Dip %.1f mV (USB <%.0f, batt >%.0f)", g_test.dip_mv, BATTERY_DIP_USB_MV,
                 BATTERY_DIP_BATTERY_MV);
        canvas.drawString(line, 6, y);
    }
    y += 17;
    if(!g_sd_ok) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("NO SD CARD: not logging", 6, y);
    } else if(g_fd < 0) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("Could not create a log file", 6, y);
    } else {
        snprintf(line, sizeof(line), "%s  rows %lu%s", g_name, (unsigned long)g_rows,
                 g_write_errors ? "  WRITE ERRORS" : "");
        if(g_write_errors) canvas.setTextColor(TFT_RED);
        canvas.drawString(line, 6, y);
    }
}

// ── Start-up and main loop ──────────────────────────────────────────────

void setup() {
    auto cfg = M5.config();
    M5Cardputer.begin(cfg, true);
    M5Cardputer.Display.setRotation(0);
    M5Cardputer.Display.setBrightness(BRIGHTNESS);
    canvas.createSprite(M5Cardputer.Display.width(), M5Cardputer.Display.height());

    Serial.begin(115200);
    Serial.setTxTimeoutMs(0);  // don't stall when no computer is listening
    Serial.printf("[Battery] %s\n", FIRMWARE);

    load_test_begin();

    prefs.begin(NVS_SPACE, false);
    g_boot_last_mv = prefs.getInt(NVS_LAST_MV, -1);
    // Started by USB: just flashed (see NVS_SPACE). Removed, not just ignored,
    // so a power-off before the next save doesn't bring it back.
    g_boot_forgot = g_boot_last_mv > 0 && esp_reset_reason() == ESP_RST_USB;
    if(g_boot_forgot) prefs.remove(NVS_LAST_MV);
    battery_rules_init(&g_rules, g_boot_forgot ? -1 : g_boot_last_mv);

    g_sd_ok = sd_mount();
    if(g_sd_ok) open_log();
    Serial.printf("[Battery] sd %s, log %s, last battery %d mV%s\n", g_sd_ok ? "ok" : "FAILED",
                  g_name[0] ? g_name : "none", g_boot_last_mv, g_boot_forgot ? " (forgotten: started by USB)" : "");
    g_screen_since = millis();
    draw();
    g_cycle_start_ms = millis();
}

void loop() {
    static uint32_t last_draw_ms = 0;
    static uint32_t last_watch_ms = 0;
    uint32_t now = millis();
    // Fast until it has an answer, or has enough dips and is waiting for the
    // direction (which takes minutes, so fast cycles wouldn't help).
    const bool fast = battery_rules_wants_fast(&g_rules);
    uint32_t period = fast ? FAST_CYCLE_MS : CYCLE_MS;
    const char* why = nullptr;
    bool from_watch = false;
    if(g_watch_paused && now - g_watch_paused_ms >= WATCH_PAUSE_MS) g_watch_paused = false;
    if(g_cycle == 0) why = "start";
    else if(now - g_cycle_start_ms >= period) why = fast ? "fast" : "timer";
    else if(!g_watch_paused && now - last_watch_ms >= WATCH_MS) {
        last_watch_ms = now;
        from_watch = quick_reading_moved();
        if(from_watch) why = "step";
    }
    if(why) {
        g_why = why;
        g_cycle_start_ms = now;
        g_cycle++;
        bool moved = run_cycle(now);
        if(from_watch && !moved) {
            g_watch_paused = true;
            g_watch_paused_ms = millis();
        }
        log_cycle();
        draw();
        return;
    }
    poll_keys();
    poll_serial();
    // A fresh time: a key just read may have set g_screen_since after `now`,
    // and now - g_screen_since would then wrap round to a huge number and
    // turn the screen straight back off.
    uint32_t off = off_after_ms();
    if(g_screen_on && off && millis() - g_screen_since >= off) screen_off();
    // Often enough for the charging picture to move; otherwise once a second.
    uint32_t redraw_ms = battery_show_animates(current_show()) ? BATTERY_ICON_FRAME_MS / 2 : 1000;
    if(now - last_draw_ms >= redraw_ms) {
        last_draw_ms = now;
        draw();
    }
    delay(10);
}
