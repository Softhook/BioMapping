// Sound level maths for the sound logger: turns microphone samples into
// loudness numbers, one set per block. Plain C with no device calls, so
// tests/test_sound_level.c checks it on the Mac.
//
// All levels are in dB relative to full scale: 0 dB is the loudest pure
// tone the microphone path can carry without clipping, and quieter sounds
// are negative. They are not calibrated to real-world dB (dB SPL): that
// needs one fixed number added, found by comparing with a sound meter.

#ifndef SOUND_LEVEL_H
#define SOUND_LEVEL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// A sample this far from zero or further counts as clipped. M5Unified's
// microphone code limits samples to 16 inside the 16-bit range.
#define SOUND_CLIP_LEVEL 32700

typedef struct {
    float b0, b1, b2, a1, a2;
    float s1, s2;  // filter memory
} SoundBiquad;

typedef struct {
    // A-weighting: three filter stages and a gain that makes 1 kHz exactly 0 dB.
    SoundBiquad a_stage[3];
    float a_gain;
    // A gentle cut below 10 Hz for the unweighted level, so a leftover
    // steady offset from the microphone doesn't count as sound.
    float hp_r;
    float hp_x1, hp_y1;
    // The block so far.
    double sum_a, sum_z;  // sums of squares, samples scaled to +-1
    int32_t peak;         // largest distance from zero, in sample counts
    uint32_t clipped;
    uint32_t count;
    bool any_nonzero;
} SoundLevel;

typedef struct {
    bool silent;      // every sample was exactly 0 (the microphone warming up)
    float la_db;      // A-weighted level: how loud the block sounds to people
    float lz_db;      // unweighted level above 10 Hz: rumble, wind and handling count fully
    float peak_db;    // loudest single sample
    uint32_t clipped; // samples at the limit
    uint32_t samples;
} SoundLevelBlock;

// sample_rate in Hz. At 48000 Hz the A-weighting is within 0.5 dB of the
// standard curve up to 6.3 kHz and 0.6 dB at 8 kHz; at 16000 Hz it falls
// well short above 4 kHz.
void sound_level_init(SoundLevel* s, float sample_rate);

// Adds samples to the current block. The filters carry on across blocks.
void sound_level_add(SoundLevel* s, const int16_t* x, size_t n);

// Ends the current block: fills *out and starts the next block.
void sound_level_take(SoundLevel* s, SoundLevelBlock* out);

// The standard A-weighting curve (IEC 61672-1) at f Hz, in dB.
double sound_level_a_curve_db(double f);

// What the filter set up by sound_level_init() actually does at f Hz, in dB.
double sound_level_a_filter_db(const SoundLevel* s, float sample_rate, double f);

#ifdef __cplusplus
}
#endif

#endif
