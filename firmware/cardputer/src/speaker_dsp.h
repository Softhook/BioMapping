#pragma once

// Pure-C audio synthesis and mixing helpers for the Cardputer ADV's direct
// ES8311 + I2S speaker driver (48 kHz, 16-bit mono PCM).
// Plain C with no hardware headers so the host test suite can verify it.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SPEAKER_SAMPLE_RATE    48000U
// Master loudness matching M5Cardputer.Speaker.setVolume(128) (half scale,
// bench-tested to avoid coupling into the GSR reading).
#define SPEAKER_MASTER_VOL     128U
// As loud as the speaker goes, for the GPS ready fanfare only. It may go above
// the master level because it never plays during a recording, and an armed
// recording waits GSR_TONE_SETTLE_MS after it (session_cardputer.cpp).
#define SPEAKER_FULL_VOL       255U
// Menu click loudness (matches M5Unified's quadratic MENU_CHANNEL_VOLUME = 64:
// (64/255)^2 * 128 ≈ 8, -24 dB below alert tones).
#define SPEAKER_MENU_VOL       8U

// Scales mono 16-bit PCM by vol_0_255 / 255 (safe for in-place dst == src).
void speaker_dsp_scale_mono(int16_t* dst, const int16_t* src, size_t count, uint8_t vol_0_255);

// ── Single-note sine tone generator (with 2 ms raised-cosine ramps) ──────
typedef struct {
    float  phase;
    float  phase_inc;
    float  amp;
    size_t sample_idx;
    size_t total_samples;
    size_t fade_samples;
} SpeakerTone;

void   speaker_tone_init(SpeakerTone* t, float freq_hz, uint32_t dur_ms, uint8_t vol_0_255);
// Renders up to max_samples remaining samples into out; returns samples written (0 when done).
size_t speaker_tone_render(SpeakerTone* t, int16_t* out, size_t max_samples);

// ── Polyphonic pitch-shifted bell mixer (for the start-up chime) ─────────
#define SPEAKER_BELL_MAX_VOICES 8

typedef struct {
    float pos;
    float step;
    bool  active;
} SpeakerBellVoice;

typedef struct {
    const int16_t*   bell;
    size_t           bell_len;
    float            gain;
    bool             fading_out;
    float            fade_gain;
    SpeakerBellVoice voices[SPEAKER_BELL_MAX_VOICES];
} SpeakerBellMixer;

void speaker_bell_mixer_init(SpeakerBellMixer* m, const int16_t* bell, size_t bell_len,
                             uint8_t vol_0_255);
void speaker_bell_mixer_trigger(SpeakerBellMixer* m, float freq_hz, float base_hz,
                                uint32_t base_rate);
void speaker_bell_mixer_fade_out(SpeakerBellMixer* m);
bool speaker_bell_mixer_active(const SpeakerBellMixer* m);
void speaker_bell_mixer_render(SpeakerBellMixer* m, int16_t* out, size_t count);

#ifdef __cplusplus
}
#endif
