#include "speaker_dsp.h"

#include <math.h>
#include <string.h>

#define TWO_PI_F 6.28318530717958647692f
#define PI_F     3.14159265358979323846f

// 2 ms edge ramp at 48 kHz eliminates start/end clicks on cue notes.
#define TONE_FADE_SAMPLES 96U

static int16_t clamp_i16(float x) {
    if(x > 32767.0f) return 32767;
    if(x < -32767.0f) return -32767;
    return (int16_t)lroundf(x);
}

void speaker_dsp_scale_mono(int16_t* dst, const int16_t* src, size_t count, uint8_t vol_0_255) {
    if(!dst || !src || count == 0) return;
    if(vol_0_255 == 255) {
        if(dst != src) memmove(dst, src, count * sizeof(int16_t));
        return;
    }
    if(vol_0_255 == 0) {
        memset(dst, 0, count * sizeof(int16_t));
        return;
    }
    int32_t scale = (int32_t)vol_0_255;
    for(size_t i = 0; i < count; i++) {
        dst[i] = (int16_t)(((int32_t)src[i] * scale) / 255);
    }
}

void speaker_tone_init(SpeakerTone* t, float freq_hz, uint32_t dur_ms, uint8_t vol_0_255) {
    if(!t) return;
    memset(t, 0, sizeof(*t));
    if(freq_hz <= 0.0f || dur_ms == 0 || vol_0_255 == 0) return;
    t->phase = 0.0f;
    t->phase_inc = TWO_PI_F * freq_hz / (float)SPEAKER_SAMPLE_RATE;
    t->amp = 32767.0f * ((float)vol_0_255 / 255.0f);
    t->total_samples = (size_t)(((uint64_t)dur_ms * (uint64_t)SPEAKER_SAMPLE_RATE) / 1000ULL);
    t->fade_samples = TONE_FADE_SAMPLES;
    if(t->fade_samples > t->total_samples / 2U) {
        t->fade_samples = t->total_samples / 2U;
    }
}

size_t speaker_tone_render(SpeakerTone* t, int16_t* out, size_t max_samples) {
    if(!t || !out || max_samples == 0 || t->sample_idx >= t->total_samples) return 0;
    size_t rem = t->total_samples - t->sample_idx;
    size_t n = rem < max_samples ? rem : max_samples;

    for(size_t i = 0; i < n; i++) {
        size_t idx = t->sample_idx++;
        float env = 1.0f;
        if(t->fade_samples > 0) {
            if(idx < t->fade_samples) {
                float u = (float)idx / (float)t->fade_samples;
                env = 0.5f * (1.0f - cosf(PI_F * u));
            } else if(idx >= t->total_samples - t->fade_samples) {
                float u = (float)(t->total_samples - 1U - idx) / (float)t->fade_samples;
                env = 0.5f * (1.0f - cosf(PI_F * u));
            }
        }
        out[i] = clamp_i16(sinf(t->phase) * t->amp * env);
        t->phase += t->phase_inc;
        if(t->phase >= TWO_PI_F) t->phase -= TWO_PI_F;
    }
    return n;
}
