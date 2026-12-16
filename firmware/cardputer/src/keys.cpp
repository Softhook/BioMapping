#include "keys.h"

#include <driver/gpio.h>

#include "backlight_cardputer.h"
#include "key_map.h"
#include "motion_cardputer.h"

// Direct TCA8418 keypad controller driver (Cardputer ADV, I2C 0x34 on
// M5.In_I2C, active-low interrupt output on G11).
//
// Why not M5Cardputer.Keyboard: M5Cardputer 1.1.1 uses an edge-triggered ISR
// on G11 with a race between reading INT_STAT and clearing its software flag,
// which can leave G11 stuck low until a restart. Checking the physical G11
// level directly on the main loop has zero I2C overhead when idle, no ISR,
// and no race: if an event arrives right after INT_STAT is cleared, G11 stays
// (or goes) low and the next loop pass reads it.
//
// Popping at most one FIFO event per keys_update() preserves fast tap
// (press + release) pairs queued during a brief stall (e.g. screen draw):
// pass N sees the press, pass N+1 sees the release.
enum : uint8_t {
    REG_CFG             = 0x01,
    REG_INT_STAT        = 0x02,
    REG_KEY_LCK_EC      = 0x03,
    REG_KEY_EVENT_A     = 0x04,
    REG_GPIO_INT_STAT_1 = 0x11,
    REG_GPIO_INT_STAT_2 = 0x12,
    REG_GPIO_INT_STAT_3 = 0x13,
    REG_GPIO_INT_EN_1   = 0x1A,
    REG_GPIO_INT_EN_2   = 0x1B,
    REG_GPIO_INT_EN_3   = 0x1C,
    REG_KP_GPIO_1       = 0x1D,
    REG_KP_GPIO_2       = 0x1E,
    REG_KP_GPIO_3       = 0x1F,
    REG_GPI_EM_1        = 0x20,
    REG_GPI_EM_2        = 0x21,
    REG_GPI_EM_3        = 0x22,
    REG_GPIO_DIR_1      = 0x23,
    REG_GPIO_DIR_2      = 0x24,
    REG_GPIO_DIR_3      = 0x25,
    REG_DEBOUNCE_DIS_1  = 0x29,
    REG_DEBOUNCE_DIS_2  = 0x2A,
    REG_DEBOUNCE_DIS_3  = 0x2B,
};

static const uint8_t    TCA8418_ADDR     = 0x34;
static const uint32_t   TCA8418_I2C_HZ   = 400000;
static const gpio_num_t KEY_INT_PIN      = GPIO_NUM_11;
static const gpio_num_t G0_PIN           = GPIO_NUM_0;
static const uint32_t   G0_DEBOUNCE_MS   = 10;
static const uint8_t    CFG_KE_IEN       = 0x01;  // key-event interrupt only
static const uint8_t    INT_STAT_ALL     = 0x1F;  // clear all 5 interrupt flags
static const uint8_t    MATRIX_ROWS_MASK = 0x7F;  // 7 rows (ROW0..ROW6)
static const uint8_t    MATRIX_COLS_MASK = 0xFF;  // 8 cols (COL0..COL7)

static Tca8418Keys g_kb = {};
static bool        g_kb_ok = false;

static struct {
    bool     raw;          // last raw pin level (true = pressed / low)
    bool     pressed;      // debounced state
    bool     just_pressed; // rising edge of debounced state on this poll
    uint32_t changed_ms;   // millis() when raw last changed
} g_g0 = {};

static bool reg_write(uint8_t reg, uint8_t val) {
    return M5.In_I2C.writeRegister8(TCA8418_ADDR, reg, val, TCA8418_I2C_HZ);
}

static bool reg_read(uint8_t reg, uint8_t* out) {
    return M5.In_I2C.readRegister(TCA8418_ADDR, reg, out, 1, TCA8418_I2C_HZ);
}

bool keys_begin(void) {
    tca8418_keys_init(&g_kb);
    g_kb_ok = false;

    gpio_set_direction(KEY_INT_PIN, GPIO_MODE_INPUT);
    gpio_set_direction(G0_PIN, GPIO_MODE_INPUT);
    gpio_pullup_en(G0_PIN);
    bool g0_raw = gpio_get_level(G0_PIN) == 0;
    g_g0.raw = g0_raw;
    g_g0.pressed = g0_raw;
    g_g0.just_pressed = false;
    g_g0.changed_ms = millis();

    // Configure all non-matrix pins as plain inputs with no GPIO events or
    // GPIO interrupts, enable the 7x8 keypad matrix and hardware debounce.
    const uint8_t setup[][2] = {
        {REG_CFG,            0x00},
        {REG_GPIO_DIR_1,     0x00},
        {REG_GPIO_DIR_2,     0x00},
        {REG_GPIO_DIR_3,     0x00},
        {REG_GPI_EM_1,       0x00},
        {REG_GPI_EM_2,       0x00},
        {REG_GPI_EM_3,       0x00},
        {REG_GPIO_INT_EN_1,  0x00},
        {REG_GPIO_INT_EN_2,  0x00},
        {REG_GPIO_INT_EN_3,  0x00},
        {REG_KP_GPIO_1,      MATRIX_ROWS_MASK},
        {REG_KP_GPIO_2,      MATRIX_COLS_MASK},
        {REG_KP_GPIO_3,      0x00},
        {REG_DEBOUNCE_DIS_1, 0x00},
        {REG_DEBOUNCE_DIS_2, 0x00},
        {REG_DEBOUNCE_DIS_3, 0x00},
    };
    for(const auto& s : setup) {
        if(!reg_write(s[0], s[1])) {
            Serial.println("[Keys] warning: TCA8418 not found at 0x34");
            return false;
        }
    }

    // Drain any stale boot-time key or GPIO events and clear INT_STAT.
    for(int i = 0; i < 16; i++) {
        uint8_t ev = 0;
        if(!reg_read(REG_KEY_EVENT_A, &ev) || ev == 0) break;
    }
    uint8_t dummy = 0;
    (void)reg_read(REG_GPIO_INT_STAT_1, &dummy);
    (void)reg_read(REG_GPIO_INT_STAT_2, &dummy);
    (void)reg_read(REG_GPIO_INT_STAT_3, &dummy);
    (void)reg_write(REG_INT_STAT, INT_STAT_ALL);

    if(!reg_write(REG_CFG, CFG_KE_IEN)) {
        Serial.println("[Keys] warning: TCA8418 failed to enable key interrupt");
        return false;
    }
    g_kb_ok = true;
    Serial.println("[Keys] TCA8418 ready (direct I2C, level-polled G11)");
    return true;
}

void keys_update(void) {
    // Poll the top-edge G0 button directly (active low) with 10 ms debounce.
    g_g0.just_pressed = false;
    bool g0_raw = gpio_get_level(G0_PIN) == 0;
    uint32_t now = millis();
    if(g0_raw != g_g0.raw) {
        g_g0.raw = g0_raw;
        g_g0.changed_ms = now;
    } else if(g0_raw != g_g0.pressed && now - g_g0.changed_ms >= G0_DEBOUNCE_MS) {
        g_g0.pressed = g0_raw;
        if(g_g0.pressed) g_g0.just_pressed = true;
    }

    tca8418_keys_clear_edge(&g_kb);
    if(!g_kb_ok) return;
    if(gpio_get_level(KEY_INT_PIN) != 0) return;

    uint8_t raw = 0;
    if(!reg_read(REG_KEY_EVENT_A, &raw)) return;  // bus busy/failed; retry next pass
    if(raw != 0) {
        tca8418_keys_apply_event(&g_kb, raw);
    }

    uint8_t ec = 0;
    if(!reg_read(REG_KEY_LCK_EC, &ec)) return;
    if((ec & 0x0Fu) == 0 || raw == 0) {
        (void)reg_write(REG_INT_STAT, INT_STAT_ALL);
    }
}

const Tca8418Keys* keys_state(void) {
    return &g_kb;
}

bool keys_is_pressed(void) {
    return g_kb.held_count > 0;
}

bool keys_just_pressed(void) {
    return g_kb.just_pressed;
}

bool keys_g0_pressed(void) {
    return g_g0.pressed;
}

bool keys_g0_just_pressed(void) {
    return g_g0.just_pressed;
}

bool keys_waiting(void) {
    if(Serial.available() > 0) return true;
    // G0 pulls its pin low. Only a press the main loop hasn't seen yet: a
    // button held down mustn't stop every battery test.
    if(!g_g0.pressed && gpio_get_level(G0_PIN) == 0) return true;
    return g_kb_ok && gpio_get_level(KEY_INT_PIN) == 0;
}

bool keys_to_session(const Tca8418Keys* st, SessionKey* out) {
    if(!st || !out) return false;
    if(st->pressed_enter) {
        *out = SessionKeyOk;
        return true;
    }
    if(st->pressed_del) {
        *out = SessionKeyBack;
        return true;
    }
    if(st->pressed_char == '\0') return false;
    return key_map_char((unsigned char)st->pressed_char, out);
}

bool keys_session_key_down(SessionKey key) {
    if(key == SessionKeyOk && (g_kb.enter || g_g0.pressed)) return true;
    if(key == SessionKeyBack && g_kb.del) return true;
    for(uint8_t i = 0; i < g_kb.word_len; i++) {
        SessionKey k;
        if(key_map_char((unsigned char)g_kb.word[i], &k) && k == key) return true;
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
    keys_update();
    motion_cardputer_poll();
    backlight_cardputer_poll();
    bool just_pressed = keys_just_pressed();
    bool pressed = keys_is_pressed();
    bool face_down = motion_cardputer_side() == OrientationFaceDown;
    if(!pressed) {
        wait_release = false;
    } else if(face_down) {
        wait_release = true;
    }
    if(just_pressed && !face_down && !wait_release) {
        SessionKey key;
        if(keys_to_session(keys_state(), &key) && key == SessionKeyBack) {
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
            keys_update();
            if(!keys_is_pressed() && !keys_g0_pressed()) break;
            delay(5);
        }
        keys_update();
    }
    // Clear any edge flag so a still-held skip key does not fire in loop().
    tca8418_keys_clear_edge(&g_kb);
    g_g0.just_pressed = false;
}
