#include "button_debounce.h"

void button_debounce_init(ButtonDebounce* b, bool down, uint32_t now_ms) {
    b->raw = down;
    b->pressed = down;
    b->just_pressed = false;
    b->changed_ms = now_ms;
    b->polled_ms = now_ms;
}

void button_debounce_poll(ButtonDebounce* b, bool down, uint32_t now_ms) {
    bool long_gap = now_ms - b->polled_ms > BUTTON_DEBOUNCE_MS;
    b->polled_ms = now_ms;
    b->just_pressed = false;
    if(down != b->raw) {
        b->raw = down;
        b->changed_ms = now_ms;
    }
    if(down == b->pressed) return;
    if(long_gap || now_ms - b->changed_ms >= BUTTON_DEBOUNCE_MS) {
        b->pressed = down;
        b->just_pressed = down;
    }
}
