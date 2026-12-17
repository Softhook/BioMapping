#include "resistor_test.h"

#include <errno.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "card_file.h"
#include "gsr_sensor.h"  // gsr_bias_in_range(), gsr_tia_counts_to_ns()

const ResistorTestValue resistor_test_values[RESISTOR_TEST_POINTS] = {
    {"open", 0},       {"leads", 0},
    {"4.7k", 4700},    {"10k", 10000},    {"15k", 15000},    {"22k", 22000},
    {"33k", 33000},    {"47k", 47000},    {"56k", 56000},    {"68k", 68000},
    {"82k", 82000},    {"100k", 100000},  {"150k", 150000},  {"200k", 200000},
    {"270k", 270000},  {"330k", 330000},  {"470k", 470000},  {"680k", 680000},
    {"1M", 1000000},   {"1.5M", 1500000}, {"2.2M", 2200000}, {"3.3M", 3300000},
    {"4.7M", 4700000}, {"6.8M", 6800000}, {"9M", 9000000},
};

float resistor_test_expected_ns(int index) {
    return resistor_test_no_resistor(index) ? 0.0f : 1e9f / (float)resistor_test_values[index].ohms;
}

void resistor_test_init(ResistorTest* t, uint32_t now_ms, float cal_gain, float cal_zero_counts) {
    *t = (ResistorTest){.step = ResistorTestChoose, .start_ms = now_ms,
                        .cal_gain = cal_gain, .cal_zero_counts = cal_zero_counts};
}

// ── Keys ────────────────────────────────────────────────────────────────

static void choose(ResistorTest* t, int index) {
    t->step = ResistorTestChoose;
    t->index = index;
    t->steady_ticks = 0;
    t->stopped = false;
}

static void start_measuring(ResistorTest* t) {
    t->step = ResistorTestMeasuring;
    t->ticks = 0;
    t->sensor_lost = false;
    t->latest = (ResistorTestResult){.bias_v = NAN};
    cal_dwell_init(&t->ns);
    cal_dwell_init(&t->counts);
}

// Takes the latest reading, then goes to the next resistor without one. Any
// before this one were passed over on purpose.
static void accept(ResistorTest* t) {
    t->results[t->index] = t->latest;
    for(int i = t->index + 1; i < RESISTOR_TEST_POINTS; i++) {
        if(!t->results[i].done) {
            choose(t, i);
            return;
        }
    }
    t->step = ResistorTestEnd;
}

ResistorTestKeyResult resistor_test_key(ResistorTest* t, SessionKey key, BioMapCue* cue) {
    const bool ok = key == SessionKeyOk;
    const bool back = key == SessionKeyBack;
    *cue = back ? BioMapCueBack : BioMapCueClick;
    switch(t->step) {
    case ResistorTestChoose:
        if(ok) {
            start_measuring(t);
        } else if(back) {
            if(resistor_test_count(t) == 0) return ResistorTestKeyLeave;
            t->step = ResistorTestEnd;
        } else if(key == SessionKeyLeft && t->index > 0) {
            choose(t, t->index - 1);
        } else if(key == SessionKeyRight && t->index < RESISTOR_TEST_POINTS - 1) {
            choose(t, t->index + 1);
        } else {
            return ResistorTestKeyIgnored;
        }
        return ResistorTestKeyHandled;

    case ResistorTestMeasuring:
        if(!back) return ResistorTestKeyIgnored;
        choose(t, t->index);
        t->stopped = true;
        return ResistorTestKeyHandled;

    case ResistorTestCheck:
        if(ok || back) {
            choose(t, t->index);
        } else if(key == SessionKeyRight) {
            accept(t);
        } else {
            return ResistorTestKeyIgnored;
        }
        return ResistorTestKeyHandled;

    case ResistorTestEnd:
        if(ok) return ResistorTestKeySave;
        if(back) {
            t->step = ResistorTestDiscard;
        } else if(key == SessionKeyLeft) {
            choose(t, t->index);
        } else {
            return ResistorTestKeyIgnored;
        }
        return ResistorTestKeyHandled;

    case ResistorTestDiscard:
        if(ok) {
            *cue = BioMapCueReset;
            return ResistorTestKeyLeave;
        }
        if(!back) return ResistorTestKeyIgnored;
        t->step = ResistorTestEnd;
        return ResistorTestKeyHandled;

    case ResistorTestSaved:
        return ok || back ? ResistorTestKeyLeave : ResistorTestKeyIgnored;
    }
    return ResistorTestKeyIgnored;
}

void resistor_test_saved(ResistorTest* t) {
    t->step = ResistorTestSaved;
}

// ── Measuring ───────────────────────────────────────────────────────────

bool resistor_test_starts_itself(const ResistorTest* t) {
    return t->step == ResistorTestChoose && !resistor_test_no_resistor(t->index) &&
           !t->results[t->index].done && !t->stopped;
}

bool resistor_test_looks_right(const ResistorTest* t) {
    float expected = resistor_test_expected_ns(t->index);
    return !resistor_test_no_resistor(t->index) &&
           fabsf(t->live_ns - expected) <= expected * RESISTOR_TEST_WRONG_PCT / 100.0f;
}

// One live reading while choosing: true when it is time to start.
static bool right_and_steady(ResistorTest* t, bool sensor_ok) {
    bool right = sensor_ok && resistor_test_looks_right(t);
    if(sensor_ok && !right) t->stopped = false;  // disconnected since Esc
    if(!right || !resistor_test_starts_itself(t)) {
        t->steady_ticks = 0;
        return false;
    }
    float ns = t->live_ns;
    float most = fmaxf(RESISTOR_TEST_STEADY_NS,
                       resistor_test_expected_ns(t->index) * RESISTOR_TEST_STEADY_PCT / 100.0f);
    if(t->steady_ticks == 0 || fmaxf(ns, t->steady_high) - fminf(ns, t->steady_low) > most) {
        t->steady_ticks = 0;
        t->steady_low = t->steady_high = ns;
    }
    t->steady_low = fminf(ns, t->steady_low);
    t->steady_high = fmaxf(ns, t->steady_high);
    return ++t->steady_ticks >= RESISTOR_TEST_STEADY_TICKS;
}

static ResistorTestDoubt doubt_latest(const ResistorTest* t) {
    const ResistorTestResult* r = &t->latest;
    if(t->sensor_lost || !gsr_bias_in_range(r->bias_v)) return ResistorDoubtSensor;
    bool right = resistor_test_no_resistor(t->index)
        ? fabsf(r->reading_ns) <= RESISTOR_TEST_WRONG_OPEN_NS
        : fabsf(resistor_test_error_pct(r, t->index)) <= RESISTOR_TEST_WRONG_PCT;
    if(!right) return ResistorDoubtWrong;
    float share = resistor_test_expected_ns(t->index) * RESISTOR_TEST_UNSTEADY_PCT / 100.0f;
    if(r->noise_ns > RESISTOR_TEST_UNSTEADY_NS && r->noise_ns > share) return ResistorDoubtUnsteady;
    return ResistorDoubtNone;
}

// The reading with the calibration in use, but below 0 if it is: the sensor's
// own stops at 0. Only for no resistor: so close to 0, the 0.5 V bias being a
// few mV out changes nothing that shows.
static float ns_from_counts(const ResistorTest* t, float counts) {
    float c = counts - t->cal_zero_counts;
    return copysignf(gsr_tia_counts_to_ns(fabsf(c)), c) * t->cal_gain;
}

ResistorTestTickResult resistor_test_tick(ResistorTest* t, const ResistorTestReading* r,
                                          uint32_t now_ms, BioMapCue* cue) {
    const float ns = resistor_test_no_resistor(t->index) ? ns_from_counts(t, r->counts) : r->ns;
    t->live_ns = ns;
    if(t->step == ResistorTestChoose && right_and_steady(t, r->ok)) {
        start_measuring(t);
        // Two notes, unlike the one at the end: let go of the resistor.
        *cue = BioMapCueRecordingStarted;
        return ResistorTestTickStarted;
    }
    if(t->step != ResistorTestMeasuring) return ResistorTestTickOn;

    t->ticks++;
    if(t->ticks < RESISTOR_TEST_SETTLE_TICKS) return ResistorTestTickOn;
    if(t->ticks == RESISTOR_TEST_SETTLE_TICKS) return ResistorTestTickBias;
    // The sensor was reading the bias: its last few readings aren't all of
    // the resistor yet.
    if(t->ticks <= RESISTOR_TEST_SETTLE_TICKS + CAL_POST_BIAS_FLUSH_TICKS) return ResistorTestTickOn;

    if(r->ok) {
        cal_dwell_add(&t->ns, ns, -INFINITY, INFINITY);
        cal_dwell_add(&t->counts, r->counts, -INFINITY, INFINITY);
    } else {
        t->sensor_lost = true;
    }
    if(t->ticks < RESISTOR_TEST_TICKS) return ResistorTestTickOn;

    t->latest.done = true;
    t->latest.reading_ns = t->ns.mean;
    t->latest.noise_ns = cal_dwell_std(&t->ns);
    t->latest.counts = t->counts.mean;
    t->latest.pga = r->pga;
    t->latest.at_s = (now_ms - t->start_ms) / 1000u;
    t->latest.doubt = doubt_latest(t);
    if(t->latest.doubt != ResistorDoubtNone) {
        t->step = ResistorTestCheck;
        *cue = BioMapCueError;
    } else {
        accept(t);
        *cue = t->step == ResistorTestEnd ? BioMapCueSuccess : BioMapCueConfirm;
    }
    return ResistorTestTickFinished;
}

void resistor_test_bias(ResistorTest* t, float volts) {
    t->latest.bias_v = volts;
}

uint32_t resistor_test_seconds_left(const ResistorTest* t) {
    return (RESISTOR_TEST_TICKS - t->ticks + TICK_HZ - 1) / TICK_HZ;
}

// ── Results ─────────────────────────────────────────────────────────────

int resistor_test_count(const ResistorTest* t) {
    int n = 0;
    for(int i = 0; i < RESISTOR_TEST_POINTS; i++) n += t->results[i].done;
    return n;
}

float resistor_test_error_ns(const ResistorTestResult* r, int index) {
    return r->reading_ns - resistor_test_expected_ns(index);
}

float resistor_test_error_pct(const ResistorTestResult* r, int index) {
    return 100.0f * resistor_test_error_ns(r, index) / resistor_test_expected_ns(index);
}

int resistor_test_worst(const ResistorTest* t, int first, int last, bool in_pct) {
    int worst = -1;
    float most = 0.0f;
    for(int i = first; i <= last; i++) {
        const ResistorTestResult* r = &t->results[i];
        if(!r->done) continue;
        float e = fabsf(in_pct ? resistor_test_error_pct(r, i) : resistor_test_error_ns(r, i));
        if(worst < 0 || e > most) {
            worst = i;
            most = e;
        }
    }
    return worst;
}

// ── The file ────────────────────────────────────────────────────────────

typedef struct {
    char*  out;
    size_t cap;
    size_t len;
    bool   full;
} Text;

__attribute__((format(printf, 2, 3)))
static void add(Text* x, const char* fmt, ...) {
    if(x->full) return;
    va_list args;
    va_start(args, fmt);
    int n = vsnprintf(x->out + x->len, x->cap - x->len, fmt, args);
    va_end(args);
    if(n < 0 || (size_t)n >= x->cap - x->len) {
        x->full = true;
    } else {
        x->len += (size_t)n;
    }
}

static const char* known(const char* text) {
    return text && text[0] ? text : "unknown";
}

static const char* note_of(ResistorTestDoubt doubt) {
    switch(doubt) {
    case ResistorDoubtNone:     return "";
    case ResistorDoubtWrong:    return "far out";
    case ResistorDoubtUnsteady: return "unsteady";
    case ResistorDoubtSensor:   return "sensor fault";
    }
    return "";
}

int resistor_test_text(const ResistorTest* t, const ResistorTestInfo* info, char* out, size_t cap) {
    Text x = {.out = out, .cap = cap};
    add(&x, "# GSR Resistor Test:v2\n");
    add(&x, "# TestStarted:%s\n", known(info->started));
    // The lines a recording also has read the same there
    // (core/biomap_session.c, docs/csv_schema.md).
    add(&x, "# DeviceName:%s\n", known(info->device_name));
    add(&x, "# OwnName:%s\n", known(info->own_name));
    add(&x, "# HardwareAddress:%s\n", known(info->hardware_address));
    add(&x, "# Processor:%s\n", known(info->processor));
    add(&x, "# Firmware:%s\n", known(info->firmware));
    add(&x, "# GPSChipID:%s\n", known(info->gps_chip_id));
    add(&x, "# GSR Sensor:%s,reads_per_s:%.0f,reads_ok_pct:%.1f\n", known(info->sensor),
        (double)info->reads_per_s, (double)info->reads_ok_pct);
    char cal[160] = "# GSR Calibration: none\n";
    if(info->cal_active && biomap_format_gsr_cal_line(cal, sizeof(cal), &info->cal) < 0) return -1;
    add(&x, "%s", cal);
    add(&x, "# Battery at start:%s", known(info->battery_state));
    if(!isnan(info->battery_mv)) add(&x, ",mv:%.0f", (double)info->battery_mv);
    if(info->battery_pct >= 0) add(&x, ",pct:%d", info->battery_pct);
    add(&x, ",usb_link:%d\n", info->usb_link ? 1 : 0);
    add(&x, "# Measured:%d of %d\n", resistor_test_count(t), RESISTOR_TEST_POINTS);
    add(&x,
        "# Method:resistors connected by hand; each row is the mean of %d readings over %d s\n"
        "# expected_ns = 1e9 / ohms; noise_ns = standard deviation of those readings; counts = the "
        "sensor's mean count before the calibration; bias_mv = the 0.5 V supply, measured just before; "
        "pga = the sensor's range; at_s = seconds since the test began; note = kept although it was far "
        "out (over %.0f %%, or %.0f nS with no resistor), unsteady, or the sensor had a fault\n"
        "# open = nothing plugged in; leads = the leads plugged in, with no resistor. Both should read 0\n",
        RESISTOR_TEST_READ_TICKS, RESISTOR_TEST_READ_TICKS / TICK_HZ, (double)RESISTOR_TEST_WRONG_PCT,
        (double)RESISTOR_TEST_WRONG_OPEN_NS);
    add(&x, "resistor,ohms,expected_ns,reading_ns,error_ns,error_pct,noise_ns,counts,bias_mv,pga,at_s,note\n");
    for(int i = 0; i < RESISTOR_TEST_POINTS; i++) {
        const ResistorTestResult* r = &t->results[i];
        if(!r->done) continue;
        char bias[16] = "";
        if(!isnan(r->bias_v)) snprintf(bias, sizeof(bias), "%.2f", (double)(r->bias_v * 1000.0f));
        // No resistor has no ohms, and no percentage of 0.
        char ohms[12] = "", pct[16] = "";
        double expected = 0.0;
        if(!resistor_test_no_resistor(i)) {
            // In double, so the last decimal written is right.
            expected = 1e9 / (double)resistor_test_values[i].ohms;
            snprintf(ohms, sizeof(ohms), "%lu", (unsigned long)resistor_test_values[i].ohms);
            snprintf(pct, sizeof(pct), "%.3f", 100.0 * ((double)r->reading_ns - expected) / expected);
        }
        add(&x, "%s,%s,%.2f,%.2f,%.2f,%s,%.3f,%.1f,%s,%u,%lu,%s\n", resistor_test_values[i].name, ohms,
            expected, (double)r->reading_ns, (double)r->reading_ns - expected, pct, (double)r->noise_ns,
            (double)r->counts, bias, (unsigned)r->pga, (unsigned long)r->at_s, note_of(r->doubt));
    }
    return x.full ? -1 : (int)x.len;
}

bool resistor_test_save(const char* dir, const char* own_name, const char* text, size_t len,
                        char name[RESISTOR_TEST_NAME_MAX]) {
    CardFile f = CARD_FILE_CLOSED;
    char path[96];
    bool made = false;
    for(unsigned n = 1; n <= 9999 && !made; n++) {
        int a = snprintf(name, RESISTOR_TEST_NAME_MAX, "gsr_test_%s_%04u.csv", own_name, n);
        int b = snprintf(path, sizeof(path), "%s/%s", dir, name);
        if(a < 0 || a >= RESISTOR_TEST_NAME_MAX || b < 0 || b >= (int)sizeof(path)) return false;
        made = card_file_open_new(&f, path);
        if(!made && errno != EEXIST) return false;
    }
    if(!made) return false;
    bool ok = card_file_write(&f, text, len) == len && card_file_sync(&f);
    card_file_close(&f);
    if(!ok) unlink(path);
    return ok;
}
