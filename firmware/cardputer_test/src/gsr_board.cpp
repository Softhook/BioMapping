#include "gsr_board.h"

#include <M5Cardputer.h>
#include <Preferences.h>
#include <math.h>

// ── Pins and settings ───────────────────────────────────────────────────
// The bus pins match GSR_SDA_PIN / GSR_SCL_PIN in
// ../cardputer/src/gsr_cardputer.cpp. Ex_I2C is M5's driver for the ESP32's
// second I2C controller; M5 only points it at the Grove port and never
// starts it, so it is free for this.
static const int      SDA_PIN  = 5;
static const int      SCL_PIN  = 3;
static const uint8_t  ADS_ADDR = 0x48;
static const uint32_t I2C_FREQ = 400000;

// Same settings as the main firmware: continuous mode, 860 SPS, comparator
// off, AIN0–AIN1 differential, autoranging between pga 2 and 5.
static const uint8_t REG_CONV = 0x00;
static const uint8_t REG_CFG  = 0x01;
static const uint8_t CFG_LSB  = 0xE3;  // 860 SPS, comparator disabled
static const uint8_t MUX_DIFF_01 = 0;  // AIN0 − AIN1 (the GSR signal)
static const uint8_t MUX_AIN1    = 5;  // AIN1 against GND (the 0.5 V bias)

static const uint8_t  PGA_MIN = 2, PGA_MAX = 5, PGA_DEFAULT = 2;
static const int32_t  NORM_FACTOR[6] = {24, 16, 8, 4, 2, 1};  // to ±0.256 V counts
static const float    PGA_FSR_V[6]   = {6.144f, 4.096f, 2.048f, 1.024f, 0.512f, 0.256f};
static const int16_t  SATURATE_THRESH = 30000;
static const int16_t  LOW_THRESH      = 4096;
static const int      LOW_COUNT       = 5;
static const uint32_t SETTLE_US       = 4000;   // discard reads after a config change
static const uint32_t BIAS_EVERY_MS   = 2000;

static GsrBoard ads;
static Preferences prefs;

// Bias over 0.5 V, from the last bias inside the accepted window, as the
// main firmware uses it.
static float bias_scale = 1.0f;

static struct {
    uint8_t  low_run = 0;
    uint32_t settle_until_us = 0;
    uint32_t last_bias_ms = 0;
    uint32_t last_retry_ms = 0;
    uint32_t last_read_us = 0;    // 0 = don't count the next gap (config just changed)
    // This second.
    int64_t  sum_norm = 0;
    uint32_t n = 0;
    uint32_t reads = 0;
    // These 100 ms.
    int64_t  sum_norm_100 = 0;
    uint32_t n_100 = 0;
    // Spread of the 100 ms values within this second.
    float    sec_lo = INFINITY, sec_hi = -INFINITY;
    int      sec_valid = 0, sec_ticks = 0;
} st;

static struct {
    int   seconds = 0;
    int   left = 0;
    int   state = 2;
    float sum = 0.0f;
    float result = 0.0f;
} avg;

const GsrBoard& gsr_board(void) {
    return ads;
}

// Same formula as gsr_tia_counts_to_ns_at_bias() in core/gsr_sensor.h.
static float counts_to_ns(float counts, float scale) {
    if(counts <= 0.0f) return 0.0f;
    float max_counts = 319000.0f * scale;
    if(counts > max_counts) counts = max_counts;
    return (counts * 5000000.0f) / (15040000.0f * scale - counts * 47.0f);
}

float gsr_counts_to_ns(float raw_counts) {
    return counts_to_ns(raw_counts - (ads.zero_set ? ads.zero_counts : 0.0f), bias_scale);
}

static uint8_t cfg_msb(uint8_t mux, uint8_t pga) {
    return (uint8_t)(0x80u | (mux << 4) | (pga << 1));
}

static bool write_cfg(uint8_t mux, uint8_t pga) {
    uint8_t cfg[2] = {cfg_msb(mux, pga), CFG_LSB};
    return M5.Ex_I2C.writeRegister(ADS_ADDR, REG_CFG, cfg, 2, I2C_FREQ);
}

static bool read_conv(int16_t* out) {
    uint8_t b[2];
    if(!M5.Ex_I2C.readRegister(ADS_ADDR, REG_CONV, b, 2, I2C_FREQ)) return false;
    *out = (int16_t)((b[0] << 8) | b[1]);
    return true;
}

static void start_gsr(void) {
    if(write_cfg(MUX_DIFF_01, ads.pga)) {
        st.settle_until_us = micros() + SETTLE_US;
    } else {
        ads.errors++;
    }
    st.last_read_us = 0;
}

static void find_chip(void) {
    ads.present = ads.bus_open && M5.Ex_I2C.scanID(ADS_ADDR, I2C_FREQ);
    if(ads.present) {
        ads.pga = PGA_DEFAULT;
        start_gsr();
    }
}

void gsr_begin(void) {
    ads.bias_mv = NAN;
    ads.noise_pp = NAN;
    prefs.begin("devtest", false);
    if(prefs.isKey("zero")) {
        ads.zero_counts = prefs.getFloat("zero", 0.0f);
        ads.zero_set = true;
    }
    ads.bus_open = M5.Ex_I2C.begin(I2C_NUM_0, SDA_PIN, SCL_PIN);
    find_chip();
}

void gsr_set_zero(float counts) {
    ads.zero_counts = counts;
    ads.zero_set = true;
    prefs.putFloat("zero", counts);
}

// Switches to AIN1 against GND for one reading, then back to the GSR
// signal. The bias should be 3.3 V × 10k / 66k = 500 mV.
static void measure_bias(void) {
    const uint8_t pga = 3;  // ±1.024 V
    if(!write_cfg(MUX_AIN1, pga)) {
        ads.errors++;
        return;
    }
    delayMicroseconds(SETTLE_US);
    int16_t raw;
    if(read_conv(&raw)) {
        ads.bias_mv = raw * (PGA_FSR_V[pga] / 32768.0f) * 1000.0f;
        if(ads.bias_mv >= GSR_BIAS_MIN_MV && ads.bias_mv <= GSR_BIAS_MAX_MV) bias_scale = ads.bias_mv / 500.0f;
    } else {
        ads.errors++;
    }
    start_gsr();
}

void gsr_poll(void) {
    uint32_t now_ms = millis();
    if(!ads.present) {
        if(ads.bus_open && now_ms - st.last_retry_ms > 1000) {
            st.last_retry_ms = now_ms;
            find_chip();
        }
        return;
    }

    if(now_ms - st.last_bias_ms >= BIAS_EVERY_MS) {
        st.last_bias_ms = now_ms;
        measure_bias();
        return;
    }

    uint32_t now_us = micros();
    if((int32_t)(now_us - st.settle_until_us) < 0) return;

    int16_t raw;
    if(!read_conv(&raw)) {
        ads.errors++;
        return;
    }
    st.reads++;
    if(st.last_read_us && now_us - st.last_read_us > ads.max_gap_us) {
        ads.max_gap_us = now_us - st.last_read_us;
    }
    st.last_read_us = now_us;

    // Autoranging, same rules as the main firmware.
    int16_t mag = raw < 0 ? -raw : raw;
    if(mag >= SATURATE_THRESH && ads.pga > PGA_MIN) {
        ads.pga--;
        st.low_run = 0;
        ads.pga_changes++;
        start_gsr();
        return;
    }
    if(mag < LOW_THRESH && ads.pga < PGA_MAX) {
        if(++st.low_run >= LOW_COUNT) {
            ads.pga++;
            st.low_run = 0;
            ads.pga_changes++;
            start_gsr();
            return;
        }
    } else {
        st.low_run = 0;
    }

    int32_t norm = (int32_t)raw * NORM_FACTOR[ads.pga];
    st.sum_norm += norm;
    st.n++;
    st.sum_norm_100 += norm;
    st.n_100++;
}

float gsr_tick_100ms(void) {
    float ns = NAN;
    if(st.n_100 > 0) {
        float c = gsr_counts_to_ns((float)st.sum_norm_100 / (float)st.n_100);
        if(c >= GSR_VALID_MIN_NS) ns = c;
    }
    st.sum_norm_100 = 0;
    st.n_100 = 0;
    st.sec_ticks++;
    if(!isnan(ns)) {
        st.sec_valid++;
        if(ns < st.sec_lo) st.sec_lo = ns;
        if(ns > st.sec_hi) st.sec_hi = ns;
    }
    return ns;
}

static void average_second(bool had_readings) {
    if(avg.state != 0) return;
    if(!had_readings) {
        avg.state = -1;
        return;
    }
    avg.sum += ads.raw_mean;
    if(--avg.left > 0) return;
    avg.result = avg.sum / avg.seconds;
    avg.state = 1;
}

void gsr_second(void) {
    ads.reads_per_s = st.reads;
    st.reads = 0;
    bool had_readings = st.n > 0;
    if(had_readings) {
        ads.raw_mean = (float)st.sum_norm / (float)st.n;
        ads.ns = gsr_counts_to_ns(ads.raw_mean);
    } else {
        ads.raw_mean = 0.0f;
        ads.ns = 0.0f;
    }
    // Noise only when every 100 ms value in the second was a valid reading.
    ads.noise_pp = (st.sec_ticks > 0 && st.sec_valid == st.sec_ticks) ? st.sec_hi - st.sec_lo : NAN;
    st.sec_lo = INFINITY;
    st.sec_hi = -INFINITY;
    st.sec_valid = st.sec_ticks = 0;
    st.sum_norm = 0;
    st.n = 0;
    average_second(had_readings);
}

void gsr_reset_counters(void) {
    ads.errors = 0;
    ads.pga_changes = 0;
    ads.max_gap_us = 0;
}

void gsr_average_start(int seconds) {
    avg.seconds = avg.left = seconds;
    avg.sum = 0.0f;
    avg.state = 0;
}

int gsr_average_state(float* counts) {
    if(avg.state == 1 && counts) *counts = avg.result;
    return avg.state;
}

int gsr_average_seconds_left(void) {
    return avg.left;
}
