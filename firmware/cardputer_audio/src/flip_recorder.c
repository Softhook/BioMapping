#include "flip_recorder.h"

#include <string.h>

static FlipOrientation classify_z(float az_g) {
    if(az_g >= FLIP_FACE_UP_G) return FLIP_ORIENT_FACE_UP;
    if(az_g <= FLIP_FACE_DOWN_G) return FLIP_ORIENT_FACE_DOWN;
    return FLIP_ORIENT_TILTED;
}

void flip_recorder_init(FlipRecorder* r) {
    memset(r, 0, sizeof(*r));
    r->state = FLIP_STATE_IDLE;
    r->raw_orient = FLIP_ORIENT_TILTED;
    r->confirmed_orient = FLIP_ORIENT_TILTED;
    r->pending_orient = FLIP_ORIENT_TILTED;
    r->delay_ms = FLIP_DELAY_MS;
    r->hold_ms = FLIP_HOLD_MS;
}

static void update_orientation(FlipRecorder* r, float az_g, uint32_t now_ms) {
    FlipOrientation raw = classify_z(az_g);
    r->raw_orient = raw;

    // Tilted sits in the dead band between face up and face down: keep the
    // last confirmed orientation so tilting toward your mouth doesn't cut off
    // a recording, and clear any pending flip.
    if(raw == FLIP_ORIENT_TILTED) {
        r->pending_active = false;
        return;
    }

    if(raw == r->confirmed_orient) {
        r->pending_active = false;
        return;
    }

    if(!r->pending_active || r->pending_orient != raw) {
        r->pending_orient = raw;
        r->pending_since_ms = now_ms;
        r->pending_active = true;
        if(r->hold_ms == 0) {
            r->confirmed_orient = raw;
            r->pending_active = false;
        }
        return;
    }

    if((uint32_t)(now_ms - r->pending_since_ms) >= r->hold_ms) {
        r->confirmed_orient = raw;
        r->pending_active = false;
    }
}

FlipAction flip_recorder_tick(FlipRecorder* r, float az_g, uint32_t now_ms) {
    update_orientation(r, az_g, now_ms);

    if(r->state == FLIP_STATE_DELAY) {
        if((uint32_t)(now_ms - r->delay_start_ms) < r->delay_ms) {
            return FLIP_ACTION_NONE;
        }
        r->state = FLIP_STATE_ARMED;
    }

    if(r->state == FLIP_STATE_ARMED) {
        if(r->confirmed_orient == FLIP_ORIENT_FACE_UP) {
            r->state = FLIP_STATE_RECORDING;
            r->disarm_after_save = false;
            return FLIP_ACTION_START_RECORDING;
        }
        return FLIP_ACTION_NONE;
    }

    if(r->state == FLIP_STATE_RECORDING) {
        if(r->confirmed_orient == FLIP_ORIENT_FACE_DOWN) {
            r->state = FLIP_STATE_SAVING;
            r->disarm_after_save = false;
            return FLIP_ACTION_STOP_RECORDING;
        }
        return FLIP_ACTION_NONE;
    }

    return FLIP_ACTION_NONE;
}

FlipAction flip_recorder_press(FlipRecorder* r, uint32_t now_ms) {
    switch(r->state) {
    case FLIP_STATE_IDLE:
        r->state = FLIP_STATE_DELAY;
        r->delay_start_ms = now_ms;
        r->disarm_after_save = false;
        return FLIP_ACTION_NONE;
    case FLIP_STATE_DELAY:
    case FLIP_STATE_ARMED:
        r->state = FLIP_STATE_IDLE;
        return FLIP_ACTION_NONE;
    case FLIP_STATE_RECORDING:
        r->state = FLIP_STATE_SAVING;
        r->disarm_after_save = true;
        return FLIP_ACTION_STOP_RECORDING;
    case FLIP_STATE_SAVING:
        return FLIP_ACTION_NONE;
    }
    return FLIP_ACTION_NONE;
}

void flip_recorder_save_done(FlipRecorder* r) {
    if(r->state != FLIP_STATE_SAVING) return;
    r->state = r->disarm_after_save ? FLIP_STATE_IDLE : FLIP_STATE_ARMED;
    r->disarm_after_save = false;
}

void flip_recorder_start_failed(FlipRecorder* r) {
    if(r->state == FLIP_STATE_RECORDING) {
        r->state = FLIP_STATE_IDLE;
        r->disarm_after_save = false;
    }
}

void flip_recorder_limit_reached(FlipRecorder* r) {
    if(r->state == FLIP_STATE_RECORDING) r->state = FLIP_STATE_SAVING;
    if(r->state == FLIP_STATE_SAVING) r->disarm_after_save = true;
    if(r->state == FLIP_STATE_ARMED) r->state = FLIP_STATE_IDLE;
}

uint32_t flip_recorder_delay_remaining_ms(const FlipRecorder* r, uint32_t now_ms) {
    if(r->state != FLIP_STATE_DELAY) return 0;
    uint32_t elapsed = (uint32_t)(now_ms - r->delay_start_ms);
    return elapsed >= r->delay_ms ? 0 : (r->delay_ms - elapsed);
}
