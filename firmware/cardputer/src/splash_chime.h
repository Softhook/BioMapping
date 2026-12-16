#pragma once

// The start-up chime: four quick, quiet notes as the start-up animation opens
// (splash_cardputer.cpp). Plain C with no hardware headers, so the host tests
// can run it.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SPLASH_CHIME_NOTES     4U
#define SPLASH_CHIME_START_MS  350U
#define SPLASH_CHIME_END_MS    1300U

typedef struct {
    uint32_t played;      // samples rendered so far
    float    fade;        // 1 until splash_chime_fade_out(), then down to 0
    bool     fading_out;
    float    phase[SPLASH_CHIME_NOTES];
    float    level[SPLASH_CHIME_NOTES];  // of each note as it dies away
} SplashChime;

void splash_chime_init(SplashChime* c);
// Renders the next `count` samples at SPEAKER_SAMPLE_RATE.
void splash_chime_render(SplashChime* c, int16_t* out, size_t count);
// Fades the sound out over about 15 ms, for a skipped animation.
void splash_chime_fade_out(SplashChime* c);
// The chime is still to come or still sounding.
bool splash_chime_active(const SplashChime* c);

#ifdef __cplusplus
}
#endif
