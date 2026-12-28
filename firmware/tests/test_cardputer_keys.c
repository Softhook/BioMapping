// Host tests for the Cardputer's keys and what a press does:
//   cardputer/src/key_map.h           which character is which button
//   cardputer/src/tca8418_keys.c      the keyboard chip's events, and lost ones
//   cardputer/src/button_debounce.c   the G0 button
//   cardputer/src/hold_to_stop.c      the long press that stops a recording
//   cardputer/src/armed_start.c       Enter arms a recording, the GPS being ready starts it

#include <assert.h>
#include <stdint.h>
#include <stdio.h>

#include "cardputer/src/button_debounce.h"
#include "cardputer/src/key_map.h"
#include "cardputer/src/tca8418_keys.h"
#include "cardputer/src/hold_to_stop.h"
#include "cardputer/src/armed_start.h"

// ── Keys ────────────────────────────────────────────────────────────────

// Every character that is a button, from the keyboard (with or without Fn)
// or a serial monitor, and that nothing else is.
static void test_key_map(void) {
    static const struct {
        int        ch;
        SessionKey key;
    } MAP[] = {
        {';', SessionKeyUp},    {':', SessionKeyUp},
        {'.', SessionKeyDown},  {'>', SessionKeyDown},
        {',', SessionKeyLeft},  {'<', SessionKeyLeft},
        {'/', SessionKeyRight}, {'?', SessionKeyRight},
        {'`', SessionKeyBack},  {'~', SessionKeyBack},
        {0x1B, SessionKeyBack}, {0x7F, SessionKeyBack},
        {'\r', SessionKeyOk},   {'\n', SessionKeyOk},
    };
    size_t buttons = 0;
    for(int ch = -1; ch < 256; ch++) {
        SessionKey key = SessionKeyOk;
        bool is_button = key_map_char(ch, &key);
        bool listed = false;
        for(size_t i = 0; i < sizeof(MAP) / sizeof(MAP[0]); i++) {
            if(MAP[i].ch != ch) continue;
            listed = true;
            assert(is_button && key == MAP[i].key);
        }
        assert(is_button == listed);
        if(is_button) buttons++;
    }
    assert(buttons == sizeof(MAP) / sizeof(MAP[0]));
    printf("  character to button: ok\n");
}

static uint8_t tca_raw(uint8_t row, uint8_t col, bool press) {
    uint8_t raw_row = (uint8_t)(col / 2u);
    uint8_t raw_col = (uint8_t)(row + ((col & 1u) ? 4u : 0u));
    uint8_t code = (uint8_t)(raw_row * 10u + raw_col + 1u);
    return (uint8_t)(press ? (0x80u | code) : code);
}

static void test_tca8418_keys(void) {
    Tca8418Keys st;
    tca8418_keys_init(&st);

    // Invalid / empty / GPIO / out-of-matrix codes are ignored cleanly.
    assert(!tca8418_keys_apply_event(&st, 0x00));
    assert(!tca8418_keys_apply_event(&st, 0x80));  // code 0 with press bit
    assert(!tca8418_keys_apply_event(&st, 0xE1));  // GPIO press (code 97)
    assert(!tca8418_keys_apply_event(&st, 0x61));  // GPIO release (code 97)
    assert(!tca8418_keys_apply_event(&st, 0x89));  // raw_col == 8 (out of 7x8)
    assert(!tca8418_keys_apply_event(&st, 0xC7));  // raw_row == 7 (code 71)
    assert(st.held_count == 0 && !st.just_pressed);

    // Enter (row 2, col 13), Del (row 0, col 13), Tab (row 1, col 0), Esc '`' (row 0, col 0).
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    assert(st.just_pressed && st.pressed_enter && st.enter && st.held_count == 1);
    // The chip never repeats a held key: a second press means the release in
    // between was lost, so it counts as a press, and the key is held once.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    assert(st.just_pressed && st.pressed_enter && st.enter && st.held_count == 1);
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, false)));
    assert(!st.just_pressed && !st.enter && st.held_count == 0);

    assert(tca8418_keys_apply_event(&st, tca_raw(0, 13, true)));
    assert(st.just_pressed && st.pressed_del && st.del);
    assert(tca8418_keys_apply_event(&st, tca_raw(0, 13, false)));
    assert(!st.del && st.held_count == 0);

    assert(tca8418_keys_apply_event(&st, tca_raw(1, 0, true)));
    assert(st.just_pressed && st.pressed_tab && st.tab);
    assert(tca8418_keys_apply_event(&st, tca_raw(1, 0, false)));
    assert(!st.tab && st.held_count == 0);

    // Shift (row 2, col 1) + 'a' (row 2, col 2) -> 'A'; releasing 'a' does not re-trigger.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 1, true)));
    assert(st.just_pressed && st.shift && st.pressed_char == '\0');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, true)));
    assert(st.just_pressed && st.pressed_char == 'A' && st.word_len == 1 && st.word[0] == 'A');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, false)));
    assert(!st.just_pressed && st.shift && st.word_len == 0 && st.held_count == 1);
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 1, false)));
    assert(!st.shift && st.held_count == 0);

    // Holding 'a' while pressing Enter reports Enter as the edge, not 'a'.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, true)));
    assert(st.pressed_char == 'a');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    assert(st.just_pressed && st.pressed_enter && st.pressed_char == '\0');
    assert(st.enter && st.word_len == 1 && st.word[0] == 'a');
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 2, false)));
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, false)));
    assert(st.held_count == 0);

    // Arrow keys ';' (2,11), '.' (3,11), ',' (3,10), '/' (3,12) and Space (3,13).
    const struct { uint8_t r, c; char ch; } checks[] = {
        {2, 11, ';'}, {3, 11, '.'}, {3, 10, ','}, {3, 12, '/'}, {0, 0, '`'}, {3, 13, ' '},
    };
    for(size_t i = 0; i < sizeof(checks) / sizeof(checks[0]); i++) {
        assert(tca8418_keys_apply_event(&st, tca_raw(checks[i].r, checks[i].c, true)));
        assert(st.just_pressed && st.pressed_char == checks[i].ch);
        assert(tca8418_keys_apply_event(&st, tca_raw(checks[i].r, checks[i].c, false)));
    }
    printf("  TCA8418 matrix remap, modifiers & edge state: ok\n");
}

// The chip's queue of waiting events: holds TCA8418_FIFO_EVENTS, and loses
// any that come after that.
typedef struct {
    uint8_t ev[TCA8418_FIFO_EVENTS];
    uint8_t n;
    int     lost;
} TcaQueue;

static void tca_push(TcaQueue* q, uint8_t row, uint8_t col, bool press) {
    if(q->n < TCA8418_FIFO_EVENTS) q->ev[q->n++] = tca_raw(row, col, press);
    else q->lost++;
}

// Reads the whole queue as keys_update() does, one event a pass. Returns how
// many presses were seen.
static int tca_drain(Tca8418Keys* st, TcaQueue* q) {
    int presses = 0;
    for(uint8_t i = 0; i < q->n; i++) {
        tca8418_keys_clear_edge(st);
        tca8418_keys_apply_event(st, q->ev[i]);
        tca8418_keys_events_left(st, (uint8_t)(q->n - 1u - i));
        if(st->just_pressed) presses++;
    }
    q->n = 0;
    return presses;
}

static void test_tca8418_lost_events(void) {
    Tca8418Keys st;
    tca8418_keys_init(&st);
    TcaQueue q = {0};

    // Enter starts something slow, and Down is tapped five times meanwhile:
    // eleven events, so the last release is lost. No key may stay held.
    assert(tca8418_keys_apply_event(&st, tca_raw(2, 13, true)));
    tca_push(&q, 2, 13, false);
    for(int i = 0; i < 5; i++) {
        tca_push(&q, 3, 11, true);
        tca_push(&q, 3, 11, false);
    }
    assert(q.lost == 1);
    assert(tca_drain(&st, &q) == 5);  // every press still counts, the last too
    assert(st.held_count == 0 && st.word_len == 0);

    // So turning face down and back up doesn't leave the keyboard ignored.
    HoldToStop h = {0};
    hold_to_stop_keys(&h, st.held_count > 0, true);
    hold_to_stop_keys(&h, st.held_count > 0, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // The next tap works as usual.
    tca_push(&q, 3, 11, true);
    assert(tca_drain(&st, &q) == 1 && st.held_count == 1);
    tca_push(&q, 3, 11, false);
    assert(tca_drain(&st, &q) == 0 && st.held_count == 0);

    // A queue that never filled up loses nothing: a key still down stays down.
    for(int i = 0; i < 4; i++) {
        tca_push(&q, 3, 11, true);
        tca_push(&q, 3, 11, false);
    }
    tca_push(&q, 2, 13, true);
    assert(q.n == TCA8418_FIFO_EVENTS - 1 && tca_drain(&st, &q) == 5);
    assert(st.enter && st.held_count == 1);
    printf("  TCA8418 full queue: a lost release leaves no key stuck down: ok\n");
}

// Polls a tap of `tap_ms` starting at `start_ms` every `pass_ms`. Returns how
// many presses were seen, and whether it ended let go.
static int tap_g0(uint32_t start_ms, uint32_t tap_ms, uint32_t pass_ms, bool* let_go) {
    ButtonDebounce b;
    button_debounce_init(&b, false, 1000);
    int presses = 0;
    for(uint32_t t = 1000 + pass_ms; t < 2000; t += pass_ms) {
        button_debounce_poll(&b, t >= start_ms && t < start_ms + tap_ms, t);
        if(b.just_pressed) presses++;
    }
    *let_go = !b.pressed;
    return presses;
}

static void test_button_debounce(void) {
    // A tap is seen once, however slow the main loop's passes are, as long as
    // one pass falls inside it.
    static const uint32_t PASS_MS[] = {1, 5, 11, 25, 45, 70};
    for(size_t p = 0; p < sizeof(PASS_MS) / sizeof(PASS_MS[0]); p++) {
        for(uint32_t start = 1300; start < 1300 + PASS_MS[p]; start++) {
            bool let_go = false;
            assert(tap_g0(start, 80, PASS_MS[p], &let_go) == 1 && let_go);
        }
    }

    // Contact bounce at 1 ms passes: one press and one release.
    ButtonDebounce b;
    button_debounce_init(&b, false, 1000);
    int presses = 0;
    for(uint32_t t = 1001; t < 1200; t++) {
        bool down = t >= 1050 && t < 1150;
        if((t >= 1050 && t < 1058) || (t >= 1150 && t < 1158)) down = (t & 1u) != 0;
        button_debounce_poll(&b, down, t);
        if(b.just_pressed) presses++;
        if(t < 1058) assert(!b.pressed);
        if(t > 1080 && t < 1150) assert(b.pressed);
    }
    assert(presses == 1 && !b.pressed);

    // Held down at start-up isn't a press.
    button_debounce_init(&b, true, 1000);
    for(uint32_t t = 1001; t < 1100; t++) {
        button_debounce_poll(&b, true, t);
        assert(b.pressed && !b.just_pressed);
    }

    // A tap let go during a long pause in the main loop never counts as a
    // 2 s hold (hold_to_stop.h).
    HoldToStop h = {0};
    button_debounce_init(&b, false, 1000);
    for(uint32_t t = 1001; t < 1040; t++) {
        button_debounce_poll(&b, t >= 1010, t);
        if(b.just_pressed) hold_to_stop_press(&h, SessionKeyOk, t);
    }
    assert(h.holding);
    button_debounce_poll(&b, false, 1040 + HOLD_TO_STOP_MS + 100);
    assert(hold_to_stop_poll(&h, b.pressed, 1040 + HOLD_TO_STOP_MS + 100) == HoldLetGo);
    printf("  G0 button: quick taps, slow passes, bounce and long pauses: ok\n");
}

// ── Armed start ─────────────────────────────────────────────────────────

// A lock with a good accuracy figure is ready at once; a poor or unknown one
// is ready when the figure comes down to the limit.
static void test_armed_start_ready_when_accurate(void) {
    ArmedStart a = {0};
    assert(!armed_start_gps_ready(&a, false, 2.0f, 1000));   // no lock
    assert(armed_start_gps_ready(&a, true, 2.0f, 1100));
    // biomap_0005_2026-12-14: 26 m at the lock, under 10 m 2.2 s later.
    a = (ArmedStart){0};
    assert(!armed_start_gps_ready(&a, true, GPS_UNKNOWN_DOP, 5000));
    assert(!armed_start_gps_ready(&a, true, 26.0f, 5250));
    assert(!armed_start_gps_ready(&a, true, 10.1f, 7000));
    assert(armed_start_gps_ready(&a, true, ARMED_START_HACC_M, 7200));
    printf("  GPS ready once its accuracy is good enough: ok\n");
}

// A position that never gets accurate is taken after the settling time,
// counted from the start of the lock it has now.
static void test_armed_start_ready_after_settling(void) {
    ArmedStart a = {0};
    const uint32_t t0 = UINT32_MAX - 4000;  // the clock wraps round meanwhile
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0));
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0 + ARMED_START_SETTLE_MS - 1));
    assert(armed_start_gps_ready(&a, true, 60.0f, t0 + ARMED_START_SETTLE_MS));
    // Lost and found again: the count starts over.
    assert(!armed_start_gps_ready(&a, false, 60.0f, t0 + 20000));
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0 + 21000));
    assert(!armed_start_gps_ready(&a, true, 60.0f, t0 + 21000 + ARMED_START_SETTLE_MS - 1));
    assert(armed_start_gps_ready(&a, true, 60.0f, t0 + 21000 + ARMED_START_SETTLE_MS));
    printf("  GPS ready after settling, however poor: ok\n");
}

// Enter before the GPS is ready: nothing starts until it is, then the
// fanfare and the recording come together, once.
static void test_armed_start_records_at_lock(void) {
    ArmedStart a = {0};
    assert(armed_start_poll(&a, false, false) == ArmedStartNothing);
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(a.armed);
    for(int i = 0; i < 1000; i++) assert(armed_start_poll(&a, false, false) == ArmedStartNothing);
    assert(a.armed);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfareAndRecord);
    assert(!a.armed);
    // Also when the file couldn't be started: not tried again by itself.
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);
    printf("  armed, then fanfare and recording at the lock, once: ok\n");
}

// Enter again cancels: the lock then only plays the fanfare.
static void test_armed_start_enter_again_cancels(void) {
    ArmedStart a = {0};
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_enter(&a, false) == ArmedStartCancelled);
    assert(!a.armed);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfare);
    // And a third press arms again.
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    printf("  Enter again cancels: ok\n");
}

static void test_armed_start_gps_already_ready(void) {
    ArmedStart a = {0};
    assert(armed_start_enter(&a, true) == ArmedStartNow);
    assert(!a.armed);
    // Armed, and the GPS ready just as Enter is pressed again: starts.
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_enter(&a, true) == ArmedStartNow);
    assert(!a.armed);
    printf("  GPS already ready, Enter starts at once: ok\n");
}

// Nothing armed: the fanfare plays once per visit and starts nothing.
static void test_armed_start_fanfare_alone(void) {
    ArmedStart a = {0};
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfare);
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);
    assert(armed_start_poll(&a, false, false) == ArmedStartNothing);  // fix lost
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);   // and back
    printf("  nothing armed, one fanfare: ok\n");
}

// The fanfare was heard earlier, then the fix was lost: an armed recording
// still gets its own.
static void test_armed_start_after_earlier_fanfare(void) {
    ArmedStart a = {0};
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfare);
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_poll(&a, false, false) == ArmedStartNothing);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfareAndRecord);
    printf("  armed after an earlier fanfare, it plays again: ok\n");
}

// No sound during a recording, nor on its own after one.
static void test_armed_start_quiet_while_recording(void) {
    ArmedStart a = {0};
    assert(armed_start_enter(&a, true) == ArmedStartNow);
    assert(armed_start_poll(&a, true, true) == ArmedStartNothing);
    assert(armed_start_poll(&a, false, true) == ArmedStartNothing);
    assert(armed_start_poll(&a, true, true) == ArmedStartNothing);
    assert(armed_start_poll(&a, true, false) == ArmedStartNothing);  // stopped
    // The next recording can still be armed.
    assert(armed_start_enter(&a, false) == ArmedStartArmed);
    assert(armed_start_poll(&a, true, false) == ArmedStartFanfareAndRecord);
    printf("  no fanfare during or after a recording: ok\n");
}

// ── Hold to stop ────────────────────────────────────────────────────────

// Held for the whole time: stops, once, with the key that was pressed.
static void test_hold_to_stop_full_hold(void) {
    HoldToStop h = {0};
    assert(hold_to_stop_poll(&h, false, 0) == HoldIdle);
    hold_to_stop_press(&h, SessionKeyBack, 1000);
    assert(hold_to_stop_progress(&h, 1000) == 0.0f);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS / 2) == HoldWaiting);
    assert(hold_to_stop_progress(&h, 1000 + HOLD_TO_STOP_MS / 2) == 0.5f);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS - 1) == HoldWaiting);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS) == HoldDone);
    assert(h.key == SessionKeyBack);
    assert(!h.holding && hold_to_stop_progress(&h, 1000 + HOLD_TO_STOP_MS) == 0.0f);
    // Still held afterwards: nothing more happens, and no hint.
    assert(hold_to_stop_poll(&h, true, 1000 + 2 * HOLD_TO_STOP_MS) == HoldIdle);
    assert(!hold_to_stop_hint_shown(&h, 1000 + 2 * HOLD_TO_STOP_MS));
    printf("  hold to stop: full hold stops once: ok\n");
}

// A tap, or letting go just before the end: nothing stops, the hint shows
// for its time and then goes, once.
static void test_hold_to_stop_let_go_early(void) {
    HoldToStop h = {0};
    hold_to_stop_press(&h, SessionKeyOk, 500);
    assert(hold_to_stop_poll(&h, false, 520) == HoldLetGo);
    assert(!h.holding);
    assert(hold_to_stop_hint_shown(&h, 520));
    assert(hold_to_stop_poll(&h, false, 520 + HOLD_TO_STOP_HINT_MS - 1) == HoldIdle);
    assert(hold_to_stop_hint_shown(&h, 520 + HOLD_TO_STOP_HINT_MS - 1));
    assert(hold_to_stop_poll(&h, false, 520 + HOLD_TO_STOP_HINT_MS) == HoldHintEnded);
    assert(!hold_to_stop_hint_shown(&h, 520 + HOLD_TO_STOP_HINT_MS));
    assert(hold_to_stop_poll(&h, false, 520 + HOLD_TO_STOP_HINT_MS + 1) == HoldIdle);

    hold_to_stop_press(&h, SessionKeyOk, 10000);
    assert(hold_to_stop_poll(&h, true, 10000 + HOLD_TO_STOP_MS - 50) == HoldWaiting);
    assert(hold_to_stop_poll(&h, false, 10000 + HOLD_TO_STOP_MS - 40) == HoldLetGo);
    // Pressing again starts the time again and takes the hint away.
    hold_to_stop_press(&h, SessionKeyOk, 10000 + HOLD_TO_STOP_MS);
    assert(!hold_to_stop_hint_shown(&h, 10000 + HOLD_TO_STOP_MS));
    assert(hold_to_stop_poll(&h, true, 10000 + 2 * HOLD_TO_STOP_MS - 1) == HoldWaiting);
    assert(hold_to_stop_poll(&h, true, 10000 + 2 * HOLD_TO_STOP_MS) == HoldDone);
    printf("  hold to stop: early let-go stops nothing, hint comes and goes: ok\n");
}

// Cancelled (the recording stopped some other way): no stop, no hint.
// Times that pass the 49-day millis() wrap still count right.
static void test_hold_to_stop_cancel_and_wrap(void) {
    HoldToStop h = {0};
    hold_to_stop_press(&h, SessionKeyBack, 100);
    hold_to_stop_cancel(&h);
    assert(hold_to_stop_poll(&h, true, 100 + HOLD_TO_STOP_MS) == HoldIdle);
    assert(!hold_to_stop_hint_shown(&h, 100 + HOLD_TO_STOP_MS));

    // Cancelling while a hint is showing clears the hint as well.
    hold_to_stop_press(&h, SessionKeyOk, 200);
    assert(hold_to_stop_poll(&h, false, 250) == HoldLetGo);
    assert(hold_to_stop_hint_shown(&h, 250));
    hold_to_stop_cancel(&h);
    assert(!hold_to_stop_hint_shown(&h, 250));

    uint32_t t0 = 0xFFFFFFFFu - 500u;
    hold_to_stop_press(&h, SessionKeyBack, t0);
    assert(hold_to_stop_poll(&h, true, t0 + 1000u) == HoldWaiting);
    assert(hold_to_stop_poll(&h, true, t0 + HOLD_TO_STOP_MS) == HoldDone);
    printf("  hold to stop: cancel, and across the millis() wrap: ok\n");
}

// A tap, then a main-loop pause longer than the hold: the let-go is read
// after the pause, and it must not count as a hold.
static void test_hold_to_stop_tap_then_pause(void) {
    HoldToStop h = {0};
    hold_to_stop_press(&h, SessionKeyOk, 1000);
    assert(hold_to_stop_poll(&h, false, 1000 + 3 * HOLD_TO_STOP_MS) == HoldLetGo);
    assert(hold_to_stop_hint_shown(&h, 1000 + 3 * HOLD_TO_STOP_MS));
    printf("  hold to stop: a tap then a long pause stops nothing: ok\n");
}

// After a hold has stopped the recording, keys are ignored until every key
// is up; the same after a cancel mid-hold. A let-go or a tap doesn't block.
static void test_hold_to_stop_waits_for_keys_up(void) {
    HoldToStop h = {0};
    assert(!hold_to_stop_blocks_keys(&h));
    hold_to_stop_press(&h, SessionKeyOk, 0);
    assert(hold_to_stop_blocks_keys(&h));
    assert(hold_to_stop_poll(&h, true, HOLD_TO_STOP_MS) == HoldDone);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, true, false);   // Enter still down, another key moves
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);  // every key up
    assert(!hold_to_stop_blocks_keys(&h));

    hold_to_stop_press(&h, SessionKeyBack, 5000);
    hold_to_stop_cancel(&h);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));
    hold_to_stop_cancel(&h);              // not holding: nothing to wait for
    assert(!hold_to_stop_blocks_keys(&h));

    hold_to_stop_press(&h, SessionKeyOk, 9000);
    assert(hold_to_stop_poll(&h, false, 9100) == HoldLetGo);
    assert(!hold_to_stop_blocks_keys(&h));
    printf("  hold to stop: keys ignored until all are up after a stop: ok\n");
}

// Face down: all keys are ignored, an active hold is dropped without a hint,
// and a key held across turning back over stays ignored until every key is up.
static void test_hold_to_stop_face_down(void) {
    HoldToStop h = {0};

    // Turned face down and back up with no keys touched: blocked face down,
    // works straight away once turned back over.
    hold_to_stop_keys(&h, false, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // Pressed and let go while face down: still ready as soon as it turns up.
    hold_to_stop_keys(&h, true, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, true, false);   // fresh press on the turn-up pass
    assert(!hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);

    // Held while face down and still held as it turns face up: stays blocked
    // until all keys are let go.
    hold_to_stop_keys(&h, true, true);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, true, false);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // A hold started face up is dropped if turned face down mid-hold: never
    // stops in the dark, shows no hint, and waits for let-go if still held.
    hold_to_stop_press(&h, SessionKeyOk, 1000);
    assert(hold_to_stop_poll(&h, true, 1500) == HoldWaiting);
    hold_to_stop_keys(&h, true, true);
    assert(!h.holding);
    assert(hold_to_stop_progress(&h, 1500) == 0.0f);
    assert(hold_to_stop_poll(&h, true, 1000 + HOLD_TO_STOP_MS + 500) == HoldIdle);
    assert(!hold_to_stop_hint_shown(&h, 1000 + HOLD_TO_STOP_MS + 500));
    hold_to_stop_keys(&h, true, false);
    assert(hold_to_stop_blocks_keys(&h));
    hold_to_stop_keys(&h, false, false);
    assert(!hold_to_stop_blocks_keys(&h));

    // A hint showing when turned face down is cleared too.
    hold_to_stop_press(&h, SessionKeyBack, 5000);
    assert(hold_to_stop_poll(&h, false, 5050) == HoldLetGo);
    assert(hold_to_stop_hint_shown(&h, 5100));
    hold_to_stop_keys(&h, false, true);
    assert(!hold_to_stop_hint_shown(&h, 5100));
    assert(hold_to_stop_poll(&h, false, 5050 + HOLD_TO_STOP_HINT_MS) == HoldIdle);
    printf("  hold to stop: face down blocks keys and drops any hold: ok\n");
}

// Which keys need the hold: OK and Back only while recording; in Live
// Stream, Back always (connected or not) and OK never.
static void test_hold_to_stop_needed(void) {
    assert(hold_to_stop_needed(SessionKeyOk, false, true));
    assert(hold_to_stop_needed(SessionKeyBack, false, true));
    assert(!hold_to_stop_needed(SessionKeyUp, false, true));
    assert(!hold_to_stop_needed(SessionKeyRight, false, true));
    assert(!hold_to_stop_needed(SessionKeyOk, false, false));
    assert(!hold_to_stop_needed(SessionKeyBack, false, false));
    assert(hold_to_stop_needed(SessionKeyBack, true, false));
    assert(!hold_to_stop_needed(SessionKeyOk, true, false));
    assert(!hold_to_stop_needed(SessionKeyDown, true, false));
    printf("  hold to stop: which keys need it (recording, Live Stream): ok\n");
}

int main(void) {
    printf("Keys:\n");
    test_key_map();
    test_tca8418_keys();
    test_tca8418_lost_events();
    test_button_debounce();
    printf("Hold to stop:\n");
    test_hold_to_stop_needed();
    test_hold_to_stop_full_hold();
    test_hold_to_stop_let_go_early();
    test_hold_to_stop_cancel_and_wrap();
    test_hold_to_stop_tap_then_pause();
    test_hold_to_stop_waits_for_keys_up();
    test_hold_to_stop_face_down();
    printf("Armed start:\n");
    test_armed_start_ready_when_accurate();
    test_armed_start_ready_after_settling();
    test_armed_start_records_at_lock();
    test_armed_start_enter_again_cancels();
    test_armed_start_gps_already_ready();
    test_armed_start_fanfare_alone();
    test_armed_start_after_earlier_fanfare();
    test_armed_start_quiet_while_recording();
    printf("All Cardputer keys tests passed.\n");
    return 0;
}
