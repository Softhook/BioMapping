#include "battery_rules.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

// The middle of up to BATTERY_KEEP values (n is at least 1).
static float median(const float* v, int n) {
    float s[BATTERY_KEEP];
    memcpy(s, v, sizeof(float) * (size_t)n);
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

// Adds x to the last BATTERY_KEEP values in v, dropping the oldest.
static void push_recent(float* v, int* n, float x) {
    if(*n == BATTERY_KEEP) {
        memmove(v, v + 1, sizeof(float) * (BATTERY_KEEP - 1));
        (*n)--;
    }
    v[(*n)++] = x;
}

static const BatteryTrendPoint* trend_back(const BatteryRules* r, int i) {
    return &r->trend[(r->trend_head + BATTERY_TREND_N - 1 - i) % BATTERY_TREND_N];
}

static void push_trend(BatteryRules* r, uint32_t ms, float level, bool screen_on) {
    if(r->trend_count > 0 && r->trend_screen != screen_on) r->trend_count = 0;
    if(r->trend_count > 0 && ms - trend_back(r, 0)->ms < BATTERY_TREND_GAP_MS) return;
    r->trend_screen = screen_on;
    r->trend[r->trend_head].ms = ms;
    r->trend[r->trend_head].mv = level;
    r->trend_head = (r->trend_head + 1) % BATTERY_TREND_N;
    if(r->trend_count < BATTERY_TREND_N) r->trend_count++;
}

// The direction in mV a minute: a straight line fitted through the points of
// the last BATTERY_SLOPE_WINDOW_MS. NAN until they cover
// BATTERY_SLOPE_SPAN_MS.
static float trend_slope(const BatteryRules* r) {
    if(r->trend_count < 3) return NAN;
    uint32_t newest = trend_back(r, 0)->ms;
    double st = 0, sv = 0;
    int n = 0;
    uint32_t oldest_age = 0;
    for(int i = 0; i < r->trend_count; i++) {
        const BatteryTrendPoint* p = trend_back(r, i);
        uint32_t age = newest - p->ms;
        if(age > BATTERY_SLOPE_WINDOW_MS) break;
        oldest_age = age;
        st += age;
        sv += p->mv;
        n++;
    }
    if(n < 3 || oldest_age < BATTERY_SLOPE_SPAN_MS) return NAN;
    double mt = st / n;
    double mv = sv / n;
    double sxx = 0, sxv = 0;
    for(int i = 0; i < n; i++) {
        const BatteryTrendPoint* p = trend_back(r, i);
        double dt = (double)(newest - p->ms) - mt;
        sxx += dt * dt;
        sxv += dt * (p->mv - mv);
    }
    // Ages count backwards in time, so the sign flips.
    return sxx > 0 ? (float)(-sxv / sxx * 60000.0) : NAN;
}

static void forget_charge(BatteryRules* r) {
    r->top = NAN;
    r->climb_mv = NAN;
    r->charge_done = false;
}

// On USB power with the switch on and the reading at BATTERY_FULL_MV or
// more: follows the charge until the charger stops.
static void follow_charge(BatteryRules* r, bool used, uint32_t now_ms) {
    if(!used || r->nlevels == 0) return;
    float m = median(r->levels, r->nlevels);
    if(isnan(r->top) || m > r->top) r->top = m;
    if(isnan(r->climb_mv) || m >= r->climb_mv + BATTERY_CLIMB_MV) {
        r->climb_mv = m;
        r->climb_ms = now_ms;
    }
    if(r->top >= BATTERY_STOP_TOP_MV && r->top - m >= BATTERY_STOP_FALL_MV) r->charge_done = true;
    if(now_ms - r->climb_ms >= BATTERY_FLAT_MS) r->charge_done = true;
}

static void start_rise_block(BatteryRules* r) {
    r->rise_n = 0;
    r->rise_sum = 0.0;
    r->rise_moves = 0.0;
}

static void forget_rise(BatteryRules* r) {
    start_rise_block(r);
    r->rise_prev = NAN;
    r->rise_count = 0;
}

// Full or switch off: true once the average reading of each
// BATTERY_RISE_BLOCK_MS has risen BATTERY_RISE_BLOCK_MV or more
// BATTERY_RISE_BLOCKS times in a row, with smooth readings. Then a battery is
// there and charging.
static bool rising_steadily(BatteryRules* r, const BatteryTest* t, bool used) {
    if(!used) return false;
    if(r->rise_n > 0 && t->screen_on != r->rise_screen) forget_rise(r);
    // A block ends with the first counted test after it; that test starts
    // the next block.
    if(r->rise_n > 0 && t->start_ms - r->rise_since >= BATTERY_RISE_BLOCK_MS) {
        bool smooth = r->rise_n >= 2 && r->rise_moves / (r->rise_n - 1) < BATTERY_RISE_SMOOTH_MV;
        if(r->rise_n < BATTERY_RISE_MIN_TESTS || !smooth) {
            forget_rise(r);
        } else {
            float avg = (float)(r->rise_sum / r->rise_n);
            if(!isnan(r->rise_prev) && avg - r->rise_prev >= BATTERY_RISE_BLOCK_MV) r->rise_count++;
            else r->rise_count = 0;
            r->rise_prev = avg;
            start_rise_block(r);
        }
    }
    if(r->rise_n == 0) {
        r->rise_since = t->start_ms;
        r->rise_screen = t->screen_on;
    } else {
        r->rise_moves += fabsf(t->level_mv - r->rise_last);
    }
    r->rise_last = t->level_mv;
    r->rise_sum += t->level_mv;
    r->rise_n++;
    return r->rise_count >= BATTERY_RISE_BLOCKS;
}

// Changes between these two need nothing doing, so they don't wake the
// screen.
static bool quiet_change(BatteryVerdict from, BatteryVerdict to) {
    return (from == BatteryCharging && to == BatteryFull) || (from == BatteryFull && to == BatteryCharging);
}

static void mark_switch_on(BatteryRules* r) {
    r->off = BatteryOffNone;
    r->switch_on_known = true;
}

static void mark_switch_off_seen(BatteryRules* r) {
    r->off = BatteryOffSeen;
    r->switch_on_known = false;
}

// The switch flipped (a move with USB power before and after, see
// BATTERY_STEP_MV): off if it was on, on if it was off. If it wasn't known
// either way, it still isn't.
static void switch_flipped(BatteryRules* r) {
    if(r->off == BatteryOffNone && r->switch_on_known) mark_switch_off_seen(r);
    else if(r->off != BatteryOffNone) mark_switch_on(r);
}

// A move of BATTERY_STEP_MV or more since the last counted test: the check
// starts again, and judge_move() settles the switch once two clean tests
// give the new level and power source.
static void start_move(BatteryRules* r) {
    // Noted on the first test of the move only, so a test the change fell
    // in the middle of doesn't replace the level before it.
    if(!r->move_pending) {
        r->move_pending = true;
        r->move_from = r->prev_level;
        r->move_power = r->power;
    }
    r->ndips = 0;
    r->nlevels = 0;
    r->power = BatteryPowerUnknown;
    r->trend_count = 0;
    r->slope = NAN;
    forget_charge(r);
    forget_rise(r);
}

// USB power or the battery, from the median dip and the direction. Rising
// doesn't count while held after a break (battery_rules_restart()).
static void decide_power(BatteryRules* r, uint32_t now_ms) {
    if(r->rise_held && (int32_t)(now_ms - r->rise_held_until) >= 0) r->rise_held = false;
    if(r->ndips < 2) return;
    float m = median(r->dips, r->ndips);
    if(m >= BATTERY_DIP_BATTERY_MV) r->power = BatteryPowerBattery;
    else if(m <= BATTERY_DIP_USB_MV) r->power = BatteryPowerUsb;
    else if(!r->rise_held && !isnan(r->slope) && r->slope >= BATTERY_RISE_MV_PER_MIN) r->power = BatteryPowerUsb;
    else if(!isnan(r->slope) && r->slope <= -BATTERY_FALL_MV_PER_MIN) r->power = BatteryPowerBattery;
    else if(r->power == BatteryPowerUnknown) r->power = BatteryPowerBattery;
    // Otherwise flat, or no direction yet: keeps the answer it has.
}

// A move is judged once there is an answer again (two clean tests at the new
// level). A big jump settles the switch whatever the power was before: up a
// lot means the switch went off with USB in (a battery can't rise that much
// by itself, and USB may have gone in only seconds before); down a lot means
// a battery is back. A smaller move with USB power before and after means
// the switch flipped. On the battery after a move, decide_verdict() settles
// the switch on.
static void judge_move(BatteryRules* r) {
    if(!r->move_pending || r->power == BatteryPowerUnknown || r->nlevels == 0) return;
    r->move_pending = false;
    float moved_by = median(r->levels, r->nlevels) - r->move_from;
    if(moved_by >= BATTERY_JUMP_MV) {
        mark_switch_off_seen(r);
    } else if(moved_by <= -BATTERY_JUMP_MV) {
        mark_switch_on(r);
    } else if(r->move_power == BatteryPowerUsb && r->power == BatteryPowerUsb &&
              fabsf(moved_by) >= BATTERY_STEP_MV) {
        switch_flipped(r);
    }
}

// The answer from the power, the level and what is known of the switch.
// Returns true when the switch is known to be on, so the level is worth
// remembering. *rose is set when a steady rise turned full or switch off into
// charging.
static bool decide_verdict(BatteryRules* r, const BatteryTest* t, bool used, bool* rose) {
    if(r->power == BatteryPowerUnknown) {
        r->verdict = BatteryChecking;
        return false;
    }
    if(!used) return false;
    if(r->power == BatteryPowerBattery) {
        r->verdict = BatteryOnBattery;
        mark_switch_on(r);
        forget_charge(r);
        return true;
    }
    if(t->level_mv < BATTERY_FULL_MV) {
        r->verdict = BatteryCharging;
        mark_switch_on(r);
        forget_charge(r);
        return true;
    }
    if(r->off == BatteryOffNone && r->switch_on_known) {
        follow_charge(r, used, t->start_ms);
        r->verdict = r->charge_done ? BatteryFull : BatteryCharging;
        return true;
    }
    // On USB power reading high, with nothing this power-on to say the switch
    // is on. If the battery was last seen low, it can't be full, so the
    // switch must be off.
    if(r->off == BatteryOffNone && r->last_battery_mv > 0 && r->last_battery_mv < BATTERY_LOW_BEFORE_MV) {
        r->off = BatteryOffOldReading;
    }
    // Full or switch off (unless confirmed switched off this power-on), until
    // a steady rise shows a battery charging.
    if(r->off != BatteryOffSeen && rising_steadily(r, t, used)) {
        mark_switch_on(r);
        follow_charge(r, used, t->start_ms);
        r->verdict = BatteryCharging;
        *rose = true;
        return true;
    }
    r->verdict = r->off != BatteryOffNone ? BatterySwitchOff : BatteryFullOrOff;
    forget_charge(r);
    return false;
}

// Resets the measurement and move state used to reach a verdict, while leaving
// what is remembered about the switch, saved level and `shown` untouched.
static void reset_checks(BatteryRules* r) {
    r->verdict = BatteryChecking;
    r->power = BatteryPowerUnknown;
    r->low = false;
    r->prev_level = NAN;
    r->ndips = 0;
    r->nlevels = 0;
    r->trend_count = 0;
    r->slope = NAN;
    r->move_pending = false;
    r->move_from = NAN;
    r->move_power = BatteryPowerUnknown;
    forget_charge(r);
    forget_rise(r);
}

void battery_rules_init(BatteryRules* r, int last_battery_mv) {
    memset(r, 0, sizeof(*r));
    r->shown = BatteryChecking;
    r->off = BatteryOffNone;
    r->last_battery_mv = last_battery_mv;
    reset_checks(r);
}

BatteryUpdate battery_rules_update(BatteryRules* r, const BatteryTest* t) {
    BatteryUpdate u = {0};
    u.used = !t->disturbed && t->spread_mv < BATTERY_SPREAD_MV;
    // Measured against the last test that counted, so a test the change
    // fell in the middle of doesn't hide the size of the change. A disturbed
    // test (screen switch or too few readings) can't be trusted to judge a
    // move either.
    float step = isnan(r->prev_level) ? 0.0f : t->level_mv - r->prev_level;
    u.moved = !t->disturbed && fabsf(step) >= BATTERY_STEP_MV;
    if(u.moved) start_move(r);
    if(u.used) {
        r->prev_level = t->level_mv;
        push_recent(r->dips, &r->ndips, t->dip_mv);
        push_recent(r->levels, &r->nlevels, t->level_mv);
        push_trend(r, t->start_ms, t->level_mv, t->screen_on);
        r->slope = trend_slope(r);
        decide_power(r, t->start_ms);
        judge_move(r);
    }

    BatteryVerdict was = r->verdict;
    bool rose = false;
    bool switch_on = decide_verdict(r, t, u.used, &rose);
    bool watching_rise =
        r->verdict == BatteryFullOrOff ||
        (r->verdict == BatterySwitchOff && r->off == BatteryOffOldReading);
    if(!watching_rise) forget_rise(r);
    // Saved at once when the answer changes, then every few minutes.
    if(switch_on && (r->verdict != was || ++r->save_count >= BATTERY_SAVE_EVERY)) {
        r->save_count = 0;
        r->last_battery_mv = (int)lroundf(t->level_mv);
        u.save = true;
        u.save_mv = r->last_battery_mv;
    }

    if(r->verdict == BatteryOnBattery) {
        if(u.used) {
            int pct = battery_pct(t->level_mv);
            if(pct >= 0 && pct < BATTERY_LOW_PCT) r->low = true;
            else if(pct >= BATTERY_LOW_CLEAR_PCT) r->low = false;
        }
    } else {
        r->low = false;
    }

    // Wake the screen when the answer changes, but not for "checking", not
    // between CHARGING and FULL, and not when a steady rise turns FULL? into
    // CHARGING (the screen looks full either way, and nothing needs doing).
    if(r->verdict != BatteryChecking && r->verdict != r->shown) {
        u.wake = !quiet_change(r->shown, r->verdict) && !rose;
        r->shown = r->verdict;
    }
    return u;
}

void battery_rules_restart(BatteryRules* r, uint32_t now_ms, uint32_t hold_rising_ms) {
    // Kept: off, switch_on_known, last_battery_mv, save_count, and shown (so
    // the same answer again doesn't wake the screen).
    reset_checks(r);
    r->rise_held = hold_rising_ms > 0;
    r->rise_held_until = now_ms + hold_rising_ms;
}

void battery_rules_forget_direction(BatteryRules* r) {
    r->trend_count = 0;
    r->slope = NAN;
    forget_rise(r);
}

bool battery_rules_wants_fast(const BatteryRules* r) {
    return r->power == BatteryPowerUnknown;
}

// The measured table (battery_rules.h), lowest reading first. From 4.05 V
// down to 3.70 V the battery falls in a straight line at a steady load;
// it flattens around 3.55-3.65 V, then drops steeply below 3.40 V.
static const struct {
    float mv;
    float pct;
} PCT_TABLE[] = {
    {3200.0f, 0.0f},  {3350.0f, 3.0f},  {3400.0f, 8.0f},  {3450.0f, 13.0f},
    {3500.0f, 19.0f}, {3550.0f, 29.0f}, {3600.0f, 39.0f}, {3650.0f, 48.0f},
    {3700.0f, 53.0f}, {4050.0f, 90.0f}, {4100.0f, 96.0f}, {4190.0f, 100.0f},
};
#define PCT_POINTS (sizeof(PCT_TABLE) / sizeof(PCT_TABLE[0]))

int battery_pct(float mv) {
    if(isnan(mv)) return -1;
    if(mv <= PCT_TABLE[0].mv) return 0;
    if(mv >= PCT_TABLE[PCT_POINTS - 1].mv) return 100;
    size_t i = 1;
    while(mv > PCT_TABLE[i].mv) i++;
    float k = (mv - PCT_TABLE[i - 1].mv) / (PCT_TABLE[i].mv - PCT_TABLE[i - 1].mv);
    float p = PCT_TABLE[i - 1].pct + k * (PCT_TABLE[i].pct - PCT_TABLE[i - 1].pct);
    return (int)lroundf(p);
}

bool battery_rules_low_for_recording(const BatteryRules* r, float level_mv, bool on_usb) {
    if(on_usb) return false;
    int pct = battery_pct(level_mv);
    bool level_low = pct >= 0 && pct < BATTERY_LOW_PCT;
    if(r->verdict == BatteryOnBattery) return r->low || level_low;
    return r->verdict == BatteryChecking && r->off == BatteryOffNone && level_low;
}

void battery_low_text(int pct, char* line1_out, size_t size, const char** line2) {
    if(pct < 0) {
        snprintf(line1_out, size, "It may run out during the");
        *line2 = "recording. Charge it first.";
        return;
    }
    int hours = pct * BATTERY_FULL_RECORDING_H / 100;
    if(hours == 0) snprintf(line1_out, size, "Under an hour of recording left.");
    else snprintf(line1_out, size, "About %d hour%s of recording left.", hours, hours == 1 ? "" : "s");
    *line2 = hours >= 2 ? "Charge it before a long walk." : "Charge it first.";
}

void battery_low_text_large(int pct, char* line1_out, size_t size, const char** line2) {
    if(pct < 0) {
        snprintf(line1_out, size, "It may run out");
        *line2 = "Charge it first.";
        return;
    }
    int hours = pct * BATTERY_FULL_RECORDING_H / 100;
    if(hours == 0) snprintf(line1_out, size, "Under an hour left");
    else snprintf(line1_out, size, "About %d hour%s left", hours, hours == 1 ? "" : "s");
    *line2 = hours >= 2 ? "Charge it soon." : "Charge it first.";
}

bool battery_rules_sleep_due(const BatteryRules* r, uint32_t idle_ms, bool on_usb, bool logging) {
    if(on_usb || logging) return false;
    bool battery = r->verdict == BatteryOnBattery || r->verdict == BatteryChecking;
    return battery && idle_ms >= BATTERY_IDLE_SLEEP_MS;
}

const char* battery_verdict_name(BatteryVerdict v) {
    switch(v) {
    case BatteryOnBattery: return "battery";
    case BatteryCharging: return "charging";
    case BatteryFull: return "full";
    case BatteryFullOrOff: return "full_or_switch_off";
    case BatterySwitchOff: return "switch_off";
    case BatteryChecking: break;
    }
    return "checking";
}

void battery_rules_describe(char* out, size_t size) {
    snprintf(out, size,
             "median of the last %d counted dips: at or under %.1f is USB power, at or over %.1f is the "
             "battery, in between rising at %.1f mV a minute or more is USB power, falling at %.1f or more is the "
             "battery, otherwise the answer it had (the battery if none); on USB power, charging below %.0f mV; "
             "at or above it with the switch known to be on, charging until the level falls %.0f mV below a top "
             "of %.0f mV or more, or hasn't climbed %.0f mV in %u min, then full; with the switch not known to be "
             "on, full or switch off, until the average of each %u min rises %.0f mV %d times in a row, the "
             "readings moving under %.0f mV a test on average (then charging); a move of %.0f mV restarts the "
             "check; a jump up of %.0f mV means the switch went off, down that much that it went on; a smaller "
             "move with USB power before and after means the switch flipped (off if it was on, on if it was off); "
             "the screen doesn't wake between charging and full, nor for a steady rise",
             BATTERY_KEEP, (double)BATTERY_DIP_USB_MV, (double)BATTERY_DIP_BATTERY_MV,
             (double)BATTERY_RISE_MV_PER_MIN, (double)BATTERY_FALL_MV_PER_MIN, (double)BATTERY_FULL_MV,
             (double)BATTERY_STOP_FALL_MV, (double)BATTERY_STOP_TOP_MV, (double)BATTERY_CLIMB_MV,
             (unsigned)(BATTERY_FLAT_MS / 60000u), (unsigned)(BATTERY_RISE_BLOCK_MS / 60000u),
             (double)BATTERY_RISE_BLOCK_MV, BATTERY_RISE_BLOCKS, (double)BATTERY_RISE_SMOOTH_MV,
             (double)BATTERY_STEP_MV, (double)BATTERY_JUMP_MV);
}

const char* screen_timeout_label(ScreenTimeout t) {
    switch(t) {
    case ScreenTimeout20s: return "20s";
    case ScreenTimeout60s: return "60s";
    case ScreenTimeoutOff: return "OFF";
    default: break;
    }
    return "20s";
}

uint32_t screen_timeout_ms(ScreenTimeout t) {
    switch(t) {
    case ScreenTimeout20s: return 20000u;
    case ScreenTimeout60s: return 60000u;
    case ScreenTimeoutOff: return 0u;
    default: break;
    }
    return 20000u;
}

uint32_t screen_timeout_menu_off_ms(ScreenTimeout t, BatteryVerdict verdict,
                                    BatteryOffEvidence off) {
    uint32_t base = screen_timeout_ms(t);
    if(base == 0u) return 0u;
    switch(verdict) {
    case BatteryOnBattery:
    case BatteryCharging:
    case BatteryFull:
        return base;
    case BatteryFullOrOff:
        return base > SCREEN_TIMEOUT_UNSURE_MS ? base : SCREEN_TIMEOUT_UNSURE_MS;
    case BatterySwitchOff:
        if(off != BatteryOffOldReading) return 0u;
        return base > SCREEN_TIMEOUT_UNSURE_MS ? base : SCREEN_TIMEOUT_UNSURE_MS;
    case BatteryChecking:
        break;
    }
    return 0u;
}
