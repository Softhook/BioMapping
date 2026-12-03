#pragma once

// The Bio Mapping board's GSR converter (ADS1115), read the same way as the
// main firmware: continuous, 860 readings a second, autoranging. It sits on
// its own I2C bus on EXT pins G5 (SDA) and G3 (SCL), as on the printed board.
//
// As in the main firmware, the converter is read in its own task, above the
// main loop, so a screen update or the SD card step never holds up a
// reading. The main loop calls gsr_tick_100ms() every 100 ms and
// gsr_second() once a second; everything else here is for the main loop too.

#include <stdint.h>

// Below this, a reading counts as nothing connected (open circuit).
static const float GSR_VALID_MIN_NS = 100.0f;

// The 0.5 V bias is accepted inside the same window as the main firmware
// (GSR_BIAS_MIN_V..GSR_BIAS_MAX_V in core/gsr_sensor.h).
static const float GSR_BIAS_MIN_MV = 450.0f;
static const float GSR_BIAS_MAX_MV = 550.0f;

// An open-circuit reading further from 0 than this fails: something is still
// connected, or current is leaking into the amplifier's input. The printed
// board reads under about 25 counts either way, and the prototype about -313
// (its older op-amp's input error; hardware/case/README.md, Test 4). 640
// counts is 5 mV at the converter, about 210 nS. The calibration wizard
// allows 2000 (CAL_ZERO_MAX_COUNTS in core/biomap_config.h, about 670 nS),
// which a small leak would pass.
static const float GSR_ZERO_MAX_COUNTS = 640.0f;

// With a fixed resistor in the cuff socket, the 100 ms values may jump about
// by at most this much within a second (highest minus lowest). It is judged
// in counts, the converter's own unit, because one count is worth more nS
// for small resistors (about 0.34 nS at 1 Mohm, 0.9 nS at 15k). The
// prototype on its own bus read about 3 to 5 counts; with a laptop charging
// on the same USB, 1 Mohm jumped about 54 counts (18 nS). 15 counts is about
// 5 nS for most resistors.
static const float GSR_NOISE_MAX_COUNTS = 15.0f;

struct GsrBoard {
    bool     bus_open = false;   // G5/G3 opened as an I2C bus
    bool     present = false;    // the ADS1115 answered
    uint8_t  pga = 2;            // the converter's current range
    // The last full second.
    float    ns = 0.0f;          // nS, zero removed
    float    raw_mean = 0.0f;    // counts, zero not removed
    float    noise_pp = 0.0f;    // highest minus lowest 100 ms value (nS); NAN if any was open circuit
    float    noise_pp_counts = 0.0f;  // the same in counts, open circuit or not; NAN if a 100 ms had no readings
    uint32_t reads_per_s = 0;
    float    bias_mv = 0.0f;     // NAN until measured
    // Since gsr_reset_counters().
    uint32_t errors = 0;         // failed I2C reads or writes
    uint32_t pga_changes = 0;
    uint32_t max_gap_us = 0;     // longest gap between two readings
    // The open-circuit zero. Kept only until the Cardputer restarts: it
    // belongs to the board, and the Cardputer may be fitted to another one.
    bool     zero_set = false;
    float    zero_counts = 0.0f;
};

const GsrBoard& gsr_board(void);

// Opens the bus and starts the reading task.
void gsr_begin(void);

// The mean of the last 100 ms in nS with the zero removed, or NAN if there
// were no readings or it was open circuit.
float gsr_tick_100ms(void);

void gsr_second(void);
void gsr_reset_counters(void);

// nS for a mean of raw counts, with the zero and the measured bias applied.
float gsr_counts_to_ns(float raw_counts);

// The nS an open-circuit reading of this many counts (either sign) stands
// for, with no zero removed: how big it is in the units the screen uses.
float gsr_offset_ns(float counts);

// Sets the open-circuit zero (counts).
void gsr_set_zero(float counts);

// Averaging the raw counts over whole seconds, for the zero and for the
// test steps. gsr_average_state(): 0 = still averaging, 1 = done (the mean
// in *counts), -1 = failed (a second with no readings), 2 = not started.
void gsr_average_start(int seconds);
int  gsr_average_state(float* counts);
int  gsr_average_seconds_left(void);
