#include "tca8418_keys.h"

#include <string.h>

// Internal sentinel codes for non-printable keys in the 4x14 layout table.
// Matches M5Cardputer's Keyboard_def.h.
#define KB_KEY_OPT        0x00u
#define KB_KEY_ENTER      0x28u
#define KB_KEY_BACKSPACE  0x2Au
#define KB_KEY_TAB        0x2Bu
#define KB_KEY_LEFT_CTRL  0x80u
#define KB_KEY_LEFT_SHIFT 0x81u
#define KB_KEY_LEFT_ALT   0x82u
#define KB_KEY_FN         0xFFu

typedef struct {
    uint8_t first;
    uint8_t second;
} KeyPair;

// Cardputer ADV 4x14 physical layout (same table as M5Cardputer Keyboard.h).
static const KeyPair KEY_MAP[4][14] = {
    {
        {'`', '~'}, {'1', '!'}, {'2', '@'}, {'3', '#'}, {'4', '$'}, {'5', '%'}, {'6', '^'},
        {'7', '&'}, {'8', '*'}, {'9', '('}, {'0', ')'}, {'-', '_'}, {'=', '+'},
        {KB_KEY_BACKSPACE, KB_KEY_BACKSPACE},
    },
    {
        {KB_KEY_TAB, KB_KEY_TAB}, {'q', 'Q'}, {'w', 'W'}, {'e', 'E'}, {'r', 'R'}, {'t', 'T'},
        {'y', 'Y'}, {'u', 'U'}, {'i', 'I'}, {'o', 'O'}, {'p', 'P'}, {'[', '{'}, {']', '}'},
        {'\\', '|'},
    },
    {
        {KB_KEY_FN, KB_KEY_FN}, {KB_KEY_LEFT_SHIFT, KB_KEY_LEFT_SHIFT}, {'a', 'A'}, {'s', 'S'},
        {'d', 'D'}, {'f', 'F'}, {'g', 'G'}, {'h', 'H'}, {'j', 'J'}, {'k', 'K'}, {'l', 'L'},
        {';', ':'}, {'\'', '"'}, {KB_KEY_ENTER, KB_KEY_ENTER},
    },
    {
        {KB_KEY_LEFT_CTRL, KB_KEY_LEFT_CTRL}, {KB_KEY_OPT, KB_KEY_OPT},
        {KB_KEY_LEFT_ALT, KB_KEY_LEFT_ALT}, {'z', 'Z'}, {'x', 'X'}, {'c', 'C'}, {'v', 'V'},
        {'b', 'B'}, {'n', 'N'}, {'m', 'M'}, {',', '<'}, {'.', '>'}, {'/', '?'}, {' ', ' '},
    },
};

static bool is_modifier(uint8_t code) {
    return code == KB_KEY_FN || code == KB_KEY_OPT || code == KB_KEY_LEFT_CTRL ||
           code == KB_KEY_LEFT_SHIFT || code == KB_KEY_LEFT_ALT;
}

static void rebuild_state(Tca8418Keys* st) {
    st->tab = false;
    st->fn = false;
    st->shift = false;
    st->ctrl = false;
    st->opt = false;
    st->alt = false;
    st->del = false;
    st->enter = false;
    st->space = false;
    st->word_len = 0;

    // Pass 1: modifiers first so shifted characters resolve regardless of press order.
    for(uint8_t i = 0; i < st->held_count; i++) {
        uint8_t row = (uint8_t)(st->held[i] >> 4);
        uint8_t col = (uint8_t)(st->held[i] & 0x0Fu);
        uint8_t code = KEY_MAP[row][col].first;
        switch(code) {
        case KB_KEY_FN:         st->fn = true;    break;
        case KB_KEY_OPT:        st->opt = true;   break;
        case KB_KEY_LEFT_CTRL:  st->ctrl = true;  break;
        case KB_KEY_LEFT_SHIFT: st->shift = true; break;
        case KB_KEY_LEFT_ALT:   st->alt = true;   break;
        default: break;
        }
    }

    // Pass 2: special keys and printable characters.
    bool shifted = st->shift || st->ctrl;
    for(uint8_t i = 0; i < st->held_count; i++) {
        uint8_t row = (uint8_t)(st->held[i] >> 4);
        uint8_t col = (uint8_t)(st->held[i] & 0x0Fu);
        KeyPair kv = KEY_MAP[row][col];
        if(is_modifier(kv.first)) continue;
        switch(kv.first) {
        case KB_KEY_TAB:       st->tab = true;   continue;
        case KB_KEY_BACKSPACE: st->del = true;   continue;
        case KB_KEY_ENTER:     st->enter = true; continue;
        default: break;
        }
        if(kv.first == ' ') st->space = true;
        if(st->word_len < TCA8418_MAX_HELD) {
            st->word[st->word_len++] = (char)(shifted ? kv.second : kv.first);
        }
    }
}

void tca8418_keys_init(Tca8418Keys* st) {
    if(!st) return;
    memset(st, 0, sizeof(*st));
}

void tca8418_keys_clear_edge(Tca8418Keys* st) {
    if(!st) return;
    st->just_pressed = false;
    st->pressed_enter = false;
    st->pressed_del = false;
    st->pressed_tab = false;
    st->pressed_char = '\0';
}

bool tca8418_keys_apply_event(Tca8418Keys* st, uint8_t raw_event) {
    if(!st) return false;
    tca8418_keys_clear_edge(st);

    if(raw_event == 0u) return false;
    bool is_press = (raw_event & 0x80u) != 0u;
    uint8_t code = (uint8_t)(raw_event & 0x7Fu);
    // Matrix events are 1..80; 0 is empty and 97..114 are GPIO events.
    if(code < 1u || code > 80u) return false;

    uint8_t idx = (uint8_t)(code - 1u);
    uint8_t raw_row = (uint8_t)(idx / 10u);
    uint8_t raw_col = (uint8_t)(idx % 10u);
    // Cardputer ADV wires a 7x8 matrix onto the TCA8418.
    if(raw_row >= 7u || raw_col >= 8u) return false;

    // Remap 7x8 TCA8418 coordinates onto the 4x14 keyboard layout.
    uint8_t col = (uint8_t)(raw_row * 2u + (raw_col > 3u ? 1u : 0u));
    uint8_t row = (uint8_t)(raw_col & 3u);
    uint8_t packed = (uint8_t)((row << 4) | col);

    int found = -1;
    for(uint8_t i = 0; i < st->held_count; i++) {
        if(st->held[i] == packed) {
            found = (int)i;
            break;
        }
    }

    if(is_press) {
        if(found >= 0) {
            st->just_pressed = true;  // its release was lost: a new press
        } else if(st->held_count < TCA8418_MAX_HELD) {
            st->held[st->held_count++] = packed;
            st->just_pressed = true;
        }
    } else if(found >= 0) {
        for(uint8_t i = (uint8_t)found; i + 1u < st->held_count; i++) {
            st->held[i] = st->held[i + 1u];
        }
        st->held_count--;
    }

    rebuild_state(st);

    if(st->just_pressed) {
        KeyPair kv = KEY_MAP[row][col];
        if(kv.first == KB_KEY_ENTER) {
            st->pressed_enter = true;
        } else if(kv.first == KB_KEY_BACKSPACE) {
            st->pressed_del = true;
        } else if(kv.first == KB_KEY_TAB) {
            st->pressed_tab = true;
        } else if(!is_modifier(kv.first)) {
            st->pressed_char = (char)((st->shift || st->ctrl) ? kv.second : kv.first);
        }
    }

    return true;
}

void tca8418_keys_events_left(Tca8418Keys* st, uint8_t left) {
    if(!st) return;
    // One event has just been read, so one fewer than full means it was full.
    if(left >= TCA8418_FIFO_EVENTS - 1) st->maybe_lost = true;
    if(left > 0 || !st->maybe_lost) return;
    st->maybe_lost = false;
    st->held_count = 0;
    rebuild_state(st);
}
