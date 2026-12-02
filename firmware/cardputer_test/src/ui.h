#pragma once

// Screen drawing and key codes shared by the start menu, the step-by-step
// test and the live readings screen.

#include <M5Cardputer.h>

// Everything is drawn into this off-screen picture and then sent to the
// screen in one go, so nothing flickers.
extern M5Canvas canvas;

// Font 2 is 16 px tall: about 30 characters fit across the 240 px screen,
// and 8 lines down the 135 px.
static const int LH = 16;

// What one key press (or one character from the serial port) means.
// Letters and digits arrive as themselves, in lower case.
enum : int {
    K_NONE = 0,
    K_OK = '\r',   // Enter
    K_ESC = 0x1B,  // the ` key (Esc is printed on it), or Esc over serial
    K_DEL = 0x08,  // the del key (backspace)
};

void ui_begin(void);

// Starts a text line at y in the given colour and moves y down one line.
void ui_line(int& y, uint16_t colour);

// Prints text across as many lines as it needs, breaking between words,
// and moves y past it.
void ui_wrap(int& y, const char* text, uint16_t colour);

// The bottom line: which keys do what.
void ui_footer(const char* text);

void ui_push(void);
