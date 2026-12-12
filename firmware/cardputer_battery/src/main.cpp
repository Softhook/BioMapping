// Battery logger: a small test firmware for the Cardputer ADV. It shows on
// the screen whether the battery is charging, turns the screen off once that
// has settled, and saves the battery reading to the SD card about every 10 s,
// one file per power-on, so each Cardputer builds up its own charge and
// discharge curves. See README.md in this folder, and
// docs/findings/cardputer_charge_detection_2026_12_11.md for the tests behind
// it.
//
// The Cardputer can't ask its charger what it is doing: the charger chip's
// status pins aren't wired to anything, and nothing senses USB power. Three
// clues stand in for them:
//   - The battery reading (G10) is taken on the charger's side of the power
//     switch. With the switch off and USB in, it reads the charger's own
//     output, 4.15-4.3 V, whatever the battery holds.
//   - The load dip. Each cycle the firmware draws a little more current for a
//     moment and watches the reading. On battery, the battery feeds that load
//     and the reading dips. On USB power (computer or wall plug) USB feeds
//     it, the battery isn't in that path, and the reading hardly moves.
//     The extra load is the IR LED (invisible) and one busy processor core,
//     so it works with the screen off.
//   - The direction. Charging makes the reading rise; on battery it is flat
//     or falls. This settles the dips that land between the two clear bands,
//     as a wall charger that can't quite keep up, or a cable plugged in while
//     running, can give.
// When charging ends, the charger stops by itself and the reading falls back
// a little; that is when it says FULL.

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

#include "battery_icon.h"

#ifndef BATTERY_GIT_REV
#define BATTERY_GIT_REV "unknown"
#endif

static const char* const FIRMWARE = "battery-logger 0.6 (" BATTERY_GIT_REV ")";

// ── Pins ────────────────────────────────────────────────────────────────
// G10: the battery reading, through a 100k/100k divider, so the pin sees half.
static const int BAT_PIN = 10;
// G44: the IR LED, wired from the pin through 22 ohm to ground. Lit without
// the 38 kHz flicker remote controls use, so nothing reacts to it.
static const gpio_num_t IR_PIN = GPIO_NUM_44;

// ── Measuring ───────────────────────────────────────────────────────────
// A cycle is one test: the load (LED and core) off for HALF_MS, then on for
// HALF_MS, TEST_REPS times over, 1.2 s in all. In each half the reading is
// taken every 1 ms from SKIP_MS on. On battery, nine tenths of the dip has
// arrived 12 ms after the load comes on (measured), so the rest of the half
// sits at the new level. The dip is the mean of the "off" readings minus the
// mean of the "on" readings; because they take turns, a battery slowly rising
// or falling doesn't count as a dip.
static const uint32_t HALF_MS = 100;
static const uint32_t SKIP_MS = 16;
static const int TEST_REPS = 6;
static const uint32_t CYCLE_MS = 10000;      // once settled, a cycle starts every 10 s
static const uint32_t FAST_CYCLE_MS = 1500;  // while checking, cycles run back to back
// Between cycles, a quick reading this often. If it has moved STEP_MV from
// the last cycle, something changed (switch, cable), so a cycle starts now.
static const uint32_t WATCH_MS = 500;
static const int WATCH_READINGS = 32;
// A quick reading that moved, then a whole test that didn't: the reading is
// jumpy (with the switch off, some USB ports give a jumpy 4.28 V), and quick
// readings would start test after test. So they rest this long; the 10 s
// cycles still catch any real change.
static const uint32_t WATCH_PAUSE_MS = 60000;

// ── Deciding ────────────────────────────────────────────────────────────
// From the tests on two Cardputers (see the findings note): on battery the
// dip was 13-21 mV with a slower test and 13.6-15.3 mV with this one; on USB
// power usually 1-5 mV, but up to 10.4 mV on a wall charger that couldn't
// quite keep up. Plugged in while running (not charging) gave 9.4-11.2 mV.
// So a dip at or under DIP_USB_MV is USB power, at or over DIP_BATTERY_MV is
// the battery, and in between the direction of the reading decides.
static const float DIP_USB_MV = 7.0f;
static const float DIP_BATTERY_MV = 12.0f;
// In between: rising at least this fast means USB power, falling at least
// this fast means the battery. Charging rose 2-12 mV a minute at a half-full
// battery; on battery the reading falls. Close to full, charging rises under
// 1 mV a minute, and the dip reached 7-9.5 mV there on a wall charger, so a
// flat reading keeps whatever answer it already has. With no answer yet, in
// between means the battery straight away.
static const float RISE_MV_PER_MIN = 1.5f;
static const float FALL_MV_PER_MIN = 1.5f;
// The direction only counts once it covers this long, and uses at most the
// last SLOPE_WINDOW_MS. Shorter stretches are swayed by small wobbles.
static const uint32_t SLOPE_SPAN_MS = 120000;
static const uint32_t SLOPE_WINDOW_MS = 240000;
// On USB power, a reading under FULL_MV is always a battery charging. At or
// above it, it is a battery near the end of its charge, a full one, or the
// switch off (the charger's own output).
static const float FULL_MV = 4080.0f;
// The end of a charge. On two Cardputers charged overnight, the reading crept
// up to about 4.2 V, under 1 mV a minute for the last hour. When the charger
// stopped, it fell 10 mV within 5 minutes and stayed down. Before that it
// never fell more than 4.7 mV below its highest point, even with the screen
// coming on (which lowers it by about 4 mV). So FULL once the reading has
// fallen STOP_FALL_MV below the highest point of this charge, and that point
// reached STOP_TOP_MV.
static const float STOP_FALL_MV = 7.0f;
static const float STOP_TOP_MV = 4150.0f;
// Also FULL if the reading hasn't climbed CLIMB_MV in FLAT_MS: the charger
// isn't charging (switched on already full, or the fall was missed). Close
// to the end, charging still climbed 3 mV every 10-12 minutes.
static const float CLIMB_MV = 3.0f;
static const uint32_t FLAT_MS = 30UL * 60UL * 1000UL;
// A move this big from the last cycle means something changed (switch,
// cable): the check starts again. With USB power both before and after the
// move, it was the switch: charging moves the reading 12 mV a minute at
// most, and unplugging leaves the battery feeding it (a big dip). Near full
// the switch moves the reading only 30-90 mV (the switch-off level is
// 4.16 V, or a jumpy 4.28 V, and a full battery reads 4.19 V).
static const float STEP_MV = 30.0f;
// A jump up this big is the switch going off with USB in: the battery
// leaves, and the charger's own output is left. A battery can't rise that
// much by itself, so this holds whatever power it was on before.
static const float JUMP_MV = 100.0f;
// A cycle only counts if the "off" readings of its first and second half
// agree this closely. They don't when the switch or cable changes mid-cycle.
static const float SPREAD_MV = 15.0f;
// At start-up on USB and already at FULL_MV or more: if the battery was last
// seen below this with the switch on, it can't be full yet, so the switch is
// off.
static const float LOW_BEFORE_MV = 4000.0f;
static const int DIP_KEEP = 3;  // the decision uses the median of this many counted cycles

// ── Screen ──────────────────────────────────────────────────────────────
static const uint8_t BRIGHTNESS = 80;
static const uint32_t START_VIEW_MS = 3000;   // the big battery view, once the first answer is in
static const uint32_t START_VIEW_MAX_MS = 8000;  // ...but never longer than this after start-up
static const uint32_t CALM_OFF_MS = 20000;    // charging, full, on battery
// The header bar, in the main firmware's colours (ui_theme.h there).
static const uint16_t COL_HEADER_BG = 0x10A4;
static const uint16_t COL_HEADER_EDGE = 0x07FF;
static const uint16_t UI_GREY = 0x8410;
// The percentage: M5Stack's own straight line from 3.30 V (0%) to 4.10 V
// (100%), the same number the main firmware shows today. A real battery
// isn't a straight line; each Cardputer's own curve needs a discharge run.
static const float PCT_ZERO_MV = 3300.0f;
static const float PCT_FULL_MV = 4100.0f;
// On battery, red below LOW_PCT, and back to normal from LOW_CLEAR_PCT, so
// a reading on the line doesn't flick between the two.
static const int LOW_PCT = 20;
static const int LOW_CLEAR_PCT = 23;
static const uint32_t UNSURE_OFF_MS = 60000;  // "full?" and "switch off?"

// ── Files ───────────────────────────────────────────────────────────────
// Next to the main firmware's recordings, so its Wi-Fi Files page can fetch
// them: /sd/biomapping/battery_0001.csv, one per power-on. There is no clock,
// so rows count milliseconds from power-on.
static const char* const MOUNT = "/sd";
static const char* const LOG_DIR = "/sd/biomapping";
static const uint32_t SD_HZ = 25000000;

// The battery level last seen with the switch on (on battery, charging or
// full), kept across power-offs. While charging it reads up to 0.1 V above
// the battery's own level, which only ever makes it say FULL? where it could
// have said SWITCH OFF?. Forgotten after a start-up by USB (a flash): another
// firmware may have run and charged the battery since, and a stale low level
// would make it say SWITCH OFF with the switch on.
static const char* const NVS_SPACE = "battlog";
static const char* const NVS_LAST_MV = "last_mv";
static const uint32_t SAVE_LAST_EVERY = 30;  // cycles, about 5 minutes

enum Power { POWER_UNKNOWN, POWER_BATTERY, POWER_USB };
enum Verdict { V_CHECKING, V_BATTERY, V_CHARGING, V_FULL, V_FULL_OR_OFF, V_SWITCH_OFF };
// Why it thinks the switch is off: it saw it go off (a jump up, or a move on
// USB power while the switch was on), or the battery was last seen too low
// to be full.
enum OffEvidence { OFF_NONE, OFF_SEEN, OFF_OLD_READING };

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
static const char* g_why = "start";  // what started this cycle: start, timer, fast or step
static bool g_in_cycle = false;
static bool g_disturbed = false;  // a key or a screen change fell inside this cycle
static bool g_used = false;       // this cycle counted (rest windows agreed, nothing disturbed it)

static float g_level = NAN;       // battery reading, mV
static float g_prev_level = NAN;  // from the last cycle that counted
static float g_dip = NAN;
static float g_spread = NAN;      // how far apart the two rest windows were
static float g_slope = NAN;       // mV a minute, NAN until the trend is long enough
static float g_dips[DIP_KEEP];    // recent dips that counted, oldest first
static int g_ndips = 0;
static float g_levels[DIP_KEEP];  // recent levels that counted, oldest first
static int g_nlevels = 0;
static Power g_power = POWER_UNKNOWN;
static Verdict g_verdict = V_CHECKING;
static Verdict g_shown = V_CHECKING;  // the last settled verdict the screen woke for
static OffEvidence g_off = OFF_NONE;
// True once this power-on has shown the switch is on (it ran on its battery,
// or charged), until a jump up on USB power says it has gone off.
static bool g_switch_on_known = false;
static int g_last_battery_mv = -1;  // from NVS, then kept up to date while the switch is on
static int g_boot_last_mv = -1;     // as found in NVS at start-up, for the log
static bool g_boot_forgot = false;  // ...and forgotten, as it started by USB
static uint32_t g_save_count = 0;

// A move of STEP_MV or more, from the last counted level before it to the
// level once there is an answer again. It is judged then, not at once: the
// cycle the change falls in doesn't count, and it can take two cycles to
// tell USB power from the battery.
static bool g_move_pending = false;
static float g_move_from = NAN;             // the last counted level before the move
static Power g_move_power = POWER_UNKNOWN;  // the power answer before it
static bool g_move_jumped = false;          // a jump of JUMP_MV already settled the switch

// Quick readings rest after a false alarm (see WATCH_PAUSE_MS).
static bool g_watch_paused = false;
static uint32_t g_watch_paused_ms = 0;

// Following a charge, once the reading is at FULL_MV or more on USB power
// with the switch on. g_top is NAN when not following one. Levels here are
// the middle one of the last three counted cycles, so one odd reading can't
// move them.
static float g_top = NAN;         // highest level of this charge
static float g_climb_mv = NAN;    // the level it last climbed CLIMB_MV past
static uint32_t g_climb_ms = 0;   // ...and when
static bool g_charge_done = false;

// Levels of recent counted cycles, for the direction. Emptied when the check
// restarts, and when the screen turns on or off: the screen's own current
// shifts the reading on battery by a few mV, which would look like a trend.
struct TrendPoint {
    uint32_t ms;
    float mv;
};
// At most one point every TREND_GAP_MS, so the ring always spans
// SLOPE_WINDOW_MS, however fast the cycles run.
static const uint32_t TREND_GAP_MS = 5000;
static const int TREND_N = 49;
static TrendPoint g_trend[TREND_N];
static int g_trend_count = 0;
static int g_trend_head = 0;
static bool g_trend_screen = false;  // the screen state of the points in g_trend

static bool g_screen_on = true;
static uint32_t g_screen_since = 0;
static bool g_low = false;              // on battery and below LOW_PCT (see LOW_CLEAR_PCT)
static uint32_t g_first_answer_ms = 0;  // when the first answer came, 0 before
static bool g_start_view_done = false;  // the big start-up view has been shown
// For checking the pictures: a state forced over USB ("show"/"start"), or -1.
static int g_preview = -1;
static bool g_preview_start = false;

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

static void set_load(bool on) {
    g_spin.store(on);
    gpio_set_level(IR_PIN, on ? 1 : 0);
}

// ── Screen ──────────────────────────────────────────────────────────────

static void draw(void);
static void render(uint32_t now);

// Off means the light off and the screen's own chip (ST7789V2) asleep, which
// is what Display.sleep() does; Display.wakeup() undoes both, back at
// BRIGHTNESS. The chip's datasheet asks for 120 ms between a sleep and a
// wake command, and 5 ms after waking before it is sent anything else. The
// library doesn't wait, so these do. A wait only happens when the screen
// switches twice within 120 ms, and a switch already keeps that cycle from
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
    if(g_in_cycle) g_disturbed = true;
    draw();
}

static void screen_off(void) {
    if(!g_screen_on) return;
    chip_gap();
    M5Cardputer.Display.sleep();
    g_chip_switched_ms = millis();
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
    case V_SWITCH_OFF:  // stays on once it saw the switch go off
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

// ── Measuring ───────────────────────────────────────────────────────────

struct Sum {
    double mv = 0;
    uint32_t n = 0;
    float mean(void) const { return n ? (float)(2.0 * mv / n) : NAN; }  // x2: the divider halves it
};

// One half of the test: the load on or off for HALF_MS, reading every 1 ms
// once SKIP_MS has passed.
static void half(bool loaded, Sum* sum) {
    set_load(loaded);
    uint32_t t0 = millis();
    uint32_t last_keys = t0;
    while(millis() - t0 < HALF_MS) {
        if(millis() - t0 >= SKIP_MS) {
            sum->mv += analogReadMilliVolts(BAT_PIN);
            sum->n++;
        }
        if(millis() - last_keys >= 20) {
            last_keys = millis();
            poll_keys();
        }
        delayMicroseconds(1000);
    }
}

static void run_cycle(void) {
    g_in_cycle = true;
    g_disturbed = false;
    Sum rest_first, rest_second, loaded;
    for(int r = 0; r < TEST_REPS; r++) {
        half(false, r < TEST_REPS / 2 ? &rest_first : &rest_second);
        half(true, &loaded);
    }
    set_load(false);
    g_in_cycle = false;
    g_level = (rest_first.mean() + rest_second.mean()) / 2.0f;
    g_dip = g_level - loaded.mean();
    g_spread = fabsf(rest_first.mean() - rest_second.mean());
}

// A short reading between cycles, with no extra load.
static bool level_moved(void) {
    if(isnan(g_prev_level)) return false;
    double sum = 0;
    for(int i = 0; i < WATCH_READINGS; i++) {
        sum += analogReadMilliVolts(BAT_PIN);
        delayMicroseconds(1000);
    }
    return fabsf((float)(2.0 * sum / WATCH_READINGS) - g_prev_level) >= STEP_MV;
}

// ── Deciding ────────────────────────────────────────────────────────────

// The middle of up to DIP_KEEP values (n is at least 1).
static float median(const float* v, int n) {
    float s[DIP_KEEP];
    memcpy(s, v, sizeof(float) * n);
    for(int i = 1; i < n; i++) {
        for(int j = i; j > 0 && s[j - 1] > s[j]; j--) {
            float t = s[j];
            s[j] = s[j - 1];
            s[j - 1] = t;
        }
    }
    if(n % 2) return s[n / 2];
    return (s[n / 2 - 1] + s[n / 2]) / 2.0f;
}

// Adds x to the last DIP_KEEP values in v, dropping the oldest.
static void push_recent(float* v, int* n, float x) {
    if(*n == DIP_KEEP) {
        memmove(v, v + 1, sizeof(float) * (DIP_KEEP - 1));
        (*n)--;
    }
    v[(*n)++] = x;
}

static void push_trend(uint32_t ms, float level) {
    if(g_trend_count > 0 && g_trend_screen != g_screen_on) g_trend_count = 0;
    if(g_trend_count > 0 && ms - g_trend[(g_trend_head + TREND_N - 1) % TREND_N].ms < TREND_GAP_MS) return;
    g_trend_screen = g_screen_on;
    g_trend[g_trend_head] = {ms, level};
    g_trend_head = (g_trend_head + 1) % TREND_N;
    if(g_trend_count < TREND_N) g_trend_count++;
}

// The direction in mV a minute: a straight line fitted through the points of
// the last SLOPE_WINDOW_MS. NAN until they cover SLOPE_SPAN_MS.
static float trend_slope(void) {
    if(g_trend_count < 3) return NAN;
    uint32_t newest = g_trend[(g_trend_head + TREND_N - 1) % TREND_N].ms;
    double st = 0, sv = 0;
    int n = 0;
    uint32_t oldest_age = 0;
    for(int i = 0; i < g_trend_count; i++) {
        const TrendPoint& p = g_trend[(g_trend_head + TREND_N - 1 - i) % TREND_N];
        uint32_t age = newest - p.ms;
        if(age > SLOPE_WINDOW_MS) break;
        oldest_age = age;
        st += age;
        sv += p.mv;
        n++;
    }
    if(n < 3 || oldest_age < SLOPE_SPAN_MS) return NAN;
    double mt = st / n;
    double mv = sv / n;
    double sxx = 0, sxv = 0;
    for(int i = 0; i < n; i++) {
        const TrendPoint& p = g_trend[(g_trend_head + TREND_N - 1 - i) % TREND_N];
        double dt = (double)(newest - p.ms) - mt;
        sxx += dt * dt;
        sxv += dt * (p.mv - mv);
    }
    // Ages count backwards in time, so the sign flips.
    return sxx > 0 ? (float)(-sxv / sxx * 60000.0) : NAN;
}

static void save_last_battery(void) {
    g_last_battery_mv = (int)lroundf(g_level);
    prefs.putInt(NVS_LAST_MV, g_last_battery_mv);
}

// The battery level as a percentage, 0-100 (see PCT_ZERO_MV).
static int level_pct(float mv) {
    if(isnan(mv)) return -1;
    float p = (mv - PCT_ZERO_MV) / (PCT_FULL_MV - PCT_ZERO_MV) * 100.0f;
    if(p < 0.0f) p = 0.0f;
    if(p > 100.0f) p = 100.0f;
    return (int)lroundf(p);
}

static void forget_charge(void) {
    g_top = NAN;
    g_climb_mv = NAN;
    g_charge_done = false;
}

// On USB power with the switch on and the reading at FULL_MV or more:
// follows the charge until the charger stops.
static void follow_charge(void) {
    if(!g_used || g_nlevels == 0) return;
    float m = median(g_levels, g_nlevels);
    if(isnan(g_top) || m > g_top) g_top = m;
    if(isnan(g_climb_mv) || m >= g_climb_mv + CLIMB_MV) {
        g_climb_mv = m;
        g_climb_ms = g_cycle_start_ms;
    }
    if(g_top >= STOP_TOP_MV && g_top - m >= STOP_FALL_MV) g_charge_done = true;
    if(g_cycle_start_ms - g_climb_ms >= FLAT_MS) g_charge_done = true;
}

// Changes between these two need nothing doing, so they don't wake the
// screen.
static bool quiet_change(Verdict from, Verdict to) {
    return (from == V_CHARGING && to == V_FULL) || (from == V_FULL && to == V_CHARGING);
}

// The switch flipped (a move with USB power before and after, see STEP_MV):
// off if it was on, on if it was off. If it wasn't known either way, it
// still isn't.
static void switch_flipped(void) {
    if(g_off == OFF_NONE && g_switch_on_known) {
        g_off = OFF_SEEN;
        g_switch_on_known = false;
    } else if(g_off != OFF_NONE) {
        g_off = OFF_NONE;
        g_switch_on_known = true;
    }
}

// Returns true if the reading moved STEP_MV or more since the last counted
// cycle.
static bool decide(void) {
    g_used = !g_disturbed && g_spread < SPREAD_MV;
    // Measured against the last cycle that counted, so a cycle the change
    // fell in the middle of doesn't hide the size of the change.
    float step = isnan(g_prev_level) ? 0.0f : g_level - g_prev_level;
    const bool moved = fabsf(step) >= STEP_MV;
    if(moved) {
        // Noted on the first cycle of the move only, so a cycle the change
        // fell in the middle of doesn't replace the level before it.
        if(!g_move_pending) {
            g_move_pending = true;
            g_move_from = g_prev_level;
            g_move_power = g_power;
            g_move_jumped = false;
        }
        // Up a lot: the switch has just gone off with USB in (the battery
        // left, leaving the charger's own output). A battery can't rise that
        // much by itself, so this holds whatever the last answer was: USB
        // may have gone in only seconds before, too soon to have answered
        // USB. Down a lot: a battery is back, so the switch is on.
        if(step >= JUMP_MV) {
            g_off = OFF_SEEN;
            g_switch_on_known = false;
            g_move_jumped = true;
        }
        if(step <= -JUMP_MV) {
            g_off = OFF_NONE;
            g_switch_on_known = true;
            g_move_jumped = true;
        }
        g_ndips = 0;
        g_nlevels = 0;
        g_power = POWER_UNKNOWN;
        g_trend_count = 0;
        forget_charge();
    }
    if(g_used) {
        g_prev_level = g_level;
        push_recent(g_dips, &g_ndips, g_dip);
        push_recent(g_levels, &g_nlevels, g_level);
        push_trend(g_cycle_start_ms, g_level);
    }
    g_slope = trend_slope();
    if(g_ndips >= 2) {
        float m = median(g_dips, g_ndips);
        if(m >= DIP_BATTERY_MV) g_power = POWER_BATTERY;
        else if(m <= DIP_USB_MV) g_power = POWER_USB;
        else if(!isnan(g_slope) && g_slope >= RISE_MV_PER_MIN) g_power = POWER_USB;
        else if(!isnan(g_slope) && g_slope <= -FALL_MV_PER_MIN) g_power = POWER_BATTERY;
        else if(g_power == POWER_UNKNOWN) g_power = POWER_BATTERY;
        // Otherwise flat, or no direction yet: keeps the answer it has.
        // With no answer yet, in between means the battery at once. A
        // direction takes 2 minutes, and one Cardputer's battery dips only
        // 9-10 mV with the screen on, so waiting for it would leave it
        // checking that long at every start-up. If it is really charging,
        // the rise turns it to USB power.
    }
    // A move is judged once there is an answer again. With USB power before
    // and after, and no jump that already said which way, the switch
    // flipped. On the battery after it, the battery answer below settles
    // the switch.
    if(g_move_pending && g_power != POWER_UNKNOWN && g_nlevels > 0) {
        g_move_pending = false;
        float moved_by = median(g_levels, g_nlevels) - g_move_from;
        if(!g_move_jumped && g_move_power == POWER_USB && g_power == POWER_USB && fabsf(moved_by) >= STEP_MV) {
            switch_flipped();
        }
    }

    Verdict was = g_verdict;
    bool switch_on = true;
    if(g_power == POWER_UNKNOWN) {
        g_verdict = V_CHECKING;
        switch_on = false;
    } else if(g_power == POWER_BATTERY) {
        g_verdict = V_BATTERY;
        g_off = OFF_NONE;
        g_switch_on_known = true;
        forget_charge();
    } else if(g_level < FULL_MV) {
        g_verdict = V_CHARGING;
        g_off = OFF_NONE;
        g_switch_on_known = true;
        forget_charge();
    } else if(g_off == OFF_NONE && g_switch_on_known) {
        follow_charge();
        g_verdict = g_charge_done ? V_FULL : V_CHARGING;
    } else {
        // On USB power reading high, with nothing this power-on to say the
        // switch is on. If the battery was last seen low, it can't be full,
        // so the switch must be off.
        if(g_off == OFF_NONE && g_last_battery_mv > 0 && g_last_battery_mv < LOW_BEFORE_MV) g_off = OFF_OLD_READING;
        g_verdict = g_off != OFF_NONE ? V_SWITCH_OFF : V_FULL_OR_OFF;
        switch_on = false;
        forget_charge();
    }
    // Saved at once when the answer changes, then every few minutes.
    if(switch_on && (g_verdict != was || ++g_save_count % SAVE_LAST_EVERY == 0)) save_last_battery();

    if(g_verdict == V_BATTERY) {
        int pct = level_pct(g_level);
        if(pct < LOW_PCT) g_low = true;
        else if(pct >= LOW_CLEAR_PCT) g_low = false;
    } else {
        g_low = false;
    }
    if(g_verdict != V_CHECKING && g_first_answer_ms == 0) g_first_answer_ms = millis();

    // Wake the screen when the answer changes, but not for "checking", and
    // not between CHARGING and FULL.
    if(g_verdict != V_CHECKING && g_verdict != g_shown) {
        bool quiet = quiet_change(g_shown, g_verdict);
        g_shown = g_verdict;
        if(!quiet) screen_on();
    }
    return moved;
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
    char head[2800];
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
             "(spread under %.0f and no key or screen change during it)\n"
             "# slope_mv_min = direction of batt_mv over up to %lu s of counted cycles, blank until it covers %lu s; "
             "emptied when the screen turns on or off\n"
             "# top_mv = highest level of this charge (middle of the last 3 counted levels), followed on USB power "
             "with the switch on from %.0f mV; blank otherwise\n"
             "# Rules:median of the last %d counted dips: at or under %.1f is USB power, at or over %.1f is the "
             "battery, in between rising at %.1f mV a minute or more is USB power, falling at %.1f or more is the "
             "battery, otherwise the answer it had (the battery if none); on USB power, charging below %.0f mV; "
             "at or above it with the switch known to be on, charging until the level falls %.0f mV below a top "
             "of %.0f mV or more, or hasn't climbed %.0f mV in %lu min, then full; with the switch not known to be "
             "on, full or switch off; a move of %.0f mV restarts the check; a jump up of %.0f mV "
             "means the switch went off, down that much that it went on; a smaller move with USB power before "
             "and after means the switch flipped (off if it was on, on if it was off); the screen doesn't wake "
             "between charging and full\n"
             "# usb_link = 1 while a computer is talking to it over USB (a wall plug gives 0)\n"
             "# screen = 1 if the screen was on at the end of the cycle\n"
             "cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,top_mv,usb_link,screen,used,verdict\n",
             FIRMWARE, m[0], m[1], m[2], m[3], m[4], m[5], reset_text(esp_reset_reason()), last,
             g_boot_forgot ? 1 : 0, (unsigned long)HALF_MS, (unsigned long)HALF_MS, TEST_REPS, (unsigned long)SKIP_MS,
             (unsigned long)CYCLE_MS, (unsigned long)FAST_CYCLE_MS, STEP_MV, (unsigned long)(WATCH_PAUSE_MS / 1000),
             SPREAD_MV, (unsigned long)(SLOPE_WINDOW_MS / 1000),
             (unsigned long)(SLOPE_SPAN_MS / 1000), FULL_MV, DIP_KEEP, DIP_USB_MV, DIP_BATTERY_MV, RISE_MV_PER_MIN,
             FALL_MV_PER_MIN, FULL_MV, STOP_FALL_MV, STOP_TOP_MV, CLIMB_MV, (unsigned long)(FLAT_MS / 60000),
             STEP_MV, JUMP_MV);
    log_text(head);
}

static void log_cycle(void) {
    char slope[16] = "";
    if(!isnan(g_slope)) snprintf(slope, sizeof(slope), "%.2f", g_slope);
    char top[16] = "";
    if(!isnan(g_top)) snprintf(top, sizeof(top), "%.1f", g_top);
    char line[176];
    snprintf(line, sizeof(line), "%lu,%lu,%s,%.1f,%.2f,%.1f,%s,%s,%d,%d,%d,%s\n", (unsigned long)g_cycle,
             (unsigned long)g_cycle_start_ms, g_why, g_level, g_dip, g_spread, slope, top,
             Serial.isPlugged() ? 1 : 0, g_screen_on ? 1 : 0, g_used ? 1 : 0, VERDICT_LOG[g_verdict]);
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

// ── Screen ──────────────────────────────────────────────────────────────

// What the battery indicator shows, from the answer. FULL? shows as full:
// it only says that when the battery was last seen nearly full, so little is
// lost if the switch was really off, and it never asks for a switch that is
// already on to be flipped.
static BatteryShow battery_show(void) {
    switch(g_verdict) {
    case V_BATTERY: return g_low ? BATT_SHOW_LOW : BATT_SHOW_BATTERY;
    case V_CHARGING: return BATT_SHOW_CHARGING;
    case V_FULL:
    case V_FULL_OR_OFF: return BATT_SHOW_FULL;
    case V_SWITCH_OFF: return BATT_SHOW_TURN_ON;
    default: return BATT_SHOW_CHECKING;
    }
}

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
    return g_preview >= 0 ? (BatteryShow)g_preview : battery_show();
}

static void render(uint32_t now) {
    const BatteryShow show = current_show();
    int pct = level_pct(g_level);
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
    if(g_verdict == V_BATTERY && Serial.isPlugged()) snprintf(line, sizeof(line), "Switch OFF then ON to charge");
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);
    canvas.drawString(line, 6, 57);

    // The measurements behind it, for testing.
    canvas.setTextColor(UI_GREY);
    int y = 79;
    if(isnan(g_level)) {
        snprintf(line, sizeof(line), "Battery: measuring");
    } else if(isnan(g_slope)) {
        snprintf(line, sizeof(line), "Battery %.2f V", g_level / 1000.0f);
    } else {
        snprintf(line, sizeof(line), "Battery %.2f V, %+.1f mV/min", g_level / 1000.0f, g_slope);
    }
    canvas.drawString(line, 6, y);
    y += 17;
    if(!isnan(g_dip)) {
        snprintf(line, sizeof(line), "Dip %.1f mV (USB <%.0f, batt >%.0f)", g_dip, DIP_USB_MV, DIP_BATTERY_MV);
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

    gpio_reset_pin(IR_PIN);
    gpio_set_direction(IR_PIN, GPIO_MODE_OUTPUT);
    gpio_set_drive_capability(IR_PIN, GPIO_DRIVE_CAP_3);
    gpio_set_level(IR_PIN, 0);
    analogSetPinAttenuation(BAT_PIN, ADC_11db);
    xTaskCreatePinnedToCore(spin_task, "spin", 2048, nullptr, 1, nullptr, 0);

    prefs.begin(NVS_SPACE, false);
    g_boot_last_mv = prefs.getInt(NVS_LAST_MV, -1);
    // Started by USB: just flashed (see NVS_SPACE). Removed, not just ignored,
    // so a power-off before the next save doesn't bring it back.
    g_boot_forgot = g_boot_last_mv > 0 && esp_reset_reason() == ESP_RST_USB;
    if(g_boot_forgot) prefs.remove(NVS_LAST_MV);
    g_last_battery_mv = g_boot_forgot ? -1 : g_boot_last_mv;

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
    // Fast until it has an answer, or has three dips and is waiting for the
    // direction (which takes minutes, so fast cycles wouldn't help).
    bool fast = g_power == POWER_UNKNOWN && g_ndips < DIP_KEEP;
    uint32_t period = fast ? FAST_CYCLE_MS : CYCLE_MS;
    const char* why = nullptr;
    bool from_watch = false;
    if(g_watch_paused && now - g_watch_paused_ms >= WATCH_PAUSE_MS) g_watch_paused = false;
    if(g_cycle == 0) why = "start";
    else if(now - g_cycle_start_ms >= period) why = fast ? "fast" : "timer";
    else if(!g_watch_paused && now - last_watch_ms >= WATCH_MS) {
        last_watch_ms = now;
        from_watch = level_moved();
        if(from_watch) why = "step";
    }
    if(why) {
        g_why = why;
        g_cycle_start_ms = now;
        g_cycle++;
        run_cycle();
        bool moved = decide();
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
