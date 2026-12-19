#include "battery_log_cardputer.h"

#include <M5Cardputer.h>
#include <dirent.h>
#include <errno.h>
#include <esp_system.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "clock_cardputer.h"
#include "device_cardputer.h"
#include "load_test.h"
#include "sd_cardputer.h"

static bool g_logging = false;
static int g_boot_last_mv = -1;
static bool g_boot_forgot = false;
static BatteryLogTiming g_timing = {};

static int g_fd = -1;
static char g_log_name[32] = "";  // the file this power-on writes to, "" before the first row
static bool g_log_failed = false;  // couldn't make a file; tried again when switched off and on
static uint32_t g_write_errors = 0;  // reported on the first

static const char LOG_COLUMNS[] =
    "cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,top_mv,usb_link,screen,used,verdict,readings\n";

struct LogHeaderText {
    char rules[1100];
    char head[3600];
};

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
    case ESP_RST_DEEPSLEEP: return "woke from sleep";
    default: return "other";
    }
}

// Writes a whole line and saves the file at once, so a flat battery loses
// nothing that was written.
static void log_text(const char* text) {
    if(g_fd < 0) return;
    const uint8_t* p = reinterpret_cast<const uint8_t*>(text);
    size_t len = strlen(text);
    size_t done = 0;
    while(done < len) {
        ssize_t n = write(g_fd, p + done, len - done);
        if(n <= 0) break;
        done += (size_t)n;
    }
    if(done == len && fsync(g_fd) == 0) return;
    if(g_write_errors++ == 0) Serial.printf("[Battery] Battery Log: writing to %s failed\n", g_log_name);
}

// One more than the highest battery_NNNN file already on the card.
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

// The header's text is built in memory borrowed for the moment, not on the
// stack, so it never crowds setup()'s 8 KB stack.
static void write_log_header(void) {
    LogHeaderText* text = static_cast<LogHeaderText*>(malloc(sizeof(LogHeaderText)));
    if(!text) {
        Serial.println("[Battery] Battery Log: no memory for the file's notes; column names only");
        log_text(LOG_COLUMNS);
        return;
    }
    const char* hw_addr = device_cardputer_hardware_address();
    if(!hw_addr) hw_addr = "00:00:00:00:00:00";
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
             "# HardwareAddress:%s\n"
             "# Start:reset=%s,last_battery_mv=%s,forgotten=%d\n"
             "# forgotten = 1: started by USB (a flash), so last_battery_mv isn't used: another firmware may "
             "have run since\n"
             "# Clock:ms counts from power-on; %s\n"
             "# Cycle:one test, the load (IR LED and one core busy) off %lu ms then on %lu ms, %d times, reading "
             "every 1 ms from %lu ms into each half, at 240 MHz; at start-up in the battery view, then only on the "
             "menu screens; every %lu ms once settled, every %lu ms while checking, and at once when a quick "
             "reading between tests has moved %.0f mV; when the test then finds no such move, quick readings rest "
             "%lu s; a key stops a test and it isn't written; back on the menu after anything else the check "
             "starts again, and a rising reading doesn't count for %lu min\n"
             "# why = what started the test: start, timer, fast (checking), step (the reading moved) or break "
             "(the first test back on the menu)\n"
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
             "when work done between readings takes the time\n"
             "%s",
             CARDPUTER_FIRMWARE_TEXT, hw_addr, reset_text(esp_reset_reason()),
             last, g_boot_forgot ? 1 : 0, clock, (unsigned long)LOAD_TEST_HALF_MS,
             (unsigned long)LOAD_TEST_HALF_MS, LOAD_TEST_REPS, (unsigned long)LOAD_TEST_SKIP_MS,
             (unsigned long)g_timing.cycle_ms, (unsigned long)g_timing.fast_cycle_ms, (double)BATTERY_STEP_MV,
             (unsigned long)(g_timing.watch_pause_ms / 1000), (unsigned long)(BATTERY_RISE_HOLD_MS / 60000),
             (double)BATTERY_SPREAD_MV, (unsigned long)LOAD_TEST_MIN_READINGS,
             (unsigned long)(BATTERY_SLOPE_WINDOW_MS / 1000),
             (unsigned long)(BATTERY_SLOPE_SPAN_MS / 1000), BATTERY_KEEP, (double)BATTERY_FULL_MV,
             text->rules, LOG_COLUMNS);
    if(len >= (int)sizeof(text->head)) Serial.println("[Battery] Battery Log: the file's notes were cut short");
    log_text(text->head);
    free(text);
}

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
    g_write_errors = 0;
    Serial.printf("[Battery] Battery Log: writing to %s\n", g_log_name);
    write_log_header();
    return true;
}

void battery_log_begin(bool enabled, int boot_last_mv, bool boot_forgot,
                       const BatteryLogTiming& timing) {
    g_logging = enabled;
    g_boot_last_mv = boot_last_mv;
    g_boot_forgot = boot_forgot;
    g_timing = timing;
}

void battery_log_write(uint32_t cycle, const BatteryRules& rules,
                       const BatteryTest& test, bool used, const char* why) {
    if(!g_logging || !log_open()) return;
    char slope[16] = "";
    if(!isnan(rules.slope)) snprintf(slope, sizeof(slope), "%.2f", (double)rules.slope);
    char top[16] = "";
    if(!isnan(rules.top)) snprintf(top, sizeof(top), "%.1f", (double)rules.top);
    char line[184];
    snprintf(line, sizeof(line), "%lu,%lu,%s,%.1f,%.2f,%.1f,%s,%s,%d,%d,%d,%s,%u\n", (unsigned long)cycle,
             (unsigned long)test.start_ms, why, (double)test.level_mv, (double)test.dip_mv,
             (double)test.spread_mv, slope, top, Serial.isPlugged() ? 1 : 0, test.screen_on ? 1 : 0,
             used ? 1 : 0, battery_verdict_name(rules.verdict), (unsigned)test.readings);
    log_text(line);
    Serial.printf("[Battery] %s", line);
}

void battery_log_close(void) {
    if(g_fd < 0) return;
    close(g_fd);
    g_fd = -1;
}

bool battery_log_enabled(void) {
    return g_logging;
}

void battery_log_set_enabled(bool on) {
    g_logging = on;
    if(!on) {
        // Switched on again later: a new file.
        battery_log_close();
        g_log_name[0] = '\0';
    }
    g_log_failed = false;
}
