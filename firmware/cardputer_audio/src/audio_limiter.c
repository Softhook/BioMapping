#include "audio_limiter.h"

#include <math.h>

void audio_limiter_init(AudioLimiter* lim, uint32_t sample_rate) {
    lim->env = 0.0f;
    lim->threshold = 16384.0f;  // -6.0 dBFS: normal speech passes untouched
    lim->ceiling = 28000.0f;    // -1.4 dBFS: safe ceiling well below 32767
    float sr = sample_rate > 0 ? (float)sample_rate : 16000.0f;
    // Fast ~0.5 ms attack catches sudden plosives/knocks; smooth ~150 ms release
    // avoids harsh distortion or pumping.
    lim->attack_coeff = expf(-1.0f / (0.0005f * sr));
    lim->release_coeff = expf(-1.0f / (0.150f * sr));
}

uint32_t audio_limiter_process(AudioLimiter* lim, int16_t* samples, size_t count) {
    uint32_t limited = 0;
    const float thresh = lim->threshold;
    const float ceil = lim->ceiling;
    const float knee_span = ceil - thresh;
    const float atk = lim->attack_coeff;
    const float rel = lim->release_coeff;
    float env = lim->env;

    for(size_t i = 0; i < count; i++) {
        float x = (float)samples[i];
        float ax = fabsf(x);

        if(ax > env) {
            env = atk * env + (1.0f - atk) * ax;
        } else {
            env = rel * env + (1.0f - rel) * ax;
        }

        // Compute smooth gain reduction whenever envelope or instantaneous
        // sample exceeds threshold.
        float peak = ax > env ? ax : env;
        float y = x;
        if(peak > thresh) {
            // Soft-knee asymptotic compression: maps [thresh, inf) -> [thresh, ceil)
            float over = peak - thresh;
            float target = thresh + knee_span * (over / (over + knee_span));
            float gain = target / peak;
            y = x * gain;
            limited++;
        }

        // Final safety clamp below full scale.
        if(y > ceil) y = ceil;
        else if(y < -ceil) y = -ceil;

        samples[i] = (int16_t)lrintf(y);
    }

    lim->env = env;
    return limited;
}
