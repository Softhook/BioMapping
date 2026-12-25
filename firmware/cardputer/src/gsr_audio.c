#include "gsr_audio.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "biomap_types.h"
#include "gsr_sensor.h"  // GSR_VALID_MIN_NS, GSR_VALID_MAX_NS

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const float TWO_PI = (float)(2.0 * M_PI);
static const float INV_FS = 1.0f / (float)GSR_AUDIO_SAMPLE_RATE;

// 10 Hz conditioning constants:
// Three cascaded 1st-order poles with alpha = 0.18 at 10 Hz cut walking
// footstep bounce by about 44 dB at 1.8 Hz (39 dB at 1.4 Hz), so even the
// differentiated slope stays steady while walking, while 1-3 s skin
// responses pass.
static const float LPF_ALPHA   = 0.18f;
static const float SLOPE_ALPHA = 0.20f;

// Pitch follows skin conductance as a power law, with no baseline drift and no
// squashing: every halving of the conductance lowers the pitch by the same
// 1.5 octaves, wherever it starts from, and steady skin gives a steady pitch.
// BREATH and RAIN move half as far, as their tone is a quiet bed.
static const float PITCH_POWER      = 1.5f;
static const float PITCH_POWER_SOFT = 0.75f;

// A rise is pushed up further while it lasts (seconds times the log slope), so
// quick responses stand out. Falls get no push: falling skin never overshoots
// and climbs back.
static const float RISE_BOOST_S = 6.0f;

// During the settling minute the starting point follows the reading with a
// 10 s time constant, so a minute of climbing cuffs is nearly all taken up.
static const float SETTLING_FOLLOW_ALPHA = 0.1f / 10.0f;

// How far the drive has to go for the brightness (pitch_norm) to cover half of
// the room above or below rest. It keeps moving, ever more slowly, beyond that.
static const float NORM_HALF_UP   = 0.35f;
static const float NORM_HALF_DOWN = 0.30f;

// 48 kHz per-sample smoothing coefficients (1 - exp(-1 / (tau * 48000))):
//   gate fade-in:  tau ~ 400 ms (slow fade-in on finger contact)
//   gate fade-out: tau ~ 160 ms (fade to silence)
//   mode xfade:    tau ~ 16 ms  (smooth zero-dip when switching soundscapes)
//   pitch/timbre:  tau ~ 65 ms  (smooth glide between 10 Hz ticks)
//   volume slew:   tau ~ 25 ms  (smooth +/- 10% loudness steps)
static const float GATE_IN_COEFF  = 0.00005208f;
static const float GATE_OUT_COEFF = 0.00013020f;
static const float MODE_XFADE_OUT = 0.00130124f;
static const float PARAM_SLEW     = 0.00032046f;
static const float VOL_SLEW       = 0.00083299f;

// Clean full-range 16-bit PCM peak under the bench-tested SPEAKER_MASTER_VOL
// (speaker_dsp.h), which never clips the internal speaker amplifier.
static const float PCM_PEAK = 25000.0f;

// FDN delay buffer fixed-point scale (+/- 2.0 float range in int16_t).
static const float FDN_SCALE     = 16384.0f;
static const float FDN_INV_SCALE = 1.0f / 16384.0f;

static const uint16_t FDN_LENS[4] = {
    GSR_AUDIO_FDN_LEN_0,
    GSR_AUDIO_FDN_LEN_1,
    GSR_AUDIO_FDN_LEN_2,
    GSR_AUDIO_FDN_LEN_3,
};
static const uint16_t FDN_OFFS[4] = {
    0,
    GSR_AUDIO_FDN_LEN_0,
    GSR_AUDIO_FDN_LEN_0 + GSR_AUDIO_FDN_LEN_1,
    GSR_AUDIO_FDN_LEN_0 + GSR_AUDIO_FDN_LEN_1 + GSR_AUDIO_FDN_LEN_2,
};

// D-major pentatonic (D, E, F#, A, B) in every octave, for BOWLS and CHIMES:
// no dissonant intervals however far the notes travel. Notes are numbered from
// D3 = 0, five to the octave, and go negative below it.
static const float PENTA_D3_HZ      = 146.8324f;
static const float PENTA_SEMIS[5]   = {0.0f, 2.0f, 4.0f, 7.0f, 9.0f};

// How often a repeated chime steps to a neighbouring note (one time in this many).
static const uint32_t CHIME_WANDER_ONE_IN = 5;

static inline float clamp01(float x) {
    return clampf(x, 0.0f, 1.0f);
}

static inline float wrap_unit(float u) {
    u -= (float)(int)u;
    if(u < 0.0f) u += 1.0f;
    return u;
}

// 9th-degree polynomial sine for unit phase `u >= 0` (sin(2*pi*u)). Folds
// [0, 1) symmetrically into [-pi/2, +pi/2]; max error about 3.5e-6 (-109 dB),
// far below the 16-bit output, with no libm call in the 48 kHz inner loop.
static inline float precise_sin_unit(float u) {
    float r = u + 0.25f;
    r -= (float)(int)r;
    float x  = TWO_PI * (0.25f - fabsf(r - 0.5f));
    float x2 = x * x;
    return x * (1.0f + x2 * (-0.166666667f + x2 * (0.0083333310f +
               x2 * (-0.00019840874f + x2 * 2.7523971e-6f))));
}

static inline uint32_t xorshift32(uint32_t* state) {
    uint32_t x = *state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *state = x;
    return x;
}

float gsr_audio_volume_pct_to_gain(int pct) {
    if(pct <= 0) return 0.0f;
    if(pct >= 100) return 1.0f;
    // True logarithmic (dB) audio taper: 6.0 dB per 10% step across a 60 dB span
    // (100% = 0 dB, 80% = -12 dB, 50% = -30 dB, 20% = -48 dB, 10% = -54 dB, 0% = mute).
    float u = (float)pct * 0.01f;
    return powf(10.0f, -3.0f * (1.0f - u));
}

static float drive_to_norm(float x) {
    const float u0 = GSR_AUDIO_REST_NORM;
    if(x >= 0.0f) return u0 + (1.0f - u0) * x / (x + NORM_HALF_UP);
    return u0 - u0 * x / (x - NORM_HALF_DOWN);
}

static float penta_note_hz(int note) {
    int octave = (note >= 0) ? (note / 5) : -((4 - note) / 5);
    return PENTA_D3_HZ * exp2f((float)octave + PENTA_SEMIS[note - 5 * octave] / 12.0f);
}

static int penta_nearest_note(float hz) {
    float semis  = 12.0f * log2f(hz / PENTA_D3_HZ);
    int   octave = (int)floorf(semis / 12.0f);
    float rem    = semis - 12.0f * (float)octave;
    int   best   = 5;  // D of the next octave up
    float dist   = 12.0f - rem;
    for(int i = 0; i < 5; i++) {
        float d = fabsf(rem - PENTA_SEMIS[i]);
        if(d < dist) {
            dist = d;
            best = i;
        }
    }
    return 5 * octave + best;
}

const char* gsr_audio_mode_label(GsrAudioMode mode) {
    switch(mode) {
    case GsrAudioOff:    return "MUTED";
    case GsrAudioDrone:  return "DRONE";
    case GsrAudioBreath: return "BREATH";
    case GsrAudioChord:  return "CHORD";
    case GsrAudioBowls:  return "BOWLS";
    case GsrAudioRain:   return "RAIN";
    case GsrAudioChimes: return "CHIMES";
    default:             return "?";
    }
}

GsrAudioMode gsr_audio_cycle_soundscape(GsrAudioMode current, bool next) {
    // Active soundscapes are 1 .. GsrAudioModeCount - 1 (skipping GsrAudioOff = 0).
    const int count = (int)GsrAudioModeCount - 1;
    int idx = (int)current - 1;
    if(idx < 0 || idx >= count) idx = 0;
    idx = next ? ((idx + 1) % count) : ((idx + count - 1) % count);
    return (GsrAudioMode)(idx + 1);
}

float gsr_audio_drive_to_hz(GsrAudioMode mode, float drive) {
    float rest_hz = GSR_AUDIO_DRONE_REST_HZ;
    float power   = PITCH_POWER;
    switch(mode) {
    case GsrAudioChord:
        return GSR_AUDIO_CHORD_ROOT_HZ;
    case GsrAudioBreath:
        rest_hz = GSR_AUDIO_BREATH_REST_HZ;
        power   = PITCH_POWER_SOFT;
        break;
    case GsrAudioRain:
        rest_hz = GSR_AUDIO_RAIN_REST_HZ;
        power   = PITCH_POWER_SOFT;
        break;
    case GsrAudioBowls:
        rest_hz = GSR_AUDIO_BOWLS_REST_HZ;
        break;
    case GsrAudioChimes:
        rest_hz = GSR_AUDIO_CHIMES_REST_HZ;
        break;
    default:
        break;
    }
    float hz = clampf(rest_hz * expf(power * drive), GSR_AUDIO_MIN_HZ, GSR_AUDIO_MAX_HZ);
    if(mode == GsrAudioBowls || mode == GsrAudioChimes) {
        hz = penta_note_hz(penta_nearest_note(hz));
    }
    return hz;
}

void gsr_audio_hz_note_name(float hz, char* out, size_t cap) {
    if(!out || cap == 0) return;
    if(!(hz >= GSR_AUDIO_MIN_HZ && hz < 5000.0f)) {
        snprintf(out, cap, "--");
        return;
    }
    static const char* const NAMES[12] = {
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"
    };
    float midi_f = 69.0f + 12.0f * log2f(hz / 440.0f);
    int midi = clampi((int)lroundf(midi_f), 12, 108);
    int note = midi % 12;
    int oct  = (midi / 12) - 1;
    snprintf(out, cap, "%s%d", NAMES[note], oct);
}

static void clear_voice_filters(GsrAudio* a) {
    a->lp1           = 0.0f;
    a->lp2           = 0.0f;
    a->pink_b0       = 0.0f;
    a->pink_b1       = 0.0f;
    a->pink_b2       = 0.0f;
    a->noise_lp      = 0.0f;
    a->noise_lp2     = 0.0f;
    a->noise_hp      = 0.0f;
    a->gust_fast     = 0.0f;
    a->gust_slow     = 0.0f;
    a->lfo_phase     = 0.0f;
    a->lfo2_phase    = 0.37f;
    a->breath_level  = 0.0f;
    a->breath_inhale = true;
    for(int b = 0; b < 2; b++) {
        a->bowl_hz[b]      = GSR_AUDIO_BOWLS_REST_HZ;
        a->bowl_phase_a[b] = 0.0f;
        a->bowl_phase_b[b] = 0.0f;
        a->bowl_atk_rem[b] = 1.0f;
        a->bowl_dec[b]     = 0.0f;
        a->bowl_wet[b]     = 0.55f;
    }
    // Trigger the first gentle singing bowl 150 ms after entering BOWLS.
    a->bowl_samples_until_next = (uint32_t)(0.15f * (float)GSR_AUDIO_SAMPLE_RATE);
    a->bowl_next_slot          = 0;
    a->bowl_last_note          = GSR_AUDIO_NO_NOTE;

    for(int k = 0; k < GSR_AUDIO_RAIN_IMPACTS; k++) {
        a->imp_env[k]   = 0.0f;
        a->imp_dec[k]   = 0.99f;
        a->imp_lp[k]    = 0.0f;
        a->imp_alpha[k] = 0.25f;
    }
    a->imp_next_slot = 0;
    a->drop_s        = 0.0f;
    a->drop_c        = 0.0f;
    a->drop_w        = 0.16f;
    a->drop_atk_rem  = 1.0f;

    for(int c = 0; c < GSR_AUDIO_CHIME_VOICES; c++) {
        a->chime_hz[c]         = GSR_AUDIO_CHIMES_REST_HZ;
        a->chime_phase[c]      = 0.0f;
        a->chime_over_phase[c] = 0.0f;
        a->chime_atk_rem[c]    = 1.0f;
        a->chime_dec[c]        = 0.0f;
        a->chime_over_dec[c]   = 0.0f;
        a->chime_wet[c]        = 0.55f;
    }
    // Trigger the first chime 120 ms after entering CHIMES.
    a->chime_samples_until_next = (uint32_t)(0.12f * (float)GSR_AUDIO_SAMPLE_RATE);
    a->chime_next_slot          = 0;
    a->chime_last_note          = GSR_AUDIO_NO_NOTE;

    memset(a->fdn_buf, 0, sizeof(a->fdn_buf));
    for(int k = 0; k < 4; k++) {
        a->fdn_idx[k] = 0;
        a->fdn_lp[k]  = 0.0f;
    }
}

void gsr_audio_init(GsrAudio* a, GsrAudioMode mode) {
    if(!a) return;
    memset(a, 0, sizeof(*a));
    a->mode          = mode;
    a->pending_mode  = mode;
    a->sens_scale    = 1.0f;
    a->pitch_norm    = GSR_AUDIO_REST_NORM;
    a->cur_u         = GSR_AUDIO_REST_NORM;
    float rest_hz    = gsr_audio_drive_to_hz(mode, 0.0f);
    a->target_hz     = rest_hz;
    a->cur_hz        = rest_hz;
    a->target_vol    = gsr_audio_volume_pct_to_gain(80);
    a->cur_vol       = a->target_vol;
    clear_voice_filters(a);
    a->phases[0] = 0.00f;
    a->phases[1] = 0.19f;
    a->phases[2] = 0.42f;
    a->phases[3] = 0.64f;
    a->phases[4] = 0.81f;
    a->phases[5] = 0.93f;
    a->rng       = 0x6D2B79F5u;
}

void gsr_audio_set_mode(GsrAudio* a, GsrAudioMode mode) {
    if(!a) return;
    if(a->cur_gate < 1e-3f) {
        a->mode         = mode;
        a->pending_mode = mode;
        a->cur_gate     = 0.0f;
        clear_voice_filters(a);
        a->target_hz    = gsr_audio_drive_to_hz(mode, a->drive);
        a->cur_hz       = a->target_hz;
        a->target_gate  = (mode != GsrAudioOff && a->has_contact) ? 1.0f : 0.0f;
        return;
    }
    a->pending_mode = mode;
    a->target_gate = (mode != GsrAudioOff && a->has_contact) ? 1.0f : 0.0f;
}

void gsr_audio_set_volume_pct(GsrAudio* a, int pct) {
    if(!a) return;
    a->target_vol = gsr_audio_volume_pct_to_gain(pct);
}

void gsr_audio_set_sensitivity_pct(GsrAudio* a, int sens_pct) {
    if(!a) return;
    sens_pct = clampi(sens_pct, GSR_AUDIO_SENS_MIN_PCT, GSR_AUDIO_SENS_MAX_PCT);
    a->sens_scale = (float)sens_pct * 0.01f;
}

void gsr_audio_tick(GsrAudio* a, float raw_ns, bool sensor_available) {
    if(!a) return;

    bool valid = sensor_available && isfinite(raw_ns) &&
                 (raw_ns >= GSR_VALID_MIN_NS) && (raw_ns <= GSR_VALID_MAX_NS);
    if(!valid) {
        a->has_contact    = false;
        a->contact_ticks  = 0;
        a->settle_elapsed = 0;
        a->target_gate    = 0.0f;
        return;
    }

    float prev_ns = a->prev_raw_ns;
    float jump = fabsf(raw_ns - prev_ns);
    bool fresh_contact = (a->contact_ticks == 0 && a->settle_elapsed == 0);
    bool cuff_jump = a->filter_primed && !fresh_contact && (jump > GSR_AUDIO_JUMP_NS);
    a->prev_raw_ns = raw_ns;

    // The filters start at the reading on the first reading, a fresh touch, or
    // a big one-tick step (a cuff re-seat or a very fast rise), so the slope
    // doesn't spike. The starting point is left alone and the step is heard:
    // shifting it would hide fast rises but not the slow falls after them.
    if(!a->filter_primed || fresh_contact || cuff_jump) {
        a->lpf1_ns       = raw_ns;
        a->lpf2_ns       = raw_ns;
        a->lpf3_ns       = raw_ns;
        float log_g      = logf(raw_ns);
        a->prev_log_g    = log_g;
        a->smooth_dlog_s = 0.0f;
        if(!a->filter_primed) {
            a->ref_log       = log_g;
            a->filter_primed = true;
        }
    } else {
        a->lpf1_ns += LPF_ALPHA * (raw_ns - a->lpf1_ns);
        a->lpf2_ns += LPF_ALPHA * (a->lpf1_ns - a->lpf2_ns);
        a->lpf3_ns += LPF_ALPHA * (a->lpf2_ns - a->lpf3_ns);
    }

    if(!a->has_contact) {
        a->settle_elapsed++;
        bool fast_grab_transient = (prev_ns >= GSR_VALID_MIN_NS) &&
                                   (fabsf(logf(raw_ns / prev_ns)) > 0.05f) &&
                                   (a->settle_elapsed < 35);
        if(!fast_grab_transient) {
            a->contact_ticks++;
        } else if(a->contact_ticks > GSR_AUDIO_SETTLE_TICKS / 2) {
            a->contact_ticks = GSR_AUDIO_SETTLE_TICKS / 2;
        }

        if(a->contact_ticks >= GSR_AUDIO_SETTLE_TICKS) {
            // Snap all three low-pass stages directly to the settled reading
            // BEFORE latching ref_log so there is zero filter catch-up jump.
            a->lpf1_ns       = raw_ns;
            a->lpf2_ns       = raw_ns;
            a->lpf3_ns       = raw_ns;
            float log_g      = logf(raw_ns);
            a->prev_log_g    = log_g;
            a->ref_log       = log_g;
            a->settling_left = GSR_AUDIO_SETTLING_TICKS;
            a->smooth_dlog_s = 0.0f;
            a->drive         = 0.0f;
            a->pitch_norm    = GSR_AUDIO_REST_NORM;
            a->cur_u         = GSR_AUDIO_REST_NORM;
            GsrAudioMode active = (a->pending_mode != GsrAudioOff) ? a->pending_mode : a->mode;
            float rest_hz    = gsr_audio_drive_to_hz(active, 0.0f);
            a->target_hz     = rest_hz;
            a->cur_hz        = rest_hz;
            a->has_contact   = true;
            a->target_gate   = (a->pending_mode != GsrAudioOff) ? 1.0f : 0.0f;
        } else {
            a->target_gate = 0.0f;
        }
        return;
    }

    a->target_gate = (a->pending_mode != GsrAudioOff) ? 1.0f : 0.0f;

    float log_g  = logf(a->lpf3_ns);
    float dlog_s = (log_g - a->prev_log_g) * (float)TICK_HZ;
    a->prev_log_g = log_g;
    a->smooth_dlog_s += SLOPE_ALPHA * (dlog_s - a->smooth_dlog_s);

    // The settling minute: the starting point follows the reading while the
    // cuffs settle in. After that it stays put, and the sound changes only
    // when the skin does.
    if(a->settling_left > 0) {
        a->settling_left--;
        a->ref_log += SETTLING_FOLLOW_ALPHA * (log_g - a->ref_log);
    }

    float rise = (a->smooth_dlog_s > 0.0f) ? a->smooth_dlog_s : 0.0f;
    float sens = (a->sens_scale > 0.0f) ? a->sens_scale : 1.0f;
    a->drive      = sens * ((log_g - a->ref_log) + RISE_BOOST_S * rise);
    a->pitch_norm = drive_to_norm(a->drive);
    // In BOWLS and CHIMES the pitch shown is the note last struck.
    if(a->mode != GsrAudioBowls && a->mode != GsrAudioChimes) {
        a->target_hz = gsr_audio_drive_to_hz(a->mode, a->drive);
    }
}

static inline int16_t fast_dither_pcm(float sample, uint32_t* rng) {
    uint32_t r = xorshift32(rng);
    float u1 = (float)(r & 0xFFFFu) * (1.0f / 65536.0f);
    float u2 = (float)((r >> 16) & 0xFFFFu) * (1.0f / 65536.0f);
    float v  = sample + (u1 - u2);
    int32_t pcm = clampi((int32_t)(v >= 0.0f ? (v + 0.5f) : (v - 0.5f)), -30000, 30000);
    return (int16_t)pcm;
}

static void trigger_next_bowl(GsrAudio* a, float cur_u, uint32_t* rng) {
    uint8_t slot = a->bowl_next_slot & 1u;
    a->bowl_next_slot = slot ^ 1u;

    // The pentatonic note the skin signal points to, alternating with a
    // neighbour so repeated strikes never feel mechanical.
    int note = penta_nearest_note(gsr_audio_drive_to_hz(GsrAudioBowls, a->drive));
    uint32_t r = xorshift32(rng);
    if(a->bowl_last_note == note) {
        note += ((r & 1u) != 0u) ? 1 : -1;
    }
    a->bowl_last_note = (int8_t)note;

    // The envelope starts at exactly 0 (dec * (1 - atk_rem) == 1 * (1 - 1)),
    // so resetting phase and frequency at the strike cannot click.
    float hz = penta_note_hz(note);
    a->bowl_hz[slot]      = hz;
    a->bowl_phase_a[slot] = 0.0f;
    a->bowl_phase_b[slot] = 0.21f;
    a->bowl_atk_rem[slot] = 1.0f;
    a->bowl_dec[slot]     = 1.0f;
    // Randomised near/far placement in the hall (0.40 = closer, 0.85 = deeper).
    a->bowl_wet[slot]     = 0.40f + 0.45f * ((float)((r >> 8) & 0xFFu) * (1.0f / 255.0f));
    a->target_hz          = hz;

    // Spacing: ~6.6 s in deep calm, ~4.2 s at higher arousal, +/- 0.4 s organic jitter.
    float jitter_s = ((float)(r & 0xFFu) * (1.0f / 255.0f) - 0.5f) * 0.8f;
    float period_s = 6.6f - 2.4f * cur_u + jitter_s;
    if(period_s < 3.5f) period_s = 3.5f;
    a->bowl_samples_until_next = (uint32_t)(period_s * (float)GSR_AUDIO_SAMPLE_RATE);
}

static void trigger_next_chime(GsrAudio* a, float cur_u, uint32_t* rng) {
    uint8_t slot = a->chime_next_slot & (GSR_AUDIO_CHIME_VOICES - 1u);
    a->chime_next_slot = (uint8_t)((slot + 1u) & (GSR_AUDIO_CHIME_VOICES - 1u));

    // The note follows the skin signal. Only a repeated note may step to a
    // neighbour, one time in CHIME_WANDER_ONE_IN, so a steady state doesn't
    // sound mechanical but a higher or lower note nearly always means a change.
    int note = penta_nearest_note(gsr_audio_drive_to_hz(GsrAudioChimes, a->drive));
    uint32_t r = xorshift32(rng);
    if(a->chime_last_note == note && ((r >> 16) % CHIME_WANDER_ONE_IN) == 0u) {
        note += ((r & 1u) != 0u) ? 1 : -1;
    }
    a->chime_last_note = (int8_t)note;

    float hz = penta_note_hz(note);
    a->chime_hz[slot]         = hz;
    a->chime_phase[slot]      = 0.0f;
    a->chime_over_phase[slot] = 0.0f;
    a->chime_atk_rem[slot]    = 1.0f;
    a->chime_dec[slot]        = 1.0f;
    a->chime_over_dec[slot]   = 1.0f;
    a->chime_wet[slot]        = 0.35f + 0.48f * ((float)((r >> 8) & 0xFFu) * (1.0f / 255.0f));
    a->target_hz              = hz;

    // Spacing: ~2.6 s in deep calm, ~0.75 s at high arousal, +/- 0.25 s jitter.
    float jitter_s = ((float)(r & 0xFFu) * (1.0f / 255.0f) - 0.5f) * 0.50f;
    float period_s = 2.60f - 1.85f * cur_u + jitter_s;
    if(period_s < 0.45f) period_s = 0.45f;
    a->chime_samples_until_next = (uint32_t)(period_s * (float)GSR_AUDIO_SAMPLE_RATE);
}

// 4-channel Hadamard FDN mono hall echo with 1-pole air-absorption
// damping in each feedback path. Energy-preserving orthogonal mixing gives a
// dense, non-metallic tail at very low CPU cost (~25 float ops/sample).
static inline float fdn_reverb_step(GsrAudio* a, float send, float fb, float damp) {
    uint16_t i0 = a->fdn_idx[0];
    uint16_t i1 = a->fdn_idx[1];
    uint16_t i2 = a->fdn_idx[2];
    uint16_t i3 = a->fdn_idx[3];

    float d0 = (float)a->fdn_buf[FDN_OFFS[0] + i0] * FDN_INV_SCALE;
    float d1 = (float)a->fdn_buf[FDN_OFFS[1] + i1] * FDN_INV_SCALE;
    float d2 = (float)a->fdn_buf[FDN_OFFS[2] + i2] * FDN_INV_SCALE;
    float d3 = (float)a->fdn_buf[FDN_OFFS[3] + i3] * FDN_INV_SCALE;

    float a0 = d0 + d1;
    float a1 = d0 - d1;
    float a2 = d2 + d3;
    float a3 = d2 - d3;
    float m0 = 0.5f * (a0 + a2);
    float m1 = 0.5f * (a1 + a3);
    float m2 = 0.5f * (a0 - a2);
    float m3 = 0.5f * (a1 - a3);

    float lp0 = a->fdn_lp[0] + damp * (m0 - a->fdn_lp[0]);
    float lp1 = a->fdn_lp[1] + damp * (m1 - a->fdn_lp[1]);
    float lp2 = a->fdn_lp[2] + damp * (m2 - a->fdn_lp[2]);
    float lp3 = a->fdn_lp[3] + damp * (m3 - a->fdn_lp[3]);
    a->fdn_lp[0] = lp0;
    a->fdn_lp[1] = lp1;
    a->fdn_lp[2] = lp2;
    a->fdn_lp[3] = lp3;

    float s = 0.5f * send;
    float w0 = clampf( s + fb * lp0, -1.99f, 1.99f);
    float w1 = clampf(-s + fb * lp1, -1.99f, 1.99f);
    float w2 = clampf( s + fb * lp2, -1.99f, 1.99f);
    float w3 = clampf(-s + fb * lp3, -1.99f, 1.99f);

    a->fdn_buf[FDN_OFFS[0] + i0] = (int16_t)(w0 * FDN_SCALE);
    a->fdn_buf[FDN_OFFS[1] + i1] = (int16_t)(w1 * FDN_SCALE);
    a->fdn_buf[FDN_OFFS[2] + i2] = (int16_t)(w2 * FDN_SCALE);
    a->fdn_buf[FDN_OFFS[3] + i3] = (int16_t)(w3 * FDN_SCALE);

    if(++i0 >= FDN_LENS[0]) i0 = 0;
    if(++i1 >= FDN_LENS[1]) i1 = 0;
    if(++i2 >= FDN_LENS[2]) i2 = 0;
    if(++i3 >= FDN_LENS[3]) i3 = 0;
    a->fdn_idx[0] = i0;
    a->fdn_idx[1] = i1;
    a->fdn_idx[2] = i2;
    a->fdn_idx[3] = i3;

    // Alternating-sign tap sum avoids DC buildup and smooths early diffusion.
    return 0.32f * (d0 + d1 - d2 - d3);
}

void gsr_audio_render(GsrAudio* a, int16_t* out_pcm, size_t sample_count) {
    if(!a || !out_pcm || sample_count == 0) return;

    if(a->mode != a->pending_mode && a->cur_gate < 1e-4f) {
        a->mode      = a->pending_mode;
        a->cur_gate  = 0.0f;
        clear_voice_filters(a);
        a->target_hz = gsr_audio_drive_to_hz(a->mode, a->drive);
        a->cur_hz    = a->target_hz;
    }

    if(a->mode == a->pending_mode && a->target_gate <= 0.0f && a->cur_gate < 1e-4f) {
        a->cur_gate = 0.0f;
        a->cur_vol  = a->target_vol;
        memset(out_pcm, 0, sample_count * sizeof(int16_t));
        return;
    }

    GsrAudioMode mode = a->mode;
    float target_hz   = a->target_hz;
    float cur_hz      = a->cur_hz;
    float cur_gate    = a->cur_gate;
    float cur_u       = a->cur_u;
    float cur_vol     = a->cur_vol;
    const float target_vol = a->target_vol;
    const float target_u   = a->pitch_norm;

    float p0          = a->phases[0];
    float p1          = a->phases[1];
    float p2          = a->phases[2];
    float p3          = a->phases[3];
    float p4          = a->phases[4];
    float p5          = a->phases[5];
    float lfo_phase   = a->lfo_phase;
    float lfo2_phase  = a->lfo2_phase;
    float lp1         = a->lp1;
    float lp2         = a->lp2;
    float pink_b0     = a->pink_b0;
    float pink_b1     = a->pink_b1;
    float pink_b2     = a->pink_b2;
    float noise_lp    = a->noise_lp;
    float noise_lp2   = a->noise_lp2;
    float noise_hp    = a->noise_hp;
    float gust_fast   = a->gust_fast;
    float gust_slow   = a->gust_slow;
    uint32_t rng      = a->rng ? a->rng : 0x6D2B79F5u;

    float breath_env  = a->breath_level;
    bool  inhaling    = a->breath_inhale;

    for(size_t i = 0; i < sample_count; i++) {
        if(mode != a->pending_mode) {
            cur_gate += MODE_XFADE_OUT * (0.0f - cur_gate);
            if(cur_gate < 1e-3f) {
                cur_gate       = 0.0f;
                mode           = a->pending_mode;
                a->mode        = mode;
                clear_voice_filters(a);
                lp1            = 0.0f;
                lp2            = 0.0f;
                pink_b0        = 0.0f;
                pink_b1        = 0.0f;
                pink_b2        = 0.0f;
                noise_lp       = 0.0f;
                noise_lp2      = 0.0f;
                noise_hp       = 0.0f;
                gust_fast      = 0.0f;
                gust_slow      = 0.0f;
                lfo_phase      = 0.0f;
                lfo2_phase     = 0.37f;
                breath_env     = 0.0f;
                inhaling       = true;
                target_hz      = gsr_audio_drive_to_hz(mode, a->drive);
                a->target_hz   = target_hz;
                cur_hz         = target_hz;
                a->target_gate = (mode != GsrAudioOff && a->has_contact) ? 1.0f : 0.0f;
            }
        } else {
            float want_gate = (mode == GsrAudioOff) ? 0.0f : a->target_gate;
            float g_coeff   = (want_gate > cur_gate) ? GATE_IN_COEFF : GATE_OUT_COEFF;
            cur_gate += g_coeff * (want_gate - cur_gate);
        }

        cur_hz  += PARAM_SLEW * (target_hz - cur_hz);
        cur_u   += PARAM_SLEW * (target_u - cur_u);
        cur_vol += VOL_SLEW * (target_vol - cur_vol);

        float dry      = 0.0f;
        // Hall echo, for the struck notes of BOWLS and CHIMES only. On the
        // continuous sounds it would shift the loudness as the pitch moves,
        // blurring the skin signal. rev_wet = 0 leaves the sound dry.
        float rev_send = 0.0f;
        float rev_fb   = 0.0f;
        float rev_damp = 0.0f;
        float rev_wet  = 0.0f;

        if(mode == GsrAudioBreath) {
            // Breath tide: ~5.6 breaths/min when calm (0.09346 Hz),
            // up to ~7.5 breaths/min when aroused (0.125 Hz).
            float inv_period = 0.093458f + 0.031542f * cur_u;
            lfo_phase = wrap_unit(lfo_phase + inv_period * INV_FS);

            if(lfo_phase < 0.42f) {
                inhaling = true;
                breath_env = 0.5f - 0.5f * precise_sin_unit(lfo_phase * (0.5f / 0.42f) + 0.25f);
            } else {
                inhaling = false;
                breath_env = 0.5f + 0.5f * precise_sin_unit((lfo_phase - 0.42f) * (0.5f / 0.58f) + 0.25f);
            }

            p0 = wrap_unit(p0 + cur_hz * INV_FS);
            p1 = wrap_unit(p1 + (cur_hz * 1.0028f + 0.24f) * INV_FS);
            p2 = wrap_unit(p2 + (cur_hz * 1.4988f) * INV_FS);
            p3 = wrap_unit(p3 + (cur_hz * 2.0f) * INV_FS);

            float chord = 0.36f * precise_sin_unit(p0)
                        + 0.30f * precise_sin_unit(p1)
                        + 0.20f * precise_sin_unit(p2)
                        + 0.14f * precise_sin_unit(p3);

            uint32_t nr = xorshift32(&rng);
            float white = ((float)((int32_t)(nr & 0xFFFFu) - 32768)) * (1.0f / 32768.0f);
            pink_b0 = 0.99765f * pink_b0 + white * 0.0990460f;
            pink_b1 = 0.96300f * pink_b1 + white * 0.2965164f;
            pink_b2 = 0.57000f * pink_b2 + white * 1.0526913f;
            float pink = (pink_b0 + pink_b1 + pink_b2 + white * 0.1848f) * 0.22f;

            float surf_alpha = 0.014f + 0.032f * breath_env + 0.014f * cur_u;
            noise_lp += surf_alpha * (pink - noise_lp);

            float chord_gain = 0.32f + 0.58f * breath_env;
            float surf_gain  = (0.06f + 0.16f * cur_u) * breath_env;
            float mix = chord * chord_gain + noise_lp * surf_gain;

            lp1 += 0.064f * (mix - lp1);
            dry = lp1 * 0.86f;

        } else if(mode == GsrAudioChord) {
            // Ambient chord (F major 9: C3, F3, A3, C4, E4, G4):
            // The pitch never slides; skin changes open and close the upper
            // layers instead.
            lfo_phase  = wrap_unit(lfo_phase  + 0.085f * INV_FS);
            lfo2_phase = wrap_unit(lfo2_phase + 0.133f * INV_FS);

            p0 = wrap_unit(p0 + 130.8128f * INV_FS);  // C3 grounding fifth bass
            p1 = wrap_unit(p1 + 174.6141f * INV_FS);  // F3 root (+ F4 octave)
            p2 = wrap_unit(p2 + 175.0400f * INV_FS);  // F3 warm chorus twin
            p3 = wrap_unit(p3 + 220.0000f * INV_FS);  // A3 warm major 3rd
            p4 = wrap_unit(p4 + 329.6276f * INV_FS);  // E4 major 7th
            p5 = wrap_unit(p5 + 391.9954f * INV_FS);  // G4 floating major 9th

            float swell1 = 0.84f + 0.16f * precise_sin_unit(lfo_phase);
            float swell2 = 0.84f + 0.16f * precise_sin_unit(lfo2_phase);

            float w_3rd = (0.14f + 0.22f * cur_u) * swell1;
            // Set from the resting point: at rest the 7th is barely open and
            // the 9th is silent, so a response is heard as both opening.
            float w_7th = clamp01((cur_u - (GSR_AUDIO_REST_NORM - 0.09f)) * 1.25f) * 0.22f * swell2;
            float w_9th = clamp01((cur_u - (GSR_AUDIO_REST_NORM + 0.09f)) * 1.60f) * 0.18f * swell1;

            float raw_mix = 0.26f * (precise_sin_unit(p0) + 0.35f * precise_sin_unit(2.0f * p0))
                          + 0.24f * (precise_sin_unit(p1) + 0.30f * precise_sin_unit(2.0f * p1))
                          + 0.20f * precise_sin_unit(p2)
                          + w_3rd * (precise_sin_unit(p3) + 0.25f * precise_sin_unit(2.0f * p3))
                          + w_7th * precise_sin_unit(p4)
                          + w_9th * precise_sin_unit(p5);

            // 2-pole low-pass: ~275 Hz when calm -> ~1,000 Hz when aroused.
            float filt_alpha = 0.036f + 0.095f * cur_u;
            lp1 += filt_alpha * (raw_mix - lp1);
            lp2 += filt_alpha * (lp1 - lp2);

            float dyn = 0.82f + 0.18f * cur_u;
            dry = lp2 * dyn * 0.78f;

        } else if(mode == GsrAudioBowls) {
            // Singing bowls: fixed pentatonic notes (no pitch sliding) that
            // fade in over ~130 ms and decay with a 2.2 s time constant over
            // a quiet D3/A3 bed, floating in a resonant hall.
            if(a->has_contact) {
                if(a->bowl_samples_until_next == 0) {
                    trigger_next_bowl(a, cur_u, &rng);
                    target_hz = a->target_hz;
                } else {
                    a->bowl_samples_until_next--;
                }
            }

            // Quiet continuous D3 + A3 grounding resonance bed:
            p0 = wrap_unit(p0 + 146.8324f * INV_FS);
            p1 = wrap_unit(p1 + 220.0000f * INV_FS);
            float bed = 0.13f * precise_sin_unit(p0) + 0.06f * precise_sin_unit(p1);

            float bowls_dry = 0.0f;
            float bowls_send = 0.0f;
            for(int b = 0; b < 2; b++) {
                if(a->bowl_dec[b] > 1e-4f) {
                    // 130 ms attack times 2.2 s decay (time constants):
                    a->bowl_atk_rem[b] *= 0.99984f;
                    a->bowl_dec[b]     *= 0.9999905f;
                    float env = a->bowl_dec[b] * (1.0f - a->bowl_atk_rem[b]);

                    float b_hz = a->bowl_hz[b];
                    float pa = wrap_unit(a->bowl_phase_a[b] + b_hz * INV_FS);
                    // Natural ~0.55 Hz singing-bowl shimmer between twin rims:
                    float pb = wrap_unit(a->bowl_phase_b[b] + (b_hz * 1.0022f + 0.28f) * INV_FS);
                    a->bowl_phase_a[b] = pa;
                    a->bowl_phase_b[b] = pb;

                    float voice = 0.50f * precise_sin_unit(pa)
                                + 0.44f * precise_sin_unit(pb)
                                + 0.18f * precise_sin_unit(2.0f * pa);
                    float sig = env * voice;
                    float w = a->bowl_wet[b];
                    bowls_dry  += sig * (1.15f - 0.55f * w);
                    bowls_send += sig * (0.60f + 0.70f * w);
                }
            }

            float raw_mix = bed + 0.54f * bowls_dry;
            float filt_alpha = 0.055f + 0.085f * cur_u;
            lp1 += filt_alpha * (raw_mix - lp1);
            lp2 += filt_alpha * (lp1 - lp2);
            dry      = lp2 * 0.78f;
            rev_send = bed * 0.50f + 0.54f * bowls_send;
            rev_fb   = 0.86f;
            rev_damp = 0.20f;
            rev_wet  = 0.52f - 0.10f * cur_u;

        } else if(mode == GsrAudioRain) {
            // Realistic rain: band-shaped pink/white rain sheet + organic
            // random-walk gusts + 4 overlapping broadband raindrop impacts +
            // sparse rising-chirp Minnaert puddle drips + whisper-quiet warmth.
            uint32_t nr = xorshift32(&rng);
            float white = ((float)((int32_t)(nr & 0xFFFFu) - 32768)) * (1.0f / 32768.0f);
            pink_b0 = 0.99765f * pink_b0 + white * 0.0990460f;
            pink_b1 = 0.96300f * pink_b1 + white * 0.2965164f;
            pink_b2 = 0.57000f * pink_b2 + white * 1.0526913f;
            float pink = (pink_b0 + pink_b1 + pink_b2 + white * 0.1848f) * 0.20f;

            // Non-periodic wind/rain-sheet gusts (two slow random walks):
            gust_fast += 0.0000083f * (white * 60.0f - gust_fast);
            gust_slow += 0.0000026f * (white * 90.0f - gust_slow);
            float gust = clampf(1.0f + gust_fast + gust_slow, 0.72f, 1.28f);

            // 1. Band-shaped rain sheet (~400 Hz HPF + 2-pole LPF opening from
            //    ~1.2 kHz drizzle in calm to ~3.0 kHz steady rain in arousal):
            float bed_in = 0.85f * pink + 0.15f * white;
            noise_hp  += 0.052f * (bed_in - noise_hp);
            float hp   = bed_in - noise_hp;
            float rain_alpha = clampf((0.15f + 0.16f * cur_u) * (0.90f + 0.12f * gust),
                                      0.12f, 0.34f);
            noise_lp  += rain_alpha * (hp - noise_lp);
            noise_lp2 += rain_alpha * (noise_lp - noise_lp2);
            float rain_bed = noise_lp2 * (0.34f + 0.38f * cur_u) * gust;

            // 2. Overlapping broadband raindrop micro-impacts (~18/s -> ~65/s):
            uint32_t thresh_imp = (uint32_t)(1610613.0f + 4205489.0f * cur_u);
            if(nr < thresh_imp) {
                uint8_t s = a->imp_next_slot & (GSR_AUDIO_RAIN_IMPACTS - 1u);
                a->imp_next_slot = (uint8_t)((s + 1u) & (GSR_AUDIO_RAIN_IMPACTS - 1u));
                uint32_t pr = xorshift32(&rng);
                float amp_u = (float)(pr & 0xFFu) * (1.0f / 255.0f);
                // Power-law amplitudes: many soft background drops, rare close drops.
                a->imp_env[s]   = (0.06f + 0.28f * amp_u * amp_u) * (0.65f + 0.325f * amp_u)
                                * (0.75f + 0.35f * cur_u);
                a->imp_dec[s]   = 0.986f + 0.009f * ((float)((pr >> 8) & 0xFFu) * (1.0f / 255.0f));
                a->imp_alpha[s] = 0.12f + 0.18f * ((float)((pr >> 16) & 0xFFu) * (1.0f / 255.0f));
            }
            float impacts = 0.0f;
            for(int k = 0; k < GSR_AUDIO_RAIN_IMPACTS; k++) {
                if(a->imp_env[k] > 1e-4f || fabsf(a->imp_lp[k]) > 1e-4f) {
                    // Feed scaled burst into the 1-pole filter so onset & decay
                    // are inherently smoothed (zero sample-to-sample pop).
                    float exc = (0.75f * pink + 0.25f * white) * a->imp_env[k];
                    a->imp_lp[k] += a->imp_alpha[k] * (exc - a->imp_lp[k]);
                    a->imp_env[k] *= a->imp_dec[k];
                    impacts += a->imp_lp[k];
                }
            }

            // 3. Sparse Minnaert water-bubble puddle drips (~1.5/s -> ~4.5/s):
            //    Real puddle drips chirp *upward* in pitch as the bubble pinches off.
            uint32_t dr = xorshift32(&rng);
            uint32_t thresh_drop = (uint32_t)(134218.0f + 268435.0f * cur_u);
            if((dr < thresh_drop) && (a->drop_s * a->drop_s + a->drop_c * a->drop_c < 0.001f)) {
                uint32_t pr = xorshift32(&rng);
                float drop_hz = 950.0f + (float)(pr & 0x1FFu) * 2.35f;  // 950..2150 Hz
                a->drop_w       = TWO_PI * drop_hz * INV_FS;
                a->drop_s       = 0.0f;
                a->drop_c       = 0.16f + 0.12f * cur_u;
                a->drop_atk_rem = 1.0f;
            }
            float nw_s = a->drop_s + a->drop_w * a->drop_c;
            float nw_c = a->drop_c - a->drop_w * nw_s;
            a->drop_s = nw_s * 0.9977f;
            a->drop_c = nw_c * 0.9977f;
            if(a->drop_w < TWO_PI * 3600.0f * INV_FS) {
                a->drop_w *= 1.00042f;  // upward bubble chirp
            }
            a->drop_atk_rem *= 0.982f;
            float drop = a->drop_s * (1.0f - a->drop_atk_rem);

            // 4. Very subtle distant D3/A3 warmth (keeps tiny speaker grounded):
            p0 = wrap_unit(p0 + cur_hz * INV_FS);
            p1 = wrap_unit(p1 + (cur_hz * 1.4988f + 0.18f) * INV_FS);
            float pad_raw = 0.07f * precise_sin_unit(p0) + 0.04f * precise_sin_unit(p1);
            lp1 += 0.032f * (pad_raw - lp1);

            dry = rain_bed + impacts + 0.30f * drop + lp1;

        } else if(mode == GsrAudioChimes) {
            // Plucked pentatonic wind chimes / kalimba: crisp felt-mallet
            // strikes with shimmering upper bar partial over a soft breeze bed,
            // blooming into a warm hall reverb.
            if(a->has_contact) {
                if(a->chime_samples_until_next == 0) {
                    trigger_next_chime(a, cur_u, &rng);
                    target_hz = a->target_hz;
                } else {
                    a->chime_samples_until_next--;
                }
            }

            // Whisper-quiet airy breeze + grounding D3/A3 undertone:
            uint32_t nr = xorshift32(&rng);
            float white = ((float)((int32_t)(nr & 0xFFFFu) - 32768)) * (1.0f / 32768.0f);
            pink_b0 = 0.99765f * pink_b0 + white * 0.0990460f;
            pink_b1 = 0.96300f * pink_b1 + white * 0.2965164f;
            pink_b2 = 0.57000f * pink_b2 + white * 1.0526913f;
            float pink = (pink_b0 + pink_b1 + pink_b2 + white * 0.1848f) * 0.20f;
            gust_slow += 0.0000040f * (white * 70.0f - gust_slow);
            float breeze_env = clampf(0.75f + gust_slow, 0.45f, 1.10f);
            noise_lp += (0.045f + 0.035f * cur_u) * (pink - noise_lp);
            p0 = wrap_unit(p0 + 146.8324f * INV_FS);
            p1 = wrap_unit(p1 + 220.0000f * INV_FS);
            float bed = 0.09f * precise_sin_unit(p0) + 0.05f * precise_sin_unit(p1)
                      + 0.11f * noise_lp * breeze_env;

            float chimes_dry  = 0.0f;
            float chimes_send = 0.0f;
            for(int c = 0; c < GSR_AUDIO_CHIME_VOICES; c++) {
                if(a->chime_dec[c] > 1e-4f) {
                    // ~4.5 ms soft attack, ~1.35 s body decay, ~0.35 s shimmer partial:
                    a->chime_atk_rem[c]  *= 0.9954f;
                    a->chime_dec[c]      *= 0.9999846f;
                    a->chime_over_dec[c] *= 0.999940f;
                    float atk  = 1.0f - a->chime_atk_rem[c];
                    float env  = a->chime_dec[c] * atk;
                    float oenv = a->chime_over_dec[c] * atk;

                    float c_hz = a->chime_hz[c];
                    float pa = wrap_unit(a->chime_phase[c] + c_hz * INV_FS);
                    // 2.756x free-bar chime overtone (classic wind-chime / marimba ring):
                    float po = wrap_unit(a->chime_over_phase[c] + (c_hz * 2.756f) * INV_FS);
                    a->chime_phase[c]      = pa;
                    a->chime_over_phase[c] = po;

                    float voice = env * (0.68f * precise_sin_unit(pa)
                                       + 0.22f * precise_sin_unit(2.0f * pa))
                                + oenv * (0.16f + 0.10f * cur_u) * precise_sin_unit(po);
                    float w = a->chime_wet[c];
                    chimes_dry  += voice * (1.10f - 0.50f * w);
                    chimes_send += voice * (0.55f + 0.75f * w);
                }
            }

            float raw_dry = bed + 0.48f * chimes_dry;
            lp1 += (0.14f + 0.16f * cur_u) * (raw_dry - lp1);
            dry      = lp1 * 0.80f;
            rev_send = bed * 0.40f + 0.52f * chimes_send;
            rev_fb   = 0.84f;
            rev_damp = 0.26f;
            rev_wet  = 0.48f - 0.10f * cur_u;

        } else {
            // GsrAudioDrone (also renders the fade-out when muting to
            // GsrAudioOff): 5-voice detuned drone.
            p0 = wrap_unit(p0 + cur_hz * INV_FS);
            p1 = wrap_unit(p1 + (cur_hz * 1.0034f + 0.32f) * INV_FS);
            p2 = wrap_unit(p2 + (cur_hz * 0.9969f - 0.23f) * INV_FS);
            p3 = wrap_unit(p3 + (cur_hz * 1.4988f + 0.15f) * INV_FS);
            p4 = wrap_unit(p4 + (cur_hz * 2.0021f - 0.18f) * INV_FS);
            lfo_phase = wrap_unit(lfo_phase + 0.14f * INV_FS);

            float v_root  = precise_sin_unit(p0)
                          + 0.50f * precise_sin_unit(2.0f * p0)
                          + 0.28f * precise_sin_unit(3.0f * p0);
            float v_uni1  = precise_sin_unit(p1) + 0.42f * precise_sin_unit(2.0f * p1);
            float v_uni2  = precise_sin_unit(p2) + 0.42f * precise_sin_unit(2.0f * p2);
            float v_fifth = precise_sin_unit(p3) + 0.30f * precise_sin_unit(2.0f * p3);
            float v_oct   = precise_sin_unit(p4);

            float fifth_w = 0.16f + 0.16f * cur_u;
            float oct_w   = 0.10f + 0.18f * cur_u;
            float raw_mix = 0.26f * v_root
                          + 0.22f * v_uni1
                          + 0.22f * v_uni2
                          + fifth_w * v_fifth
                          + oct_w * v_oct;

            float filt_alpha = 0.040f + 0.124f * cur_u;
            lp1 += filt_alpha * (raw_mix - lp1);
            lp2 += filt_alpha * (lp1 - lp2);

            float breath = 0.95f + 0.05f * precise_sin_unit(lfo_phase);
            float dyn    = 0.78f + 0.22f * cur_u;
            dry = lp2 * breath * dyn * 0.82f;
        }

        float mix_out = dry;
        if(rev_wet > 0.0f) {
            mix_out += rev_wet * fdn_reverb_step(a, rev_send, rev_fb, rev_damp);
        }
        float sample = mix_out * cur_gate * cur_vol * PCM_PEAK;

        if((cur_gate < 1e-4f && a->target_gate <= 0.0f && mode == a->pending_mode) ||
           (cur_vol < 1e-4f && target_vol <= 0.0f)) {
            out_pcm[i] = 0;
        } else {
            out_pcm[i] = fast_dither_pcm(sample, &rng);
        }
    }

    a->cur_hz        = cur_hz;
    a->cur_gate      = cur_gate;
    a->cur_u         = cur_u;
    a->cur_vol       = cur_vol;
    a->phases[0]     = p0;
    a->phases[1]     = p1;
    a->phases[2]     = p2;
    a->phases[3]     = p3;
    a->phases[4]     = p4;
    a->phases[5]     = p5;
    a->lfo_phase     = lfo_phase;
    a->lfo2_phase    = lfo2_phase;
    a->breath_level  = breath_env;
    a->breath_inhale = inhaling;
    a->lp1           = lp1;
    a->lp2           = lp2;
    a->pink_b0       = pink_b0;
    a->pink_b1       = pink_b1;
    a->pink_b2       = pink_b2;
    a->noise_lp      = noise_lp;
    a->noise_lp2     = noise_lp2;
    a->noise_hp      = noise_hp;
    a->gust_fast     = gust_fast;
    a->gust_slow     = gust_slow;
    a->rng           = rng;
}
