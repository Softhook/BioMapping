#pragma once

// Standalone 48 kHz GSR audification engine for the Cardputer ADV.
//
// Plain C with no device headers, so the signal conditioning, pitch law,
// sensitivity scaling, hall echo and all six soundscapes are tested on the
// host in tests/test_cardputer_rules.c.
//
// Used only by the top-level "GSR Audio" mode; it never touches recording
// sessions, Live Stream, Diagnostics, Calibration or saved settings.
//
// GSR conditioning shared by every soundscape:
//   - Silent when no fingers are on the cuffs. On fresh contact it waits
//     2.0 s (the ADS1115's gain switching and the finger press settle), then
//     snaps the low-pass filters to the settled reading and fades in at the
//     resting pitch, so the sound never starts with a swoop.
//   - A 3-pole low-pass cascade cuts walking footstep bounce (about 39 dB at
//     1.4 Hz, 44 dB at 1.8 Hz) while keeping 1-3 s skin responses.
//   - The reading at contact is the starting point. For the first minute it
//     follows the reading slowly, as fresh cuffs settle in and read higher and
//     higher. After that it never moves: steady skin gives a steady sound, and
//     each further bit of relaxation sinks further and stays there. Lifting
//     the fingers off and putting them back starts again, with a new settling
//     minute.
//   - The pitch has no musical top or bottom. It stops only at the edges of
//     useful hearing (GSR_AUDIO_MIN_HZ, GSR_AUDIO_MAX_HZ).
//   - Adjustable sensitivity (10%..150%).
//
// Soundscapes (BOWLS and CHIMES ring in a 4-channel Hadamard FDN hall echo):
//   - DRONE:  5-voice detuned hum (root + two chorus voices + fifth + octave)
//             through a 2-pole low-pass filter.
//   - BREATH: Slow ~6 breaths/min surf and fifth chord whose pace and
//             brightness follow the GSR, as a breathing guide.
//   - CHORD:  Fixed C3/F3 chord that never changes pitch; the GSR opens and
//             closes its 3rd, major 7th and 9th layers.
//   - BOWLS:  Soft singing-bowl strikes on fixed pentatonic notes with long
//             decays.
//   - RAIN:   Band-shaped rainfall with stochastic gusts, overlapping
//             raindrop impacts and sparse rising-chirp puddle drips.
//   - CHIMES: Delicate plucked pentatonic chimes/kalimba over a soft breeze
//             bed, giving crisp phasic feedback into a lush hall tail.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Matches SPEAKER_SAMPLE_RATE (speaker_dsp.h), the sound chip's rate, 1:1.
#define GSR_AUDIO_SAMPLE_RATE   48000
// 2.0 s at 10 Hz: clears both ADS1115 startup PGA autoranging (1.5 s) and
// initial finger-press settling before taking the starting point.
#define GSR_AUDIO_SETTLE_TICKS  20
#define GSR_AUDIO_JUMP_NS       500.0f  // single-tick jump (cuff re-seat) re-primes smoothly
// 60 s at 10 Hz: the settling minute after contact, during which the starting
// point follows the reading while the cuffs settle in.
#define GSR_AUDIO_SETTLING_TICKS 600

// Sensitivity range (percent, 100 = default 1.0x response gain, 10% steps).
#define GSR_AUDIO_SENS_MIN_PCT  10
#define GSR_AUDIO_SENS_MAX_PCT  150
#define GSR_AUDIO_SENS_STEP_PCT 10
#define GSR_AUDIO_SENS_DEF_PCT  100

// Resting value of pitch_norm, the 0..1 measure behind brightness, the CHORD
// layers and the graph. It approaches 0 and 1 without ever reaching them.
#define GSR_AUDIO_REST_NORM     0.30f

// Pitch at the starting point of each soundscape. Skin changes move it up and
// down from here (gsr_audio_drive_to_hz()).
#define GSR_AUDIO_DRONE_REST_HZ  196.0000f  // G3
#define GSR_AUDIO_BREATH_REST_HZ 164.8138f  // E3
#define GSR_AUDIO_RAIN_REST_HZ   146.8324f  // D3, the quiet undertone
#define GSR_AUDIO_BOWLS_REST_HZ  220.0000f  // A3
#define GSR_AUDIO_CHIMES_REST_HZ 440.0000f  // A4

// CHORD steady anchor: F3 / C3 ambient pad (never slides pitch).
#define GSR_AUDIO_CHORD_ROOT_HZ  174.6141f

// The edges of useful hearing: 20 Hz is the lowest note people hear, and above
// 4 kHz the overtones turn shrill.
#define GSR_AUDIO_MIN_HZ         20.0f
#define GSR_AUDIO_MAX_HZ         4000.0f

// bowl_last_note / chime_last_note before the first strike.
#define GSR_AUDIO_NO_NOTE        INT8_MIN

// Overlapping raindrop micro-impact voices (RAIN mode).
#define GSR_AUDIO_RAIN_IMPACTS  4

// Polyphonic plucked pentatonic voices (CHIMES mode).
#define GSR_AUDIO_CHIME_VOICES  4

// 4-channel Hadamard FDN hall echo delay lengths (mutually prime at 48 kHz:
// ~28.8 ms, ~37.0 ms, ~46.6 ms, ~58.1 ms -> 8,186 samples = ~16.0 KB int16).
#define GSR_AUDIO_FDN_LEN_0     1381
#define GSR_AUDIO_FDN_LEN_1     1777
#define GSR_AUDIO_FDN_LEN_2     2237
#define GSR_AUDIO_FDN_LEN_3     2791
#define GSR_AUDIO_FDN_TOTAL     (GSR_AUDIO_FDN_LEN_0 + GSR_AUDIO_FDN_LEN_1 + \
                                 GSR_AUDIO_FDN_LEN_2 + GSR_AUDIO_FDN_LEN_3)

typedef enum {
    GsrAudioOff = 0,     // Muted / clean fade-out state
    GsrAudioDrone,       // Dense warm 5-voice hum drone
    GsrAudioBreath,      // Slow coherent breath tide + ocean surf
    GsrAudioChord,       // Steady floating ambient chord (layers bloom, no pitch slide)
    GsrAudioBowls,       // Soft felt-mallet pentatonic singing bowls
    GsrAudioRain,        // Band-shaped rainfall + micro-impacts + sparse water drips
    GsrAudioChimes,      // Plucked pentatonic wind chimes / kalimba in a warm hall
    GsrAudioModeCount,
} GsrAudioMode;

typedef struct {
    GsrAudioMode mode;
    GsrAudioMode pending_mode;

    // 10 Hz GSR signal conditioning state
    bool     filter_primed;
    bool     has_contact;
    uint16_t contact_ticks;
    uint16_t settle_elapsed;
    float    prev_raw_ns;
    float    lpf1_ns;
    float    lpf2_ns;
    float    lpf3_ns;
    float    prev_log_g;
    float    ref_log;        // log conductance at the starting point
    uint16_t settling_left;  // ticks of the settling minute still to run
    float    smooth_dlog_s;
    float    sens_scale;     // 0.10 .. 1.50 multiplier on GSR response drive
    float    drive;          // log change from the starting point, 0 = resting, no limits
    float    pitch_norm;     // the same as 0..1: 0.0 = deep calm, 0.30 = resting, 1.0 = high arousal
    float    target_hz;
    float    target_gate;    // 0.0 = silent, 1.0 = active
    float    target_vol;     // 0.0 .. 1.0 linear gain from 0%..100% volume control

    // Live breath guide readout (updated during BREATH synthesis for the UI)
    float    breath_level;   // 0.0 = bottom of exhale, 1.0 = top of inhale
    bool     breath_inhale;  // true while inhaling, false while exhaling

    // 48 kHz continuous phase-coherent synthesis state (unit phases in [0, 1))
    float    cur_hz;
    float    cur_gate;
    float    cur_u;
    float    cur_vol;
    float    phases[6];      // 6 oscillator unit phases in [0, 1)
    float    lfo_phase;      // primary slow shimmer / breath unit phase in [0, 1)
    float    lfo2_phase;     // secondary slow drift unit phase in [0, 1)
    float    lp1;            // warm 2-pole low-pass state (stage 1)
    float    lp2;            // warm 2-pole low-pass state (stage 2)
    float    pink_b0;        // Paul Kellet pinking stage 0 (BREATH / RAIN / CHIMES)
    float    pink_b1;        // Paul Kellet pinking stage 1
    float    pink_b2;        // Paul Kellet pinking stage 2
    float    noise_lp;       // smooth low-pass wave/rain filter (stage 1)
    float    noise_lp2;      // smooth low-pass rain filter (stage 2)
    float    noise_hp;       // high-pass DC/rumble tracker for rain/breeze
    float    gust_fast;      // stochastic rain/breeze modulator (~2.5 s)
    float    gust_slow;      // stochastic rain/breeze modulator (~8.0 s)

    // Singing-bowl dual alternating voices (BOWLS mode)
    float    bowl_hz[2];
    float    bowl_phase_a[2];
    float    bowl_phase_b[2];
    float    bowl_atk_rem[2];
    float    bowl_dec[2];
    float    bowl_wet[2];    // per-strike near/far echo send
    uint32_t bowl_samples_until_next;
    uint8_t  bowl_next_slot;
    int8_t   bowl_last_note;

    // Realistic raindrop micro-impacts + sparse rising-chirp puddle drip (RAIN mode)
    float    imp_env[GSR_AUDIO_RAIN_IMPACTS];
    float    imp_dec[GSR_AUDIO_RAIN_IMPACTS];
    float    imp_lp[GSR_AUDIO_RAIN_IMPACTS];
    float    imp_alpha[GSR_AUDIO_RAIN_IMPACTS];
    uint8_t  imp_next_slot;

    float    drop_s;
    float    drop_c;
    float    drop_w;
    float    drop_atk_rem;

    // Plucked pentatonic wind chimes / kalimba voices (CHIMES mode)
    float    chime_hz[GSR_AUDIO_CHIME_VOICES];
    float    chime_phase[GSR_AUDIO_CHIME_VOICES];
    float    chime_over_phase[GSR_AUDIO_CHIME_VOICES];
    float    chime_atk_rem[GSR_AUDIO_CHIME_VOICES];
    float    chime_dec[GSR_AUDIO_CHIME_VOICES];
    float    chime_over_dec[GSR_AUDIO_CHIME_VOICES];
    float    chime_wet[GSR_AUDIO_CHIME_VOICES];
    uint32_t chime_samples_until_next;
    uint8_t  chime_next_slot;
    int8_t   chime_last_note;

    // 4-channel Hadamard FDN hall echo (BOWLS and CHIMES)
    int16_t  fdn_buf[GSR_AUDIO_FDN_TOTAL];
    uint16_t fdn_idx[4];
    float    fdn_lp[4];

    uint32_t rng;            // deterministic PRNG for pink noise, bowls, rain, chimes & dither
} GsrAudio;

// Short label for UI and logs ("MUTED", "DRONE", "BREATH", "CHORD", "BOWLS", "RAIN", "CHIMES").
const char* gsr_audio_mode_label(GsrAudioMode mode);

// Cycles forward (`next = true`) or backward (`next = false`) among the 6 active soundscapes.
GsrAudioMode gsr_audio_cycle_soundscape(GsrAudioMode current, bool next);

// Resets all filter and oscillator state to power-on silence.
void gsr_audio_init(GsrAudio* a, GsrAudioMode mode);

// Switches soundscape (or mutes with GsrAudioOff) with a short fade, keeping
// the wearer's starting point. Muting fades to exact zero within about
// 110 ms of rendered sound.
void gsr_audio_set_mode(GsrAudio* a, GsrAudioMode mode);

// Pure logarithmic volume curve helper: maps 0..100% to linear amplitude gain
// (0% = 0.0, 10%..100% = -54 dB .. 0 dB at 6 dB per 10% step).
float gsr_audio_volume_pct_to_gain(int pct);

// Sets loudness percentage (0..100), smoothed sample by sample.
void gsr_audio_set_volume_pct(GsrAudio* a, int pct);

// Sets GSR response sensitivity percentage (GSR_AUDIO_SENS_MIN_PCT..MAX_PCT, 100 = 1.0x).
void gsr_audio_set_sensitivity_pct(GsrAudio* a, int sens_pct);

// Feed one 10 Hz GSR window reading (nanosiemens) and sensor availability status.
void gsr_audio_tick(GsrAudio* a, float raw_ns, bool sensor_available);

// Synthesises `sample_count` mono signed 16-bit PCM samples at 48 kHz.
void gsr_audio_render(GsrAudio* a, int16_t* out_pcm, size_t sample_count);

// Pure pitch law: root Hz of `mode` for a log change `drive` from the starting
// point (0 = resting).
float gsr_audio_drive_to_hz(GsrAudioMode mode, float drive);

// Formats a musical pitch name ("A2", "D3", "F#3", ...) for `hz` into `out`.
void gsr_audio_hz_note_name(float hz, char* out, size_t cap);

#ifdef __cplusplus
}
#endif
