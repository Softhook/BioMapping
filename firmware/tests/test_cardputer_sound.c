// Host tests for the Cardputer's beeps and its start-up chime:
//   cardputer/src/speaker_dsp.c       beeps and their loudness
//   cardputer/src/splash_chime.c      the start-up chime

#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cardputer/src/speaker_dsp.h"
#include "cardputer/src/splash_chime.h"

// How often a wave goes from below zero to zero or above: its cycles.
static int rises(const int16_t* s, size_t n) {
    int count = 0;
    for(size_t i = 1; i < n; i++) {
        if(s[i - 1] < 0 && s[i] >= 0) count++;
    }
    return count;
}

// Renders a beep into `out` in blocks, as cues_cardputer.cpp does, checks its
// length and returns its loudest sample.
static int32_t tone_peak(int16_t* out, float hz, uint32_t dur_ms, uint8_t vol) {
    SpeakerTone tone;
    speaker_tone_init(&tone, hz, dur_ms, vol);
    size_t total = 0, n = 0;
    while((n = speaker_tone_render(&tone, out + total, 256)) > 0) total += n;
    assert(total == (size_t)(dur_ms * SPEAKER_SAMPLE_RATE / 1000u));
    int32_t peak = 0;
    for(size_t i = 0; i < total; i++) {
        if(abs(out[i]) > peak) peak = abs(out[i]);
    }
    return peak;
}

static void test_speaker_dsp(void) {
    // Volume scaling: 0 -> silence, 128 -> ~half scale, 255 -> exact copy (in-place).
    int16_t s[4] = {0, 10000, -10000, 32767};
    int16_t out[4] = {};
    speaker_dsp_scale_mono(out, s, 4, 0);
    for(int i = 0; i < 4; i++) assert(out[i] == 0);
    speaker_dsp_scale_mono(out, s, 4, SPEAKER_MASTER_VOL);
    assert(out[0] == 0 && out[1] == 5019 && out[2] == -5019 && out[3] == 16447);
    speaker_dsp_scale_mono(s, s, 4, 255);
    assert(s[1] == 10000 && s[2] == -10000 && s[3] == 32767);

    // A beep: exact length, right pitch and loudness, and it swells in and
    // dies away over 2 ms (96 samples) instead of clicking.
    static int16_t tbuf[3000];
    assert(tone_peak(tbuf, 1000.0f, 50, SPEAKER_MASTER_VOL) == 16448);
    size_t total = 50u * SPEAKER_SAMPLE_RATE / 1000u;
    assert(rises(tbuf, total) == 50);  // 1000 Hz for 50 ms
    for(size_t i = 0; i < 96; i++) {
        double u = (double)i / 96.0;
        double limit = 16449.0 * 0.5 * (1.0 - cos(M_PI * u)) + 1.0;
        assert(abs(tbuf[i]) <= limit && abs(tbuf[total - 1 - i]) <= limit);
    }
    assert(tone_peak(tbuf, 2400.0f, 50, SPEAKER_MASTER_VOL) > 16400);
    assert(rises(tbuf, total) == 120);
    // Menu clicks are about 24 dB (16 times) quieter than alerts.
    assert(tone_peak(tbuf, 1000.0f, 50, SPEAKER_MENU_VOL) == 1028);
    // The GPS fanfare's top note uses the full range and keeps its pitch.
    int32_t full = tone_peak(tbuf, 2637.02f, 50, SPEAKER_FULL_VOL);
    assert(full > 32700 && full <= 32767);
    assert(rises(tbuf, total) == 132);
    printf("  speaker: loudness, click-free beeps: ok\n");
}

static int32_t loudest(const int16_t* s, uint32_t from_ms, uint32_t to_ms) {
    int32_t peak = 0;
    for(size_t i = from_ms * 48u; i < to_ms * 48u; i++) {
        if(abs(s[i]) > peak) peak = abs(s[i]);
    }
    return peak;
}

// How much of one pitch there is in s[from..from + n), as a sine's height.
static double tone_height(const int16_t* s, size_t from, size_t n, double hz) {
    double re = 0.0, im = 0.0;
    for(size_t i = 0; i < n; i++) {
        double w = 2.0 * M_PI * hz * (double)i / (double)SPEAKER_SAMPLE_RATE;
        double window = 1.0 - cos(2.0 * M_PI * (double)i / (double)n);
        re += s[from + i] * cos(w) * window;
        im += s[from + i] * sin(w) * window;
    }
    return 2.0 * sqrt(re * re + im * im) / (double)n;
}

static void test_splash_chime(void) {
    enum { BLOCK = 512, BLOCKS = 2000 * 48 / 512 };
    static int16_t one[BLOCK * BLOCKS];
    static int16_t chime[BLOCK * BLOCKS];

    // The same chime in one go and as the sound task plays it, 512 samples at
    // a time: where the blocks fall must not change it.
    SplashChime c;
    splash_chime_init(&c);
    splash_chime_render(&c, one, BLOCK * BLOCKS);
    splash_chime_init(&c);
    for(size_t b = 0; b < BLOCKS; b++) {
        assert(splash_chime_active(&c) == (b * BLOCK < SPLASH_CHIME_END_MS * 48u));
        splash_chime_render(&c, &chime[b * BLOCK], BLOCK);
    }
    assert(memcmp(one, chime, sizeof(one)) == 0);

    // Short, and clean: loud enough to hear but under half of full, dying away
    // to silence, with no click (a step bigger than its highest note makes).
    int32_t peak = loudest(chime, 0, 2000 - 16);
    assert(loudest(chime, 0, SPLASH_CHIME_START_MS) == 0);
    assert(peak > 10000 && peak < 16384);
    assert(loudest(chime, 1000, 1300) < peak / 10);
    assert(loudest(chime, SPLASH_CHIME_END_MS - 5, SPLASH_CHIME_END_MS) < 10);
    assert(loudest(chime, SPLASH_CHIME_END_MS, 2000 - 16) == 0);
    for(size_t i = 1; i < BLOCK * BLOCKS; i++) {
        assert(abs(chime[i] - chime[i - 1]) < (int32_t)(peak * 2.0 * M_PI * 1568.0 / 48000.0));
    }

    // The four notes are there, with next to nothing at the pitches that a
    // distorted one would add (two and three times the first and last notes).
    size_t at = 620u * 48u, n = 100u * 48u;
    const double notes[] = {783.99, 987.77, 1174.66, 1567.98};
    const double extra[] = {2351.97, 3135.96, 4703.94};
    double top = tone_height(chime, at, n, notes[3]);
    assert(top > 2000.0);
    for(int i = 0; i < 3; i++) assert(tone_height(chime, at, n, notes[i]) > 200.0);
    for(int i = 0; i < 3; i++) assert(tone_height(chime, at, n, extra[i]) < top / 500.0);

    // Skipping the animation at any point: silent within two blocks (21 ms),
    // and nothing more is played.
    for(uint32_t ms = 100; ms < SPLASH_CHIME_END_MS - 50; ms += 50) {
        splash_chime_init(&c);
        splash_chime_render(&c, one, ms * 48u);
        splash_chime_fade_out(&c);
        splash_chime_render(&c, one, 2 * BLOCK);
        for(size_t i = 0; i < 2 * BLOCK; i++) {
            int32_t full = abs(chime[ms * 48u + i]);
            assert(abs(one[i]) <= full * (720 - (int32_t)(i < 720 ? i : 720)) / 720 + 2);
        }
        assert(!splash_chime_active(&c));
        splash_chime_render(&c, one, 48000);
        assert(loudest(one, 0, 1000) == 0);
    }
    printf("  start-up chime: peak %d of 32767, clean, skips quietly: ok\n", (int)peak);
}

int main(void) {
    printf("Speaker DSP:\n");
    test_speaker_dsp();
    test_splash_chime();
    printf("All Cardputer sound tests passed.\n");
    return 0;
}
