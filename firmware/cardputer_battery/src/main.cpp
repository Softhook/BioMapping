// Battery logger: a small test firmware for the Cardputer ADV. It shows on
// the screen whether the battery is charging, turns the screen off once that
// has settled, and saves the battery reading to the SD card about every 20 s,
// one file per power-on, so each Cardputer builds up its own charge and
// discharge curves. See README.md in this folder, and
// docs/findings/cardputer_charge_detection_2026_12_11.md for the tests behind
// it.
//
// The Cardputer can't ask its charger what it is doing: the charger chip's
// status pins aren't wired to anything, and nothing senses USB power. Two
// clues stand in for them:
//   - The battery reading (G10) is taken on the charger's side of the power
//     switch. With the switch off and USB in, it reads the charger's own
//     output, about 4.15 V, whatever the battery holds.
//   - The load dip. Each cycle the firmware draws a little more current for a
//     moment and watches the reading. On battery, the battery feeds that load
//     and the reading dips. On USB power (computer or wall plug) USB feeds
//     it, the battery isn't in that path, and the reading hardly moves.
//     The extra load is the IR LED (invisible) and one busy processor core,
//     so it works with the screen off. Each cycle tries them one at a time
//     and then together, and logs all three dips.

#include <M5Cardputer.h>
#include <Preferences.h>
#include <SD.h>
#include <SPI.h>
#include <dirent.h>
#include <driver/gpio.h>
#include <errno.h>
#include <esp_mac.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>

#ifndef BATTERY_GIT_REV
#define BATTERY_GIT_REV "unknown"
#endif

static const char* const FIRMWARE = "battery-logger 0.1 (" BATTERY_GIT_REV ")";

// ── Pins ────────────────────────────────────────────────────────────────
// G10: the battery reading, through a 100k/100k divider, so the pin sees half.
static const int BAT_PIN = 10;
// G44: the IR LED, wired from the pin through 22 ohm to ground. Lit without
// the 38 kHz flicker remote controls use, so nothing reacts to it.
static const gpio_num_t IR_PIN = GPIO_NUM_44;

// ── Measuring ───────────────────────────────────────────────────────────
// A cycle is seven windows: rest, IR, rest, core, rest, both, rest. Each
// window waits SETTLE_MS after the load changes, then averages readings
// 1 ms apart for MEASURE_MS. Each dip is the mean of the two rest windows
// either side minus the loaded window, so a battery slowly rising or falling
// doesn't count as a dip.
static const uint32_t SETTLE_MS = 300;
static const uint32_t MEASURE_MS = 1500;
static const uint32_t CYCLE_MS = 20000;  // one cycle starts every 20 s

// ── Deciding ────────────────────────────────────────────────────────────
// Set from the first tests (see the findings note): with both loads the dip
// was 14-16 mV on battery, 2-3 mV on a computer and up to 7 mV on a wall
// charger. A dip of at least DIP_BATTERY_MV means the battery is feeding the
// Cardputer.
static const float DIP_BATTERY_MV = 10.0f;
// On USB power, a reading at or above FULL_MV is either a full battery or the
// switch off: both read close to the charger's own output.
static const float FULL_MV = 4080.0f;
// A change this big from one cycle to the next is the switch, or USB coming
// or going; the dips straight after it aren't trusted.
static const float JUMP_MV = 100.0f;
// At start-up on USB and already at FULL_MV or more: if the battery was last
// seen below this on its own, it can't be full yet, so the switch is off.
static const float LOW_BEFORE_MV = 4000.0f;
static const int DIP_KEEP = 3;  // the decision uses the median of this many clean cycles

// ── Screen ──────────────────────────────────────────────────────────────
static const uint8_t BRIGHTNESS = 80;
static const uint32_t CALM_OFF_MS = 20000;    // charging, full, on battery
static const uint32_t UNSURE_OFF_MS = 60000;  // "full?" and "switch off?"

// ── Files ───────────────────────────────────────────────────────────────
// Next to the main firmware's recordings, so its Wi-Fi Files page can fetch
// them: /sd/biomapping/battery_0001.csv, one per power-on. There is no clock,
// so rows count milliseconds from power-on.
static const char* const MOUNT = "/sd";
static const char* const LOG_DIR = "/sd/biomapping";
static const uint32_t SD_HZ = 25000000;

// The battery level last seen on battery, kept across power-offs.
static const char* const NVS_SPACE = "battlog";
static const char* const NVS_LAST_MV = "last_mv";
static const uint32_t SAVE_LAST_EVERY = 15;  // cycles, about 5 minutes

enum Load { LOAD_REST, LOAD_IR, LOAD_CPU, LOAD_BOTH };
static const Load HIGHS[3] = {LOAD_IR, LOAD_CPU, LOAD_BOTH};

enum Power { POWER_UNKNOWN, POWER_BATTERY, POWER_USB };
enum Verdict { V_CHECKING, V_BATTERY, V_CHARGING, V_FULL, V_FULL_OR_OFF, V_SWITCH_OFF };
enum OffEvidence { OFF_NONE, OFF_JUMP, OFF_OLD_READING };

static const char* const VERDICT_LOG[] = {"checking", "battery", "charging", "full", "full_or_switch_off", "switch_off"};

// ── State ───────────────────────────────────────────────────────────────
static M5Canvas canvas(&M5Cardputer.Display);
static Preferences prefs;

static std::atomic<bool> g_spin{false};
static volatile uint32_t g_spin_sink = 0;

static bool g_sd_ok = false;
static int g_fd = -1;
static char g_name[40] = "";
static uint32_t g_rows = 0;
static uint32_t g_write_errors = 0;

static uint32_t g_cycle = 0;
static uint32_t g_cycle_start_ms = 0;
static bool g_in_cycle = false;
static bool g_disturbed = false;  // a key or a screen change fell inside this cycle

static float g_level = NAN;       // battery reading, mV
static float g_prev_level = NAN;
static float g_dip[3] = {NAN, NAN, NAN};
static float g_dips[DIP_KEEP];    // recent clean "both" dips, oldest first
static int g_ndips = 0;
static Power g_power = POWER_UNKNOWN;
static Verdict g_verdict = V_CHECKING;
static Verdict g_shown = V_CHECKING;  // the last settled verdict the screen woke for
static OffEvidence g_off = OFF_NONE;
// True once this power-on has shown the switch is on (it ran on its battery,
// or charged), until a jump up on USB power says it has gone off.
static bool g_switch_on_known = false;
static int g_last_battery_mv = -1;  // from NVS, then kept up to date on battery
static int g_boot_last_mv = -1;
static uint32_t g_battery_cycles = 0;

// Levels of the last 10 minutes of clean cycles, for the trend.
static const int TREND_N = 31;
static float g_trend_ring[TREND_N];
static int g_trend_count = 0;
static int g_trend_head = 0;

static bool g_screen_on = true;
static uint32_t g_screen_since = 0;

static char g_serial_line[48];
static size_t g_serial_len = 0;

// ── Load ────────────────────────────────────────────────────────────────

static void spin_task(void*) {
    uint32_t x = 1;
    for(;;) {
        if(!g_spin.load()) {
            vTaskDelay(pdMS_TO_TICKS(5));
            continue;
        }
        uint32_t t0 = millis();
        while(g_spin.load() && millis() - t0 < 50) x = x * 1664525u + 1013904223u;
        g_spin_sink = x;
        vTaskDelay(1);  // lets the idle task run, so the watchdog stays quiet
    }
}

static void set_load(Load load) {
    g_spin.store(load == LOAD_CPU || load == LOAD_BOTH);
    gpio_set_level(IR_PIN, (load == LOAD_IR || load == LOAD_BOTH) ? 1 : 0);
}

// ── Screen ──────────────────────────────────────────────────────────────

static void draw(void);

static void screen_on(void) {
    g_screen_since = millis();
    if(g_screen_on) return;
    M5Cardputer.Display.wakeup();
    M5Cardputer.Display.setBrightness(BRIGHTNESS);
    g_screen_on = true;
    if(g_in_cycle) g_disturbed = true;
    draw();
}

static void screen_off(void) {
    if(!g_screen_on) return;
    M5Cardputer.Display.setBrightness(0);
    M5Cardputer.Display.sleep();
    g_screen_on = false;
    if(g_in_cycle) g_disturbed = true;
}

// How long the screen stays on once the verdict has settled; 0 = stays on.
static uint32_t off_after_ms(void) {
    switch(g_verdict) {
    case V_BATTERY:
    case V_CHARGING:
    case V_FULL:
        return CALM_OFF_MS;
    case V_FULL_OR_OFF:
        return UNSURE_OFF_MS;
    case V_SWITCH_OFF:
        return g_off == OFF_OLD_READING ? UNSURE_OFF_MS : 0;
    default:
        return 0;
    }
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

// Any key turns the screen on (and does nothing else while it was off);
// D turns it off.
static void poll_keys(void) {
    M5Cardputer.update();
    keys_unstick_poll();
    if(!(M5Cardputer.Keyboard.isChange() && M5Cardputer.Keyboard.isPressed())) return;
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

// ── Measuring ───────────────────────────────────────────────────────────

static float window(Load load) {
    set_load(load);
    uint32_t t0 = millis();
    while(millis() - t0 < SETTLE_MS) {
        poll_keys();
        delay(2);
    }
    double sum = 0;
    uint32_t n = 0;
    t0 = millis();
    uint32_t last_keys = t0;
    while(millis() - t0 < MEASURE_MS) {
        sum += analogReadMilliVolts(BAT_PIN);
        n++;
        if(millis() - last_keys >= 20) {
            last_keys = millis();
            poll_keys();
        }
        delayMicroseconds(1000);
    }
    return n ? (float)(2.0 * sum / n) : NAN;
}

static void run_cycle(void) {
    g_in_cycle = true;
    g_disturbed = false;
    float rest[4];
    float high[3];
    rest[0] = window(LOAD_REST);
    for(int k = 0; k < 3; k++) {
        high[k] = window(HIGHS[k]);
        rest[k + 1] = window(LOAD_REST);
    }
    set_load(LOAD_REST);
    g_in_cycle = false;
    for(int k = 0; k < 3; k++) g_dip[k] = (rest[k] + rest[k + 1]) / 2.0f - high[k];
    g_level = (rest[0] + rest[1] + rest[2] + rest[3]) / 4.0f;
}

// ── Deciding ────────────────────────────────────────────────────────────

static float median_dip(void) {
    float s[DIP_KEEP];
    memcpy(s, g_dips, sizeof(float) * g_ndips);
    for(int i = 1; i < g_ndips; i++) {
        for(int j = i; j > 0 && s[j - 1] > s[j]; j--) {
            float t = s[j];
            s[j] = s[j - 1];
            s[j - 1] = t;
        }
    }
    if(g_ndips % 2) return s[g_ndips / 2];
    return (s[g_ndips / 2 - 1] + s[g_ndips / 2]) / 2.0f;
}

static void push_dip(float dip) {
    if(g_ndips == DIP_KEEP) {
        memmove(g_dips, g_dips + 1, sizeof(float) * (DIP_KEEP - 1));
        g_ndips--;
    }
    g_dips[g_ndips++] = dip;
}

static void push_trend(float level) {
    g_trend_ring[g_trend_head] = level;
    g_trend_head = (g_trend_head + 1) % TREND_N;
    if(g_trend_count < TREND_N) g_trend_count++;
}

// mV over the last 10 minutes, or NAN until there are 5 minutes of it.
static float trend_mv(float* minutes) {
    if(g_trend_count < 16) return NAN;
    int newest = (g_trend_head + TREND_N - 1) % TREND_N;
    int oldest = (g_trend_head + TREND_N - g_trend_count) % TREND_N;
    *minutes = (g_trend_count - 1) * (CYCLE_MS / 1000.0f) / 60.0f;
    return g_trend_ring[newest] - g_trend_ring[oldest];
}

static void save_last_battery(void) {
    g_last_battery_mv = (int)lroundf(g_level);
    prefs.putInt(NVS_LAST_MV, g_last_battery_mv);
}

static void decide(void) {
    float step = isnan(g_prev_level) ? 0.0f : g_level - g_prev_level;
    g_prev_level = g_level;
    if(fabsf(step) >= JUMP_MV) {
        // Up while on USB power: the switch has just gone off (the battery
        // left, leaving the charger's own output). Down: a battery is back.
        if(step > 0 && g_power == POWER_USB) {
            g_off = OFF_JUMP;
            g_switch_on_known = false;
        }
        if(step < 0) g_off = OFF_NONE;
        g_ndips = 0;
        g_power = POWER_UNKNOWN;
        g_trend_count = 0;
    } else if(!g_disturbed) {
        push_dip(g_dip[2]);
        push_trend(g_level);
    }
    if(g_ndips >= 2) g_power = median_dip() >= DIP_BATTERY_MV ? POWER_BATTERY : POWER_USB;

    if(g_power == POWER_UNKNOWN) {
        g_verdict = V_CHECKING;
    } else if(g_power == POWER_BATTERY) {
        g_verdict = V_BATTERY;
        g_off = OFF_NONE;
        g_switch_on_known = true;
        if(g_battery_cycles++ % SAVE_LAST_EVERY == 0) save_last_battery();
    } else if(g_level < FULL_MV) {
        g_verdict = V_CHARGING;
        g_off = OFF_NONE;
        g_switch_on_known = true;
    } else {
        // Started on USB power already reading high, with nothing this
        // power-on to say the switch is on: if the battery was last seen low,
        // it can't be full, so the switch must be off.
        if(g_off == OFF_NONE && !g_switch_on_known && g_last_battery_mv > 0 && g_last_battery_mv < LOW_BEFORE_MV) {
            g_off = OFF_OLD_READING;
        }
        g_verdict = g_off != OFF_NONE ? V_SWITCH_OFF : g_switch_on_known ? V_FULL : V_FULL_OR_OFF;
    }

    // Wake the screen when the answer changes, but not for "checking".
    if(g_verdict != V_CHECKING && g_verdict != g_shown) {
        g_shown = g_verdict;
        screen_on();
    }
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
    char last[16];
    if(g_boot_last_mv > 0) snprintf(last, sizeof(last), "%d", g_boot_last_mv);
    else snprintf(last, sizeof(last), "none");
    char head[1400];
    snprintf(head, sizeof(head),
             "# Battery test log\n"
             "# Firmware:%s\n"
             "# HardwareAddress:%02X:%02X:%02X:%02X:%02X:%02X\n"
             "# Start:reset=%s,last_battery_mv=%s\n"
             "# Clock:none; ms counts from power-on\n"
             "# Cycle:every %lu ms, seven windows (rest, IR LED, rest, one core busy, rest, both, rest), "
             "each %lu ms settle then %lu ms of readings 1 ms apart\n"
             "# batt_mv = battery reading (G10, the charger's side of the power switch), mean of the four rest windows\n"
             "# dip_*_mv = how far the reading fell under that load, against the rest windows either side; "
             "big when the battery feeds the Cardputer, small on USB power\n"
             "# Rules:battery if the median of the last %d clean dip_both_mv >= %.1f; on USB power, "
             "charging below %.0f mV, otherwise full or switch off; a jump of %.0f mV between cycles restarts the check\n"
             "# usb_link = 1 while a computer is talking to it over USB (a wall plug gives 0)\n"
             "# screen = 1 if the screen was on at the end of the cycle; disturbed = 1 if a key or the screen "
             "changed during the cycle (its dips aren't used)\n"
             "cycle,ms,batt_mv,dip_ir_mv,dip_cpu_mv,dip_both_mv,usb_link,screen,disturbed,verdict\n",
             FIRMWARE, m[0], m[1], m[2], m[3], m[4], m[5], reset_text(esp_reset_reason()), last,
             (unsigned long)CYCLE_MS, (unsigned long)SETTLE_MS, (unsigned long)MEASURE_MS, DIP_KEEP, DIP_BATTERY_MV,
             FULL_MV, JUMP_MV);
    log_text(head);
}

static void log_cycle(void) {
    char line[160];
    snprintf(line, sizeof(line), "%lu,%lu,%.1f,%.2f,%.2f,%.2f,%d,%d,%d,%s\n", (unsigned long)g_cycle,
             (unsigned long)g_cycle_start_ms, g_level, g_dip[0], g_dip[1], g_dip[2], Serial.isPlugged() ? 1 : 0,
             g_screen_on ? 1 : 0, g_disturbed ? 1 : 0, VERDICT_LOG[g_verdict]);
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

static void poll_serial(void) {
    while(Serial.available() > 0) {
        char c = (char)Serial.read();
        if(c == '\r' || c == '\n') {
            g_serial_line[g_serial_len] = '\0';
            unsigned n = 0;
            if(strcmp(g_serial_line, "list") == 0) cmd_list();
            else if(sscanf(g_serial_line, "dump %u", &n) == 1) cmd_dump(n);
            else if(g_serial_len > 0) Serial.println("# commands: list, dump <n>");
            g_serial_len = 0;
        } else if(g_serial_len + 1 < sizeof(g_serial_line)) {
            g_serial_line[g_serial_len++] = c;
        }
    }
}

// ── Screen ──────────────────────────────────────────────────────────────

static void verdict_text(const char** title, const char** line, uint16_t* col) {
    switch(g_verdict) {
    case V_BATTERY:
        *title = "ON BATTERY";
        // A computer is talking to it, yet the battery is feeding it: the
        // port or cable can't supply enough.
        *line = Serial.isPlugged() ? "USB is in but not powering it" : "Running on its battery";
        *col = TFT_WHITE;
        return;
    case V_CHARGING:
        *title = "CHARGING";
        *line = "USB power, battery charging";
        *col = TFT_GREEN;
        return;
    case V_FULL:
        *title = "FULL";
        *line = "USB power, nearly or fully charged";
        *col = TFT_GREEN;
        return;
    case V_FULL_OR_OFF:
        *title = "FULL?";
        *line = "Full, or the switch is off";
        *col = TFT_YELLOW;
        return;
    case V_SWITCH_OFF:
        *title = g_off == OFF_JUMP ? "SWITCH OFF" : "SWITCH OFF?";
        *line = "Not charging: switch it ON";
        *col = TFT_RED;
        return;
    default:
        *title = "CHECKING";
        *line = "Measuring, about a minute";
        *col = TFT_LIGHTGREY;
        return;
    }
}

static void draw(void) {
    if(!g_screen_on) return;
    const char* title;
    const char* what;
    uint16_t col;
    verdict_text(&title, &what, &col);

    canvas.fillSprite(TFT_BLACK);
    canvas.setFont(&fonts::Font4);
    canvas.setTextColor(col);
    canvas.drawString(title, 0, 0);

    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);
    int y = 30;
    canvas.drawString(what, 0, y);
    y += 20;

    char line[64];
    if(isnan(g_level)) {
        snprintf(line, sizeof(line), "Battery: measuring");
    } else {
        float minutes = 0;
        float t = trend_mv(&minutes);
        if(isnan(t)) snprintf(line, sizeof(line), "Battery %.2f V", g_level / 1000.0f);
        else snprintf(line, sizeof(line), "Battery %.2f V  %+.0f mV in %.0f min", g_level / 1000.0f, t, minutes);
    }
    canvas.drawString(line, 0, y);
    y += 17;

    canvas.setTextColor(TFT_LIGHTGREY);
    if(!isnan(g_dip[2])) {
        snprintf(line, sizeof(line), "Dip %.1f mV (battery from %.0f)", g_dip[2], DIP_BATTERY_MV);
        canvas.drawString(line, 0, y);
    }
    y += 17;

    if(!g_sd_ok) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("NO SD CARD: not logging", 0, y);
    } else if(g_fd < 0) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("Could not create a log file", 0, y);
    } else {
        snprintf(line, sizeof(line), "%s  rows %lu%s", g_name, (unsigned long)g_rows,
                 g_write_errors ? "  WRITE ERRORS" : "");
        canvas.setTextColor(g_write_errors ? TFT_RED : TFT_LIGHTGREY);
        canvas.drawString(line, 0, y);
    }
    y += 17;

    canvas.setTextColor(TFT_DARKGREY);
    uint32_t off = off_after_ms();
    uint32_t on_for = millis() - g_screen_since;
    if(off && on_for < off) snprintf(line, sizeof(line), "Screen off in %lu s.  D: off now", (unsigned long)((off - on_for) / 1000 + 1));
    else snprintf(line, sizeof(line), "D: screen off.  Any key: on");
    canvas.drawString(line, 0, y);
    y += 17;

    // Plugged in while running on its battery, the Cardputer doesn't charge
    // (see README.md), so say how to start charging.
    if(g_verdict == V_BATTERY) {
        canvas.setTextColor(TFT_YELLOW);
        canvas.drawString("To charge: switch OFF, plug in, ON", 0, y);
    }

    canvas.pushSprite(0, 0);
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

    gpio_reset_pin(IR_PIN);
    gpio_set_direction(IR_PIN, GPIO_MODE_OUTPUT);
    gpio_set_drive_capability(IR_PIN, GPIO_DRIVE_CAP_3);
    gpio_set_level(IR_PIN, 0);
    analogSetPinAttenuation(BAT_PIN, ADC_11db);
    xTaskCreatePinnedToCore(spin_task, "spin", 2048, nullptr, 1, nullptr, 0);

    prefs.begin(NVS_SPACE, false);
    g_boot_last_mv = prefs.getInt(NVS_LAST_MV, -1);
    g_last_battery_mv = g_boot_last_mv;

    g_sd_ok = sd_mount();
    if(g_sd_ok) open_log();
    Serial.printf("[Battery] sd %s, log %s, last battery %d mV\n", g_sd_ok ? "ok" : "FAILED",
                  g_name[0] ? g_name : "none", g_boot_last_mv);
    g_screen_since = millis();
    draw();
    g_cycle_start_ms = millis();
}

void loop() {
    static uint32_t last_draw_ms = 0;
    uint32_t now = millis();
    if(now - g_cycle_start_ms >= CYCLE_MS || g_cycle == 0) {
        g_cycle_start_ms = now;
        g_cycle++;
        run_cycle();
        decide();
        log_cycle();
        draw();
        return;
    }
    poll_keys();
    poll_serial();
    uint32_t off = off_after_ms();
    if(g_screen_on && off && now - g_screen_since >= off) screen_off();
    if(now - last_draw_ms >= 1000) {
        last_draw_ms = now;
        draw();
    }
    delay(10);
}
