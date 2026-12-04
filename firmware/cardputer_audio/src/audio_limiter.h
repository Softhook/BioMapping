#ifndef AUDIO_LIMITER_H
#define AUDIO_LIMITER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Fast-attack, smooth-release emergency peak limiter for 16-bit mono PCM.
// Normal speech below `threshold` passes through untouched (gain = 1.0).
// Sudden loud peaks above `threshold` are smoothly compressed so the output
// never hard-clips at +/-32767.
typedef struct {
    float env;           // smoothed peak envelope (in sample counts)
    float threshold;     // level where limiting starts (e.g. 16384 = -6 dBFS)
    float ceiling;       // hard upper bound (e.g. 28000 = -1.4 dBFS)
    float attack_coeff;  // per-sample attack coefficient
    float release_coeff; // per-sample release coefficient
} AudioLimiter;

void audio_limiter_init(AudioLimiter* lim, uint32_t sample_rate);

// Process `count` samples in place. Returns the number of samples where
// gain reduction was active (useful for status/monitoring).
uint32_t audio_limiter_process(AudioLimiter* lim, int16_t* samples, size_t count);

#ifdef __cplusplus
}
#endif

#endif
