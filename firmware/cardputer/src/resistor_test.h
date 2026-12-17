#pragma once

// The GSR Resistor Test (Options > GSR Calibration > Resistor Test): the user
// connects 23 known resistors one at a time, 4.7 kΩ to 9 MΩ, and the Cardputer
// measures each and saves a CSV file of how far out it reads. Before them come
// two steps with no resistor, which should both read 0: one with nothing
// plugged in, and one with only the leads, to show what the leads add.
// scripts/make_error_svg.py draws a graph from the file.
//
// A measurement starts by itself once the right resistor is connected and the
// reading has stopped moving. Enter starts it where the reading can't tell:
// with no resistor, for a resistor that reads far out, and for one that has
// just been measured or stopped, which is still connected.
//
// Plain C, host-tested (tests/test_resistor_test.c): the steps, the checks
// and the file. The sensor, the screen and the details of this Cardputer are
// in resistor_test_cardputer.cpp.
//
// A reading goes through the same steps as a recording: the saved calibration
// is in use, and the 0.5 V bias is measured just before. Each one is the mean
// of RESISTOR_TEST_READ_TICKS readings, with none left out. The steps with no
// resistor are worked out here from the sensor's counts, as its own reading
// stops at 0 and would hide a zero that is too low.
//
// A reading that looks wrong is never dropped or put right here. The user is
// asked, and can measure again or keep it; a kept one has a note in the file.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "biomap_cues.h"
#include "biomap_format.h"   // CalDwell
#include "biomap_session.h"  // SessionKey

#ifdef __cplusplus
extern "C" {
#endif

#define RESISTOR_TEST_POINTS 25
// Places in the list. From 10k to 1M the error goes with the reading, so the
// worst is judged in percent. Above, it is a few nS whatever the reading. 4.7k
// is left out of both: it reads far above any skin, to show how the sensor
// does near its limit.
#define RESISTOR_TEST_OPEN      0
#define RESISTOR_TEST_LEADS     1
#define RESISTOR_TEST_FIRST_PCT 3
#define RESISTOR_TEST_LAST_PCT  18

// Ticks, at TICK_HZ (10 a second). Two seconds for the sensor to settle on
// the right range (and for the key's click to die away), the bias check and
// what it leaves behind, then 10 s of readings.
#define RESISTOR_TEST_SETTLE_TICKS 20
#define RESISTOR_TEST_READ_TICKS   100
#define RESISTOR_TEST_TICKS \
    (RESISTOR_TEST_SETTLE_TICKS + CAL_POST_BIAS_FLUSH_TICKS + RESISTOR_TEST_READ_TICKS)

// A measurement starts by itself when the reading is within
// RESISTOR_TEST_WRONG_PCT of the right one, and for this long has moved by
// less than the larger of these two. Fingers still holding the resistor
// conduct too, and move it by more.
#define RESISTOR_TEST_STEADY_TICKS 20
#define RESISTOR_TEST_STEADY_NS    10.0f
#define RESISTOR_TEST_STEADY_PCT   0.1f

// Further out than this means the wrong resistor is connected: the closest
// two in the list (47k and 56k) are 16 % apart.
#define RESISTOR_TEST_WRONG_PCT 10.0f
// With no resistor, further from 0 than this means something is connected (9M
// reads 111 nS) or the calibration isn't this board's.
#define RESISTOR_TEST_WRONG_OPEN_NS 20.0f
// Noisier than both of these is called unsteady: a fixed amount, which
// matters for high resistors, and a share of the reading, for low ones.
#define RESISTOR_TEST_UNSTEADY_NS  CAL_NOISE_ACCEPTABLE_NS
#define RESISTOR_TEST_UNSTEADY_PCT 0.5f

#define RESISTOR_TEST_NAME_MAX 48  // the file's name

typedef struct {
    const char* name;  // "10k", "1.5M"; "open" and "leads" for no resistor
    uint32_t    ohms;  // 0 = no resistor
} ResistorTestValue;

extern const ResistorTestValue resistor_test_values[RESISTOR_TEST_POINTS];

static inline bool resistor_test_no_resistor(int index) {
    return resistor_test_values[index].ohms == 0;
}

// What a perfect sensor would read, in nS.
float resistor_test_expected_ns(int index);

typedef enum {
    ResistorTestChoose,     // connect a resistor; the reading is live
    ResistorTestMeasuring,
    ResistorTestCheck,      // the reading looks wrong: again, or keep it?
    ResistorTestEnd,        // the results: save?
    ResistorTestDiscard,    // really throw them away?
    ResistorTestSaved,
} ResistorTestStep;

typedef enum {
    ResistorDoubtNone,
    ResistorDoubtWrong,     // over RESISTOR_TEST_WRONG_PCT (or _OPEN_NS) out
    ResistorDoubtUnsteady,
    ResistorDoubtSensor,    // it stopped answering, or the bias was out of range
} ResistorTestDoubt;

typedef struct {
    bool              done;
    ResistorTestDoubt doubt;
    float             reading_ns;
    float             noise_ns;  // standard deviation of the readings
    float             counts;    // mean sensor counts before any calibration
    float             bias_v;    // NAN if it couldn't be measured
    uint8_t           pga;       // the sensor's range, as in the debug columns
    uint32_t          at_s;      // finished this long after the test began
} ResistorTestResult;

typedef struct {
    ResistorTestStep   step;
    int                index;  // which resistor
    uint32_t           start_ms;
    float              cal_gain;         // the calibration in use: 1 and 0
    float              cal_zero_counts;  // without one
    float              live_ns;
    uint32_t           steady_ticks;  // the reading has been right and steady this long
    float              steady_low;    // and has stayed between these two
    float              steady_high;
    bool               stopped;       // by Esc: not again until it's disconnected, or Enter
    uint32_t           ticks;        // of the measurement going on
    bool               sensor_lost;  // during it
    CalDwell           ns;
    CalDwell           counts;
    ResistorTestResult latest;  // being measured, or what ResistorTestCheck asks about
    ResistorTestResult results[RESISTOR_TEST_POINTS];
} ResistorTest;

// With the calibration the sensor is using (1 and 0 without one).
void resistor_test_init(ResistorTest* t, uint32_t now_ms, float cal_gain, float cal_zero_counts);

typedef enum {
    ResistorTestKeyIgnored,
    ResistorTestKeyHandled,
    ResistorTestKeySave,   // save the file, then call resistor_test_saved()
    ResistorTestKeyLeave,  // close the test
} ResistorTestKeyResult;

// Enter, Back, Left and Right. `cue` is the sound to play, if the key wasn't
// ignored; with ResistorTestKeySave the caller picks it.
ResistorTestKeyResult resistor_test_key(ResistorTest* t, SessionKey key, BioMapCue* cue);

// The file is on the card.
void resistor_test_saved(ResistorTest* t);

// True while the measurement will start by itself when the resistor is right.
bool resistor_test_starts_itself(const ResistorTest* t);

// True if the live reading is close enough for the resistor asked for.
bool resistor_test_looks_right(const ResistorTest* t);

// True while the sensor should be read and passed to resistor_test_tick().
static inline bool resistor_test_reading(const ResistorTest* t) {
    return t->step == ResistorTestChoose || t->step == ResistorTestMeasuring;
}

typedef struct {
    bool    ok;      // the sensor is answering
    float   ns;
    float   counts;
    uint8_t pga;
} ResistorTestReading;

typedef enum {
    ResistorTestTickOn,        // carry on
    ResistorTestTickStarted,   // it has started measuring by itself: play `cue`
    ResistorTestTickBias,      // measure the bias now, then resistor_test_bias()
    ResistorTestTickFinished,  // play `cue`
} ResistorTestTickResult;

// One reading, TICK_HZ times a second. No sound may play while measuring.
ResistorTestTickResult resistor_test_tick(ResistorTest* t, const ResistorTestReading* r,
                                          uint32_t now_ms, BioMapCue* cue);

// What the bias check read, NAN if it failed.
void resistor_test_bias(ResistorTest* t, float volts);

// Seconds left of the measurement going on, rounded up.
uint32_t resistor_test_seconds_left(const ResistorTest* t);

int   resistor_test_count(const ResistorTest* t);
float resistor_test_error_ns(const ResistorTestResult* r, int index);
float resistor_test_error_pct(const ResistorTestResult* r, int index);  // not for no resistor

// The measured resistor from `first` to `last` (places in the list) that is
// furthest out, in percent or in nS; -1 if none has been measured.
int resistor_test_worst(const ResistorTest* t, int first, int last, bool in_pct);

// ── The file ────────────────────────────────────────────────────────────

// Which Cardputer, board, firmware and calibration the readings came from. A
// text that is NULL or empty is written as "unknown".
typedef struct {
    const char* started;           // "2026-12-17 14:32:05"
    const char* device_name;       // "Cardputer"
    const char* own_name;          // "scary-cozy"
    const char* hardware_address;
    const char* processor;
    const char* firmware;
    const char* gps_chip_id;
    const char* sensor;
    float       reads_per_s;
    float       reads_ok_pct;
    bool        cal_active;
    BioMapCalibration cal;         // if cal_active
    const char* battery_state;     // as in the USB status line
    float       battery_mv;        // NAN if not known
    int         battery_pct;       // -1 if not known
    bool        usb_link;          // a computer was talking to it over USB
} ResistorTestInfo;

// Enough for resistor_test_text() with every row and the longest details.
#define RESISTOR_TEST_TEXT_MAX 5120

// Writes the whole file's text to `out`. Returns its length, or -1 if it
// didn't fit.
int resistor_test_text(const ResistorTest* t, const ResistorTestInfo* info, char* out, size_t cap);

// Saves the text as a new file in the folder `dir`, under the next free name:
// "gsr_test_scary-cozy_0001.csv". True once it is on the card, with its name
// in `name`. If the card fails, nothing is left behind that the card lets us
// delete, and it can be called again.
bool resistor_test_save(const char* dir, const char* own_name, const char* text, size_t len,
                        char name[RESISTOR_TEST_NAME_MAX]);

#ifdef __cplusplus
}
#endif
