#include "hold_to_stop.h"

bool hold_to_stop_needed(SessionKey key, bool live_stream, bool recording) {
    if(live_stream) return key == SessionKeyBack;
    return recording && (key == SessionKeyOk || key == SessionKeyBack);
}

void hold_to_stop_press(HoldToStop* h, SessionKey key, uint32_t now_ms) {
    h->holding = true;
    h->key = key;
    h->since_ms = now_ms;
    h->hint = false;
}

HoldEvent hold_to_stop_poll(HoldToStop* h, bool still_down, uint32_t now_ms) {
    if(h->holding) {
        if(still_down) {
            if(now_ms - h->since_ms < HOLD_TO_STOP_MS) return HoldWaiting;
            h->holding = false;
            h->wait_release = true;
            return HoldDone;
        }
        h->holding = false;
        h->hint = true;
        h->hint_since_ms = now_ms;
        return HoldLetGo;
    }
    if(h->hint && now_ms - h->hint_since_ms >= HOLD_TO_STOP_HINT_MS) {
        h->hint = false;
        return HoldHintEnded;
    }
    return HoldIdle;
}

void hold_to_stop_cancel(HoldToStop* h) {
    if(h->holding) h->wait_release = true;
    h->holding = false;
    h->hint = false;
}

void hold_to_stop_keys(HoldToStop* h, bool any_down, bool face_down) {
    h->face_down = face_down;
    if(!any_down) {
        h->wait_release = false;
    } else if(face_down) {
        h->wait_release = true;
    }
    if(face_down) {
        h->holding = false;
        h->hint = false;
    }
}

bool hold_to_stop_blocks_keys(const HoldToStop* h) {
    return h->face_down || h->holding || h->wait_release;
}

float hold_to_stop_progress(const HoldToStop* h, uint32_t now_ms) {
    if(!h->holding) return 0.0f;
    uint32_t held = now_ms - h->since_ms;
    if(held >= HOLD_TO_STOP_MS) return 1.0f;
    return (float)held / (float)HOLD_TO_STOP_MS;
}

bool hold_to_stop_hint_shown(const HoldToStop* h, uint32_t now_ms) {
    return h->hint && now_ms - h->hint_since_ms < HOLD_TO_STOP_HINT_MS;
}
