// Host tests for the Cardputer's GSR Audio, the skin signal played as sound:
//   cardputer/src/gsr_audio.c         48 kHz GSR audification & soundscapes

#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cardputer/src/gsr_audio.h"

// ── Standalone 48 kHz GSR audification ──────────────────────────────────

static void test_gsr_audio_settle_and_scale_invariance(void) {
    GsrAudio dry, warm;
    gsr_audio_init(&dry, GsrAudioDrone);
    gsr_audio_init(&warm, GsrAudioDrone);

    // Open-circuit (< 100 nS) stays silent.
    for(int i = 0; i < 20; i++) {
        gsr_audio_tick(&dry, 18.0f, true);
        assert(!dry.has_contact && dry.target_gate == 0.0f);
    }
    int16_t pcm[512];
    gsr_audio_render(&dry, pcm, 512);
    for(int i = 0; i < 512; i++) assert(pcm[i] == 0);

    // Fresh finger contact settles silently for GSR_AUDIO_SETTLE_TICKS - 1 ticks,
    // then opens cleanly right at the resting pitch with zero startle jump.
    for(int t = 1; t <= GSR_AUDIO_SETTLE_TICKS; t++) {
        gsr_audio_tick(&dry, 1500.0f, true);
        gsr_audio_tick(&warm, 15000.0f, true);
        if(t < GSR_AUDIO_SETTLE_TICKS) {
            assert(!dry.has_contact && dry.target_gate == 0.0f);
        }
    }
    assert(dry.has_contact && dry.target_gate == 1.0f);
    assert(fabsf(dry.pitch_norm - GSR_AUDIO_REST_NORM) < 1e-4f);
    assert(fabsf(warm.pitch_norm - GSR_AUDIO_REST_NORM) < 1e-4f);

    // Same 10% proportional rise on dry (1.5 uS) and warm (15 uS) skin gives
    // identical pitch movement.
    for(int t = 0; t < 15; t++) {
        float frac = 1.0f + 0.10f * ((float)(t + 1) / 15.0f);
        gsr_audio_tick(&dry, 1500.0f * frac, true);
        gsr_audio_tick(&warm, 15000.0f * frac, true);
    }
    assert(dry.pitch_norm > GSR_AUDIO_REST_NORM + 0.10f);
    assert(fabsf(dry.pitch_norm - warm.pitch_norm) < 1e-4f);
    assert(fabsf(dry.target_hz - warm.target_hz) < 5e-3f);

    // Musical pitch helper formats standard note names cleanly.
    char note[8];
    gsr_audio_hz_note_name(110.0f, note, sizeof(note));
    assert(strcmp(note, "A2") == 0);
    gsr_audio_hz_note_name(130.8128f, note, sizeof(note));
    assert(strcmp(note, "C3") == 0);
    gsr_audio_hz_note_name(196.0f, note, sizeof(note));
    assert(strcmp(note, "G3") == 0);
    gsr_audio_hz_note_name(329.6276f, note, sizeof(note));
    assert(strcmp(note, "E4") == 0);
    printf("  contact settle, dry/warm scale invariance, and note labels: ok\n");
}

static void test_gsr_audio_arousal_relax_and_gait_filter(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) {
        gsr_audio_tick(&a, 5000.0f, true);
    }
    float rest_hz = a.target_hz;
    float expect_rest = gsr_audio_drive_to_hz(GsrAudioDrone, 0.0f);
    assert(fabsf(rest_hz - expect_rest) < 0.2f);
    // Past the settling minute, so the starting point no longer moves.
    for(int t = 0; t < GSR_AUDIO_SETTLING_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
    assert(a.settling_left == 0);
    assert(fabsf(a.target_hz - rest_hz) < 0.01f);

    // 1.8 Hz walking footstep ripple (+/- 40 nS around 5000 nS) is rejected.
    for(int t = 0; t < 100; t++) {
        float step_ripple = 40.0f * sinf(2.0f * 3.14159265f * 1.8f * ((float)t * 0.1f));
        gsr_audio_tick(&a, 5000.0f + step_ripple, true);
        if(t > 20) {
            assert(fabsf(a.target_hz - rest_hz) < 1.0f);
        }
    }

    // Startle (+15% rise over 2 s) glides pitch smoothly upward; gradual breath
    // recovery back below 5000 nS glides pitch down below the resting note.
    for(int t = 1; t <= 20; t++) {
        gsr_audio_tick(&a, 5000.0f * (1.0f + 0.15f * ((float)t / 20.0f)), true);
    }
    float peak_hz = a.target_hz;
    assert(peak_hz > rest_hz + 45.0f);

    for(int t = 1; t <= 80; t++) {
        float u = (float)t / 80.0f;
        float ns = 5750.0f - (5750.0f - 4600.0f) * u;
        gsr_audio_tick(&a, ns, true);
    }
    assert(a.target_hz < rest_hz - 10.0f);

    // Single-tick > 500 nS cuff re-seat jump re-primes without spiking slope,
    // and the step is heard in full.
    for(int t = 0; t < 100; t++) gsr_audio_tick(&a, 4600.0f, true);
    gsr_audio_tick(&a, 6200.0f, true);
    assert(fabsf(a.smooth_dlog_s) < 1e-5f);
    assert(fabsf(a.target_hz - rest_hz * powf(6200.0f / 5000.0f, 1.5f)) < 0.1f);

    // Regression test: putting fingers on the cuffs gradually over 1.5 s
    // (300 nS -> 4500 nS ramp) must NEVER leave lpf3_ns lagging behind raw_ns
    // when contact settles, so pitch opens right at the calm resting hum
    // and stays there instead of jumping to maximum frequency!
    GsrAudio grab;
    gsr_audio_init(&grab, GsrAudioDrone);
    for(int t = 0; t < 15; t++) {
        float ramp_ns = 300.0f + (4500.0f - 300.0f) * ((float)(t + 1) / 15.0f);
        gsr_audio_tick(&grab, ramp_ns, true);
    }
    for(int t = 0; t < 30; t++) {
        gsr_audio_tick(&grab, 4500.0f, true);
    }
    assert(grab.has_contact);
    assert(fabsf(grab.target_hz - expect_rest) < 0.5f);
    assert(fabsf(grab.pitch_norm - GSR_AUDIO_REST_NORM) < 0.005f);

    // Sensitivity control (10%..150%): 10% vs 100% vs 150% scales response
    // amplitude while the starting point stays at GSR_AUDIO_REST_NORM,
    // and clamps out-of-range inputs cleanly to [10%, 150%].
    GsrAudio low_s, mid_s, hi_s, clamp_lo, clamp_hi;
    gsr_audio_init(&low_s,    GsrAudioDrone);
    gsr_audio_init(&mid_s,    GsrAudioDrone);
    gsr_audio_init(&hi_s,     GsrAudioDrone);
    gsr_audio_init(&clamp_lo, GsrAudioDrone);
    gsr_audio_init(&clamp_hi, GsrAudioDrone);
    gsr_audio_set_sensitivity_pct(&low_s,    10);
    gsr_audio_set_sensitivity_pct(&mid_s,    100);
    gsr_audio_set_sensitivity_pct(&hi_s,     150);
    gsr_audio_set_sensitivity_pct(&clamp_lo, 1);
    gsr_audio_set_sensitivity_pct(&clamp_hi, 500);
    assert(fabsf(clamp_lo.sens_scale - 0.10f) < 1e-5f);
    assert(fabsf(clamp_hi.sens_scale - 1.50f) < 1e-5f);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) {
        gsr_audio_tick(&low_s, 5000.0f, true);
        gsr_audio_tick(&mid_s, 5000.0f, true);
        gsr_audio_tick(&hi_s,  5000.0f, true);
    }
    assert(fabsf(low_s.pitch_norm - GSR_AUDIO_REST_NORM) < 1e-4f);
    assert(fabsf(hi_s.pitch_norm  - GSR_AUDIO_REST_NORM) < 1e-4f);
    for(int t = 1; t <= 12; t++) {
        float ns = 5000.0f * (1.0f + 0.04f * ((float)t / 12.0f));
        gsr_audio_tick(&low_s, ns, true);
        gsr_audio_tick(&mid_s, ns, true);
        gsr_audio_tick(&hi_s,  ns, true);
    }
    assert(low_s.pitch_norm > GSR_AUDIO_REST_NORM);
    assert(mid_s.pitch_norm > low_s.pitch_norm + 0.06f);
    assert(hi_s.pitch_norm  > mid_s.pitch_norm + 0.04f);

    // Logarithmic volume curve: 6.0 dB per 10% step down to -54 dB at 10%, 0 at 0%.
    assert(gsr_audio_volume_pct_to_gain(0) == 0.0f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(100) - 1.0f) < 1e-5f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(80)  - 0.251189f) < 1e-4f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(50)  - 0.031623f) < 1e-4f);
    assert(fabsf(gsr_audio_volume_pct_to_gain(10)  - 0.001995f) < 1e-5f);
    printf("  arousal glide, gait filter, 10-150%% sensitivity & log volume curve: ok\n");
}

static void test_gsr_audio_modes_click_free_render(void) {
    assert(GSR_AUDIO_SAMPLE_RATE == 48000);
    assert(GsrAudioModeCount == 7);  // Off + Drone, Breath, Chord, Bowls, Rain, Chimes

    // Forward & backward soundscape cycling covers all 6 active soundscapes cleanly.
    GsrAudioMode cur = GsrAudioDrone;
    for(int i = 0; i < 6; i++) cur = gsr_audio_cycle_soundscape(cur, true);
    assert(cur == GsrAudioDrone);
    cur = gsr_audio_cycle_soundscape(GsrAudioDrone, false);
    assert(cur == GsrAudioChimes);

    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    gsr_audio_set_volume_pct(&a, 100);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS + 5; t++) {
        gsr_audio_tick(&a, 4000.0f, true);
    }

    int16_t pcm[3840];  // 80 ms block at 48 kHz
    int16_t prev = 0;
    const GsrAudioMode modes[6] = {
        GsrAudioDrone, GsrAudioBreath, GsrAudioChord,
        GsrAudioBowls, GsrAudioRain,   GsrAudioChimes
    };

    for(int m = 0; m < 6; m++) {
        gsr_audio_set_mode(&a, modes[m]);
        int32_t max_abs = 0;
        int32_t max_step = 0;
        float min_breath = 1.0f, max_breath = 0.0f;
        for(int blk = 0; blk < 28; blk++) {  // ~2.24 s per soundscape
            if(blk == 8) gsr_audio_set_volume_pct(&a, 60);
            if(blk == 12) gsr_audio_set_volume_pct(&a, 100);
            gsr_audio_tick(&a, 4000.0f + 35.0f * (float)blk, true);
            gsr_audio_render(&a, pcm, 3840);
            if(modes[m] == GsrAudioBreath) {
                if(a.breath_level < min_breath) min_breath = a.breath_level;
                if(a.breath_level > max_breath) max_breath = a.breath_level;
            }
            for(size_t i = 0; i < 3840; i++) {
                int32_t v = pcm[i] < 0 ? -(int32_t)pcm[i] : (int32_t)pcm[i];
                if(v > max_abs) max_abs = v;
                int32_t step = (int32_t)pcm[i] - (int32_t)prev;
                if(step < 0) step = -step;
                if(step > max_step) max_step = step;
                prev = pcm[i];
            }
        }
        assert(max_abs > 2500 && max_abs <= 30000);
        // Continuous 48 kHz audio across all 6 soundscapes never clicks sample-to-sample.
        assert(max_step < 2600);
        if(modes[m] == GsrAudioBreath) {
            assert(max_breath - min_breath > 0.25f);
        }
    }

    // Muting (GsrAudioOff) is also the Esc fade (gsr_audio_cardputer_stop):
    // from full sound it reaches exact zero, with no click, within two
    // 80 ms blocks, and the block that finishes the fade ends in silence.
    gsr_audio_set_mode(&a, GsrAudioDrone);
    int32_t steady_step = 0;
    for(int blk = 0; blk < 60; blk++) {  // 4.8 s: the 400 ms fade-in is done
        gsr_audio_tick(&a, 4000.0f, true);
        gsr_audio_render(&a, pcm, 3840);
        for(size_t i = 1; blk >= 30 && i < 3840; i++) {
            int32_t step = abs((int32_t)pcm[i] - (int32_t)pcm[i - 1]);
            if(step > steady_step) steady_step = step;
        }
    }
    assert(a.cur_gate > 0.99f);
    prev = pcm[3839];
    gsr_audio_set_mode(&a, GsrAudioOff);
    int blocks = 0;
    int32_t fade_step = 0;
    while(!(a.mode == GsrAudioOff && a.cur_gate == 0.0f)) {
        gsr_audio_render(&a, pcm, 3840);
        blocks++;
        for(size_t i = 0; i < 3840; i++) {
            int32_t step = (int32_t)pcm[i] - (int32_t)prev;
            if(step < 0) step = -step;
            if(step > fade_step) fade_step = step;
            prev = pcm[i];
        }
        assert(blocks <= 2);
    }
    assert(fade_step <= steady_step);  // no bigger than the note's own waveform
    for(size_t i = 3000; i < 3840; i++) assert(pcm[i] == 0);
    gsr_audio_render(&a, pcm, 3840);
    for(size_t i = 0; i < 3840; i++) assert(pcm[i] == 0);
    printf("  all 6 soundscapes (DRONE, BREATH, CHORD, BOWLS, RAIN, CHIMES), mute/Esc fade: ok\n");
}

static void test_gsr_audio_rain_drops_and_bowl_note(void) {
    // RAIN: at rest (u ~ 0.30) sparse Minnaert puddle drips come at ~2.4/s
    // starting in 950..2150 Hz and chirping upward as they decay, alongside
    // frequent broadband raindrop micro-impacts (~32/s).
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioRain);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS + 5; t++) gsr_audio_tick(&a, 4000.0f, true);
    int16_t one;
    int drips = 0;
    int impacts = 0;
    bool saw_chirp_up = false;
    float lo = 1e9f, hi = 0.0f;
    for(int t = 0; t < 120; t++) {  // 12 s
        gsr_audio_tick(&a, 4000.0f, true);
        for(int i = 0; i < 4800; i++) {
            float before_atk = a.drop_atk_rem;
            float before_w   = a.drop_w;
            uint8_t before_imp = a.imp_next_slot;
            gsr_audio_render(&a, &one, 1);
            if(a.imp_next_slot != before_imp) impacts++;
            if(a.drop_atk_rem > before_atk) {
                drips++;
                float hz = a.drop_w * (float)GSR_AUDIO_SAMPLE_RATE / (2.0f * 3.14159265f);
                if(hz < lo) lo = hz;
                if(hz > hi) hi = hz;
            } else if(a.drop_w > before_w && (a.drop_s * a.drop_s + a.drop_c * a.drop_c) > 0.001f) {
                saw_chirp_up = true;
            }
        }
    }
    assert(impacts >= 200 && impacts <= 800);
    assert(drips >= 10 && drips <= 80);
    assert(lo >= 949.0f && hi <= 2200.0f && hi - lo > 400.0f);
    assert(saw_chirp_up);

    // BOWLS & CHIMES: the pitch shown stays on the note last struck; the 10 Hz
    // tick must not overwrite it.
    GsrAudio b;
    gsr_audio_init(&b, GsrAudioBowls);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&b, 4000.0f, true);
    int16_t pcm[4800];
    for(int t = 0; t < 30; t++) {  // 3 s: the first strike is at 0.15 s
        gsr_audio_tick(&b, 4000.0f * (1.0f + 0.004f * (float)t), true);
        gsr_audio_render(&b, pcm, 4800);
    }
    int last_b = b.bowl_next_slot ^ 1;
    assert(b.bowl_dec[last_b] > 0.0f);
    assert(fabsf(b.target_hz - b.bowl_hz[last_b]) < 1e-3f);

    GsrAudio c;
    gsr_audio_init(&c, GsrAudioChimes);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&c, 4000.0f, true);
    for(int t = 0; t < 20; t++) {  // 2 s: the first chime is at 0.12 s
        gsr_audio_tick(&c, 4000.0f * (1.0f + 0.003f * (float)t), true);
        gsr_audio_render(&c, pcm, 4800);
    }
    int last_c = (c.chime_next_slot + GSR_AUDIO_CHIME_VOICES - 1) % GSR_AUDIO_CHIME_VOICES;
    assert(c.chime_dec[last_c] > 0.0f);
    assert(fabsf(c.target_hz - c.chime_hz[last_c]) < 1e-3f);
    printf("  RAIN impacts + upward-chirp drips, BOWLS & CHIMES struck note: ok\n");
}

// Takes the skin signal from `from` to `to` nS over `ticks`, then holds it for
// `hold` ticks.
static void gsr_audio_move_and_hold(GsrAudio* a, float from, float to, int ticks, int hold) {
    for(int t = 1; t <= ticks; t++) {
        gsr_audio_tick(a, from + (to - from) * ((float)t / (float)ticks), true);
    }
    for(int t = 0; t < hold; t++) gsr_audio_tick(a, to, true);
}

static void test_gsr_audio_relax_goes_on_and_stays(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    // Touch and steady skin through the settling minute: the starting point stays.
    gsr_audio_move_and_hold(&a, 8000.0f, 8000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    float prev_hz = a.target_hz;
    assert(fabsf(prev_hz - GSR_AUDIO_DRONE_REST_HZ) < 0.1f);

    // Relax by 20% again and again (down to a quarter of the start): every step
    // lowers the pitch by the same interval, 0.8^1.5.
    float ns = 8000.0f;
    for(int step = 0; step < 6; step++) {
        float low_hz = 1e9f;
        for(int t = 1; t <= 300; t++) {
            gsr_audio_tick(&a, ns * (1.0f - 0.2f * ((float)t / 300.0f)), true);
            assert(a.target_hz <= low_hz + 0.01f);  // never rises on the way down
            low_hz = a.target_hz;
        }
        ns *= 0.8f;
        gsr_audio_move_and_hold(&a, ns, ns, 1, 100);
        float settled_hz = a.target_hz;
        assert(fabsf(settled_hz / prev_hz - powf(0.8f, 1.5f)) < 0.002f);
        // Ten minutes of steady skin: the pitch does not creep at all.
        gsr_audio_move_and_hold(&a, ns, ns, 1, 6000);
        assert(fabsf(a.target_hz - settled_hz) < 0.02f);
        prev_hz = settled_hz;
    }
    assert(a.target_hz < 30.0f);

    // A quick fall (20% in 3 s) sinks to its level and never climbs back.
    GsrAudio quick;
    gsr_audio_init(&quick, GsrAudioDrone);
    gsr_audio_move_and_hold(&quick, 5000.0f, 5000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    float lowest_hz = quick.target_hz;
    for(int t = 1; t <= 600; t++) {
        gsr_audio_tick(&quick, (t < 30) ? 5000.0f - 1000.0f * ((float)t / 30.0f) : 4000.0f, true);
        assert(quick.target_hz <= lowest_hz + 0.01f);
        lowest_hz = quick.target_hz;
    }

    // Up works the same way: four times the skin signal is three octaves.
    GsrAudio up;
    gsr_audio_init(&up, GsrAudioDrone);
    gsr_audio_move_and_hold(&up, 4000.0f, 4000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    gsr_audio_move_and_hold(&up, 4000.0f, 16000.0f, 600, 200);
    assert(fabsf(up.target_hz - 8.0f * GSR_AUDIO_DRONE_REST_HZ) < 3.0f);
    float held_hz = up.target_hz;
    gsr_audio_move_and_hold(&up, 16000.0f, 16000.0f, 1, 6000);
    assert(fabsf(up.target_hz - held_hz) < 0.05f);

    // Lifting the fingers off and on sets a new starting point.
    gsr_audio_tick(&up, 20.0f, true);
    gsr_audio_move_and_hold(&up, 16000.0f, 16000.0f, 1, GSR_AUDIO_SETTLE_TICKS);
    assert(fabsf(up.target_hz - GSR_AUDIO_DRONE_REST_HZ) < 0.1f);

    // The only stops are the edges of hearing, and BOWLS and CHIMES stay on
    // pentatonic notes all the way out.
    assert(gsr_audio_drive_to_hz(GsrAudioDrone, -9.0f) == GSR_AUDIO_MIN_HZ);
    assert(gsr_audio_drive_to_hz(GsrAudioDrone, 9.0f) == GSR_AUDIO_MAX_HZ);
    const GsrAudioMode struck[2] = {GsrAudioBowls, GsrAudioChimes};
    for(int k = 0; k < 2; k++) {
        assert(fabsf(gsr_audio_drive_to_hz(struck[k], 0.0f) - (k ? 440.0f : 220.0f)) < 0.01f);
        float last = 0.0f;
        for(float d = -2.0f; d <= 2.0f; d += 0.01f) {
            float hz = gsr_audio_drive_to_hz(struck[k], d);
            int semi = ((int)lroundf(12.0f * log2f(hz / 146.8324f)) % 12 + 12) % 12;
            assert(semi == 0 || semi == 2 || semi == 4 || semi == 7 || semi == 9);
            assert(hz >= last);
            last = hz;
        }
    }
    printf("  relaxing goes on lower and stays, no creep, no limits: ok\n");
}

// The settling minute: fresh cuffs read higher and higher for a minute or two
// (walks 009, 019 and 123). The starting point follows for the first minute,
// so the sound ends near the resting note, and then it never moves again.
// Every fresh touch gets its own settling minute.
static void test_gsr_audio_settling_minute(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    for(int touch = 0; touch < 2; touch++) {
        if(touch) gsr_audio_tick(&a, 20.0f, true);  // fingers off and on again
        gsr_audio_move_and_hold(&a, 2000.0f, 2000.0f, 1, GSR_AUDIO_SETTLE_TICKS);
        assert(a.has_contact && a.settling_left >= GSR_AUDIO_SETTLING_TICKS - 1);

        // Half as much again over the minute: fast at first, then levelling off.
        for(int t = 1; t <= GSR_AUDIO_SETTLING_TICKS; t++) {
            gsr_audio_tick(&a, 3000.0f - 1000.0f * expf(-(float)t / 150.0f), true);
        }
        assert(a.settling_left == 0);
        gsr_audio_move_and_hold(&a, 3000.0f, 3000.0f, 1, 1200);

        // Within a semitone of the resting note. Without the settling minute it
        // would be 1.5^1.5 times higher, over 10 semitones.
        float settled_hz = a.target_hz;
        assert(fabsf(12.0f * log2f(settled_hz / GSR_AUDIO_DRONE_REST_HZ)) < 1.0f);

        // After the minute: ten minutes of steady skin, no creep at all.
        gsr_audio_move_and_hold(&a, 3000.0f, 3000.0f, 1, 6000);
        assert(fabsf(a.target_hz - settled_hz) < 0.02f);
    }
    printf("  settling minute takes up climbing cuffs, then holds still: ok\n");
}

// Fast steps (more than GSR_AUDIO_JUMP_NS in a tick) are heard as they are,
// so nothing is left over afterwards: a fast rise and a slow fall end higher
// only by as much as the skin does (walk 019 at 47 min), and a brief glitch
// leaves no trace (walk 0042).
static void test_gsr_audio_fast_steps_are_heard(void) {
    GsrAudio a;
    gsr_audio_init(&a, GsrAudioDrone);
    gsr_audio_move_and_hold(&a, 8000.0f, 8000.0f, 1,
                            GSR_AUDIO_SETTLE_TICKS + GSR_AUDIO_SETTLING_TICKS);
    const float start_hz = a.target_hz;

    // 8000 -> 12000 nS in 0.4 s, held for 5 s, then down to 9200 nS over 30 s.
    gsr_audio_move_and_hold(&a, 8000.0f, 12000.0f, 4, 50);
    assert(a.target_hz > 1.5f * start_hz);
    gsr_audio_move_and_hold(&a, 12000.0f, 9200.0f, 300, 100);
    assert(fabsf(a.target_hz - start_hz * powf(9200.0f / 8000.0f, 1.5f)) < 0.5f);

    // A one-tick glitch up, then back down in steps too small to count as jumps.
    const float before_hz = a.target_hz;
    gsr_audio_tick(&a, 11500.0f, true);
    gsr_audio_move_and_hold(&a, 11500.0f, 9200.0f, 10, 200);
    assert(fabsf(a.target_hz - before_hz) < 0.05f);
    printf("  fast steps heard in full, nothing left over: ok\n");
}

// Only BOWLS and CHIMES have the hall echo, and there it reaches the output.
static void test_gsr_audio_echo_only_on_struck_notes(void) {
    static GsrAudio with, without;
    static int16_t pcm_with[4800], pcm_without[4800];
    for(int m = GsrAudioDrone; m < GsrAudioModeCount; m++) {
        gsr_audio_init(&with, (GsrAudioMode)m);
        gsr_audio_set_volume_pct(&with, 100);
        for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&with, 5000.0f, true);
        for(int t = 0; t < 10; t++) {  // 1.0 s: the first strike is at 0.15 s
            gsr_audio_tick(&with, 5000.0f, true);
            gsr_audio_render(&with, pcm_with, 4800);
        }
        int32_t fdn_peak = 0;
        for(size_t i = 0; i < GSR_AUDIO_FDN_TOTAL; i++) {
            int32_t v = abs(with.fdn_buf[i]);
            if(v > fdn_peak) fdn_peak = v;
        }
        // Render the same 100 ms again with the stored echo wiped.
        without = with;
        memset(without.fdn_buf, 0, sizeof(without.fdn_buf));
        memset(without.fdn_lp, 0, sizeof(without.fdn_lp));
        gsr_audio_render(&with, pcm_with, 4800);
        gsr_audio_render(&without, pcm_without, 4800);
        int32_t heard = 0;
        for(size_t i = 0; i < 4800; i++) {
            int32_t d = abs((int32_t)pcm_with[i] - (int32_t)pcm_without[i]);
            if(d > heard) heard = d;
        }
        if(m == GsrAudioBowls || m == GsrAudioChimes) {
            assert(fdn_peak > 400 && fdn_peak < 32700);
            assert(heard > 300);
        } else {
            assert(fdn_peak == 0 && heard == 0);
        }
    }
    printf("  hall echo heard on BOWLS and CHIMES, absent elsewhere: ok\n");
}

// CHORD: the 7th (E4) and 9th (G4) are closed or nearly so at rest and open
// with a response, wherever the resting point is set.
static float gsr_audio_tone_level(const int16_t* pcm, size_t n, float hz) {
    float re = 0.0f, im = 0.0f;
    for(size_t i = 0; i < n; i++) {
        float t = 2.0f * 3.14159265f * fmodf(hz * (float)i / (float)GSR_AUDIO_SAMPLE_RATE, 1.0f);
        re += (float)pcm[i] * cosf(t);
        im += (float)pcm[i] * sinf(t);
    }
    return 2.0f * sqrtf(re * re + im * im) / (float)n;
}

static void test_gsr_audio_chord_opens_from_rest(void) {
    static GsrAudio a;
    static int16_t pcm[48000];
    float e4[2], g4[2];
    const float us[2] = {GSR_AUDIO_REST_NORM, GSR_AUDIO_REST_NORM + 0.20f};
    for(int k = 0; k < 2; k++) {
        gsr_audio_init(&a, GsrAudioChord);
        gsr_audio_set_volume_pct(&a, 100);
        for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
        a.pitch_norm = us[k];
        for(int t = 0; t < 4; t++) gsr_audio_render(&a, pcm, 48000);  // fade-in done
        e4[k] = gsr_audio_tone_level(pcm, 48000, 329.6276f);
        g4[k] = gsr_audio_tone_level(pcm, 48000, 391.9954f);
    }
    assert(e4[1] > 3.0f * e4[0]);
    assert(g4[0] < 20.0f && g4[1] > 300.0f);
    printf("  CHORD upper notes open from rest: ok\n");
}

// CHIMES: with steady skin most strikes stay on the note the signal points to.
static void test_gsr_audio_chimes_hold_steady(void) {
    static GsrAudio a;
    static int16_t pcm[480];
    gsr_audio_init(&a, GsrAudioChimes);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
    float own = gsr_audio_drive_to_hz(GsrAudioChimes, 0.0f);
    int strikes = 0, on_note = 0, moved = 0;
    for(int t = 0; t < 60000; t++) {  // 10 min in 10 ms steps
        uint32_t before = a.chime_samples_until_next;
        gsr_audio_render(&a, pcm, 480);
        if(a.chime_samples_until_next > before) {
            strikes++;
            if(fabsf(a.target_hz - own) < 0.01f) on_note++;
            else moved++;
        }
    }
    assert(strikes > 200);
    assert(on_note > strikes * 3 / 4);
    assert(moved > 0);  // still a little variation

    // Minimum clamped frequency still maps to a valid note name ("D#0").
    char note[8];
    gsr_audio_hz_note_name(GSR_AUDIO_MIN_HZ, note, sizeof(note));
    assert(strcmp(note, "D#0") == 0);

    // Unmuting back to the same mode mid-fade immediately restores target_gate.
    gsr_audio_init(&a, GsrAudioDrone);
    for(int t = 0; t < GSR_AUDIO_SETTLE_TICKS; t++) gsr_audio_tick(&a, 5000.0f, true);
    gsr_audio_render(&a, pcm, 480);  // cur_gate > 0
    gsr_audio_set_mode(&a, GsrAudioOff);
    assert(a.target_gate == 0.0f);
    gsr_audio_set_mode(&a, GsrAudioDrone);
    assert(a.target_gate == 1.0f);
    printf("  CHIMES: %d of %d strikes on the signal's own note when steady: ok\n",
           on_note, strikes);
}

int main(void) {
    printf("GSR audio:\n");
    test_gsr_audio_settle_and_scale_invariance();
    test_gsr_audio_arousal_relax_and_gait_filter();
    test_gsr_audio_modes_click_free_render();
    test_gsr_audio_rain_drops_and_bowl_note();
    test_gsr_audio_relax_goes_on_and_stays();
    test_gsr_audio_settling_minute();
    test_gsr_audio_fast_steps_are_heard();
    test_gsr_audio_echo_only_on_struck_notes();
    test_gsr_audio_chord_opens_from_rest();
    test_gsr_audio_chimes_hold_steady();
    printf("All GSR audio tests passed.\n");
    return 0;
}
