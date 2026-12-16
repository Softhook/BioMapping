#include "keys.h"

#include "backlight_cardputer.h"
#include "key_map.h"
#include "motion_cardputer.h"

// ── A keyboard that stops ──────────────────────────────────────────────
// The ADV's keyboard chip (TCA8418) holds G11 low while it has key events
// waiting. M5Cardputer 1.1.1 reads only after G11 changes (an interrupt
// sets a flag), then clears its flag if the chip's status reads "nothing
// waiting". A key event that lands between that status read and the flag
// being cleared, or a failed status read (which reads as 0), leaves the
// flag clear while G11 stays low. G11 then never changes again, so no key
// is ever read until a restart. The window is short, but the GSR thread
// (higher priority) can pause the main loop inside it, and so can a wait
// for the bus if GSR_OWN_BUS is switched off (gsr_cardputer.cpp).
//
// The chip holds at most 10 events and a working reader takes one a loop
// pass, so G11 low for 20 passes and 100 ms means it is stuck. A restart of
// the reader empties the chip and sets the interrupt up again. Its old
// interrupt is taken off first: the library frees the old reader before it
// sets up the new one, and the interrupt would write into freed memory.
static const int KEY_INT_PIN = 11;
static const uint32_t STUCK_PASSES = 20;
static const uint32_t STUCK_MS = 100;

void keys_unstick_poll(void) {
    static uint32_t low_passes = 0;
    static uint32_t low_since_ms = 0;
    if(M5.getBoard() != m5::board_t::board_M5CardputerADV) return;
    if(digitalRead(KEY_INT_PIN) != LOW) {
        low_passes = 0;
        return;
    }
    if(low_passes++ == 0) low_since_ms = millis();
    if(low_passes < STUCK_PASSES || millis() - low_since_ms < STUCK_MS) return;
    low_passes = 0;
    detachInterrupt(digitalPinToInterrupt(KEY_INT_PIN));
    M5Cardputer.Keyboard.begin();
    M5Cardputer.Keyboard.updateKeyList();
    M5Cardputer.Keyboard.updateKeysState();
    Serial.println("[Keys] warning: keyboard had stopped (G11 held low); restarted it");
}

bool keys_waiting(void) {
    if(Serial.available() > 0) return true;
    // G0 pulls its pin low. Only a press the main loop hasn't seen yet: a
    // button held down mustn't stop every battery test.
    if(!M5Cardputer.BtnA.isPressed() && !m5gfx::gpio_in(GPIO_NUM_0)) return true;
    return M5.getBoard() == m5::board_t::board_M5CardputerADV && digitalRead(KEY_INT_PIN) == LOW;
}

bool keys_to_session(const Keyboard_Class::KeysState& st, SessionKey* out) {
    if(st.enter) {
        *out = SessionKeyOk;
        return true;
    }
    if(st.del) {
        *out = SessionKeyBack;
        return true;
    }
    if(st.word.empty()) return false;
    return key_map_char(st.word.back(), out);
}

bool keys_session_key_down(const Keyboard_Class::KeysState& st, SessionKey key) {
    if(key == SessionKeyOk && (st.enter || M5Cardputer.BtnA.isPressed())) return true;
    if(key == SessionKeyBack && st.del) return true;
    for(char c : st.word) {
        SessionKey k;
        if(key_map_char(c, &k) && k == key) return true;
    }
    return false;
}

bool keys_serial_read_char(int* out_ch) {
    static int prev_ch = -1;
    while(Serial.available() > 0) {
        int ch = Serial.read();
        bool crlf_tail = (ch == '\n' && prev_ch == '\r');
        prev_ch = ch;
        if(crlf_tail) continue;
        *out_ch = ch;
        return true;
    }
    return false;
}

bool keys_poll_back_escape(void) {
    static bool wait_release = false;
    M5Cardputer.update();
    keys_unstick_poll();
    motion_cardputer_poll();
    backlight_cardputer_poll();
    bool change = M5Cardputer.Keyboard.isChange();
    bool pressed = M5Cardputer.Keyboard.isPressed() > 0;
    bool face_down = motion_cardputer_side() == OrientationFaceDown;
    if(!pressed) {
        wait_release = false;
    } else if(face_down) {
        wait_release = true;
    }
    if(change && pressed && !face_down && !wait_release) {
        SessionKey key;
        if(keys_to_session(M5Cardputer.Keyboard.keysState(), &key) && key == SessionKeyBack) {
            return true;
        }
    }
    int ch = 0;
    while(keys_serial_read_char(&ch)) {
        SessionKey key;
        if(key_map_char(ch, &key) && key == SessionKeyBack) {
            return true;
        }
    }
    return false;
}

void keys_drain_skip(bool skipped) {
    if(skipped) {
        uint32_t drain_t0 = millis();
        while(millis() - drain_t0 < 120) {
            M5Cardputer.update();
            if(!M5Cardputer.Keyboard.isPressed() && !M5Cardputer.BtnA.isPressed()) break;
            delay(5);
        }
        M5Cardputer.update();
    }
    // Sync Keyboard's internal _last_key_size with whatever is held right now so
    // a still-held skip key does not fire a fresh isChange() in loop().
    (void)M5Cardputer.Keyboard.isChange();
}
