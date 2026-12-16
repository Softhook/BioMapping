#include "splash_chime.h"

#include <math.h>
#include <string.h>

#include "speaker_dsp.h"

#define PI_F          3.14159265358979323846f
#define PER_MS        (SPEAKER_SAMPLE_RATE / 1000U)
#define END_SAMPLE    (SPLASH_CHIME_END_MS * PER_MS)
// Each note swells in over 6 ms, so it starts without a click.
#define SWELL_SAMPLES (6U * PER_MS)
// The last of the ringing is eased down to exact silence.
#define EASE_SAMPLES  (150U * PER_MS)
// ~15 ms fade-out when the animation is skipped.
#define SKIP_FADE_STEP (1.0f / 720.0f)

// The first note's full height, of 32,767. Turn the chime up or down here.
// All four together stay under half of full, so nothing distorts.
#define LOUDNESS      14000.0f

// A quick rising G major chord of plain sine waves. They sit where the
// Cardputer's small speaker is clean: it is weak and buzzy below about 800 Hz,
// and loud notes much above 1600 Hz are shrill. The speaker plays higher notes
// louder, so they are struck more softly; the last one rings a little longer.
typedef struct {
    uint32_t t_ms;
    float    freq_hz;
    float    gain;
    float    ring_ms;  // time to fall to 37%
} ChimeNote;

static const ChimeNote NOTES[SPLASH_CHIME_NOTES] = {
    {SPLASH_CHIME_START_MS,        783.99f, 1.00f,  90.0f},  // G5
    {SPLASH_CHIME_START_MS +  85U, 987.77f, 0.80f,  90.0f},  // B5
    {SPLASH_CHIME_START_MS + 170U, 1174.66f, 0.65f, 90.0f},  // D6
    {SPLASH_CHIME_START_MS + 255U, 1567.98f, 0.50f, 160.0f}, // G6
};

void splash_chime_init(SplashChime* c) {
    if(!c) return;
    memset(c, 0, sizeof(*c));
    c->fade = 1.0f;
    for(size_t n = 0; n < SPLASH_CHIME_NOTES; n++) c->level[n] = NOTES[n].gain;
}

void splash_chime_render(SplashChime* c, int16_t* out, size_t count) {
    if(!c || !out) return;
    float step[SPLASH_CHIME_NOTES], decay[SPLASH_CHIME_NOTES];
    for(size_t n = 0; n < SPLASH_CHIME_NOTES; n++) {
        step[n] = 2.0f * PI_F * NOTES[n].freq_hz / (float)SPEAKER_SAMPLE_RATE;
        decay[n] = expf(-1.0f / (NOTES[n].ring_ms * (float)PER_MS));
    }

    for(size_t i = 0; i < count; i++) {
        if(!splash_chime_active(c)) {
            out[i] = 0;
            continue;
        }
        float mix = 0.0f;
        for(size_t n = 0; n < SPLASH_CHIME_NOTES; n++) {
            uint32_t start = NOTES[n].t_ms * PER_MS;
            if(c->played < start) break;
            uint32_t age = c->played - start;
            float swell = age >= SWELL_SAMPLES ? 1.0f
                          : 0.5f * (1.0f - cosf(PI_F * (float)age / (float)SWELL_SAMPLES));
            mix += sinf(c->phase[n]) * c->level[n] * swell;
            c->phase[n] += step[n];
            if(c->phase[n] >= 2.0f * PI_F) c->phase[n] -= 2.0f * PI_F;
            c->level[n] *= decay[n];
        }
        uint32_t left = END_SAMPLE - 1U - c->played;
        if(left < EASE_SAMPLES) {
            mix *= 0.5f * (1.0f - cosf(PI_F * (float)left / (float)EASE_SAMPLES));
        }
        out[i] = (int16_t)lroundf(LOUDNESS * mix * c->fade);
        if(c->fading_out) c->fade = c->fade > SKIP_FADE_STEP ? c->fade - SKIP_FADE_STEP : 0.0f;
        c->played++;
    }
}

void splash_chime_fade_out(SplashChime* c) {
    if(c) c->fading_out = true;
}

bool splash_chime_active(const SplashChime* c) {
    return c && c->played < END_SAMPLE && c->fade > 0.0f;
}
