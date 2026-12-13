// test_audio_recorder.c — Host-side tests for cardputer_audio/src/flip_recorder.c
// and cardputer_audio/src/wav_header.c.

#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "cardputer_audio/src/audio_limiter.h"
#include "cardputer_audio/src/flip_recorder.h"
#include "cardputer_audio/src/wav_header.h"

static uint16_t read_u16_le(const uint8_t* p) {
    return (uint16_t)(p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t* p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void test_delay_and_face_up_down_cycle(void) {
    FlipRecorder r;
    flip_recorder_init(&r);
    assert(r.state == FLIP_STATE_IDLE);

    // Start face up while idle: never starts recording.
    assert(flip_recorder_tick(&r, 1.0f, 0) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 500) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_IDLE);

    // Press record button at t = 1000: enters 10-second delay.
    assert(flip_recorder_press(&r, 1000) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_DELAY);
    assert(flip_recorder_delay_remaining_ms(&r, 1000) == 10000);
    assert(flip_recorder_delay_remaining_ms(&r, 4000) == 7000);

    // Stay face up during the delay: still doesn't record before 10 s is up.
    assert(flip_recorder_tick(&r, 1.0f, 5000) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_DELAY);

    // Turn face down before the 10 s countdown finishes.
    assert(flip_recorder_tick(&r, -0.95f, 8000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, -0.95f, 8300) == FLIP_ACTION_NONE);
    assert(r.confirmed_orient == FLIP_ORIENT_FACE_DOWN);

    // At t = 10999 (1 ms left), still waiting.
    assert(flip_recorder_tick(&r, -0.95f, 10999) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_DELAY);
    assert(flip_recorder_delay_remaining_ms(&r, 10999) == 1);

    // At t = 11000 (10 s elapsed), arms without recording since it's face down.
    assert(flip_recorder_tick(&r, -0.95f, 11000) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_ARMED);
    assert(flip_recorder_delay_remaining_ms(&r, 11000) == 0);

    // Brief bump face up (< 300 ms) does not trigger recording.
    assert(flip_recorder_tick(&r, 0.9f, 12000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 0.9f, 12250) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 0.0f, 12260) == FLIP_ACTION_NONE);  // back to tilted
    assert(r.state == FLIP_STATE_ARMED);

    // Sustained face up (>= 300 ms) starts recording.
    assert(flip_recorder_tick(&r, 0.9f, 13000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 0.8f, 13299) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 0.8f, 13300) == FLIP_ACTION_START_RECORDING);
    assert(r.state == FLIP_STATE_RECORDING);

    // Tilting toward mouth (dead band between -0.65 and +0.65) keeps recording.
    assert(flip_recorder_tick(&r, 0.2f, 14000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, -0.5f, 15000) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_RECORDING);

    // Brief dip face down (< 300 ms) does not stop recording.
    assert(flip_recorder_tick(&r, -0.9f, 16000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, -0.9f, 16200) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 0.1f, 16250) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_RECORDING);

    // Sustained face down (>= 300 ms) stops recording.
    assert(flip_recorder_tick(&r, -0.9f, 17000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, -0.9f, 17300) == FLIP_ACTION_STOP_RECORDING);
    assert(r.state == FLIP_STATE_SAVING);

    // Once saved, returns to ARMED (ready for the next clip).
    flip_recorder_save_done(&r);
    assert(r.state == FLIP_STATE_ARMED);

    // Flipping face up again starts a second clip.
    assert(flip_recorder_tick(&r, 0.95f, 20000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 0.95f, 20300) == FLIP_ACTION_START_RECORDING);
    assert(r.state == FLIP_STATE_RECORDING);
}

static void test_already_face_up_when_delay_ends(void) {
    FlipRecorder r;
    flip_recorder_init(&r);

    // Confirm face up before pressing record.
    assert(flip_recorder_tick(&r, 1.0f, 0) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 300) == FLIP_ACTION_NONE);
    assert(r.confirmed_orient == FLIP_ORIENT_FACE_UP);

    // Press at t = 1000 and keep face up for 10 seconds -> starts at t = 11000.
    assert(flip_recorder_press(&r, 1000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 10999) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 11000) == FLIP_ACTION_START_RECORDING);
    assert(r.state == FLIP_STATE_RECORDING);
}

static void test_manual_cancel_stop_and_failure(void) {
    FlipRecorder r;
    flip_recorder_init(&r);

    // Cancel during delay.
    assert(flip_recorder_press(&r, 0) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_DELAY);
    assert(flip_recorder_press(&r, 2000) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_IDLE);

    // Manual stop while recording disarms after save.
    assert(flip_recorder_tick(&r, 1.0f, 3000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 3300) == FLIP_ACTION_NONE);
    assert(flip_recorder_press(&r, 4000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 14000) == FLIP_ACTION_START_RECORDING);
    assert(flip_recorder_press(&r, 15000) == FLIP_ACTION_STOP_RECORDING);
    assert(r.state == FLIP_STATE_SAVING);
    // Button press while saving is ignored.
    assert(flip_recorder_press(&r, 15100) == FLIP_ACTION_NONE);
    flip_recorder_save_done(&r);
    assert(r.state == FLIP_STATE_IDLE);

    // Start failure returns cleanly to IDLE.
    assert(flip_recorder_press(&r, 20000) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, 1.0f, 30000) == FLIP_ACTION_START_RECORDING);
    flip_recorder_start_failed(&r);
    assert(r.state == FLIP_STATE_IDLE);
}

static void test_millis_wraparound(void) {
    FlipRecorder r;
    flip_recorder_init(&r);

    uint32_t t0 = 0xFFFFF000u;
    assert(flip_recorder_tick(&r, -1.0f, t0) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, -1.0f, t0 + 300u) == FLIP_ACTION_NONE);
    assert(flip_recorder_press(&r, t0 + 500u) == FLIP_ACTION_NONE);
    assert(flip_recorder_tick(&r, -1.0f, t0 + 500u + 9999u) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_DELAY);
    assert(flip_recorder_tick(&r, -1.0f, t0 + 500u + 10000u) == FLIP_ACTION_NONE);
    assert(r.state == FLIP_STATE_ARMED);
}

static void test_size_limit_disarms_after_save(void) {
    FlipRecorder r;
    flip_recorder_init(&r);
    r.state = FLIP_STATE_RECORDING;
    flip_recorder_limit_reached(&r);
    assert(r.state == FLIP_STATE_SAVING);
    flip_recorder_save_done(&r);
    assert(r.state == FLIP_STATE_IDLE);

    r.state = FLIP_STATE_SAVING;
    r.disarm_after_save = false;
    flip_recorder_limit_reached(&r);
    flip_recorder_save_done(&r);
    assert(r.state == FLIP_STATE_IDLE);

    r.state = FLIP_STATE_ARMED;
    flip_recorder_limit_reached(&r);
    assert(r.state == FLIP_STATE_IDLE);
}

static void test_wav_header(void) {
    uint8_t hdr[WAV_HEADER_BYTES];
    wav_header_build(hdr, 16000u, 1u, 16u, 320000u);

    assert(memcmp(hdr + 0, "RIFF", 4) == 0);
    assert(read_u32_le(hdr + 4) == 36u + 320000u);
    assert(memcmp(hdr + 8, "WAVE", 4) == 0);
    assert(memcmp(hdr + 12, "fmt ", 4) == 0);
    assert(read_u32_le(hdr + 16) == 16u);
    assert(read_u16_le(hdr + 20) == 1u);       // PCM
    assert(read_u16_le(hdr + 22) == 1u);       // mono
    assert(read_u32_le(hdr + 24) == 16000u);   // sample rate
    assert(read_u32_le(hdr + 28) == 32000u);   // byte rate
    assert(read_u16_le(hdr + 32) == 2u);       // block align
    assert(read_u16_le(hdr + 34) == 16u);      // bits per sample
    assert(memcmp(hdr + 36, "data", 4) == 0);
    assert(read_u32_le(hdr + 40) == 320000u);

    assert(wav_data_write_bytes(0, 4096) == 4096);
    assert(wav_data_write_bytes(WAV_MAX_DATA_BYTES - 36u, 100) == 36);
    assert((WAV_MAX_DATA_BYTES & 1u) == 0);
    assert(wav_data_write_bytes(WAV_MAX_DATA_BYTES, 100) == 0);
    wav_header_build(hdr, 16000u, 1u, 16u, WAV_MAX_DATA_BYTES);
    assert((uint64_t)WAV_MAX_DATA_BYTES + WAV_HEADER_BYTES <= UINT32_MAX);
    assert((uint64_t)WAV_MAX_DATA_BYTES + WAV_HEADER_BYTES + 2u > UINT32_MAX);
    assert(read_u32_le(hdr + 4) == WAV_MAX_DATA_BYTES + 36u);
    assert(read_u32_le(hdr + 40) == WAV_MAX_DATA_BYTES);
}

static void test_audio_limiter(void) {
    AudioLimiter lim;
    audio_limiter_init(&lim, 16000u);

    // Quiet/normal speech below threshold (-6 dBFS = 16384) passes untouched.
    int16_t quiet[4] = {-8000, 0, 5000, 12000};
    int16_t orig[4] = {-8000, 0, 5000, 12000};
    assert(audio_limiter_process(&lim, quiet, 4) == 0);
    for(int i = 0; i < 4; i++) assert(quiet[i] == orig[i]);

    // Full-scale burst is immediately caught and kept at or below ceiling (28000).
    int16_t loud[64];
    for(int i = 0; i < 64; i++) loud[i] = (i % 2 == 0) ? 32767 : -32768;
    uint32_t limited = audio_limiter_process(&lim, loud, 64);
    assert(limited == 64);
    for(int i = 0; i < 64; i++) {
        assert(loud[i] <= 28000 && loud[i] >= -28000);
        // Preserves sign.
        if(i % 2 == 0) assert(loud[i] > 16384);
        else assert(loud[i] < -16384);
    }
}

int main(void) {
    test_delay_and_face_up_down_cycle();
    test_already_face_up_when_delay_ends();
    test_manual_cancel_stop_and_failure();
    test_millis_wraparound();
    test_size_limit_disarms_after_save();
    test_wav_header();
    test_audio_limiter();
    printf("test_audio_recorder: all tests passed\n");
    return 0;
}
