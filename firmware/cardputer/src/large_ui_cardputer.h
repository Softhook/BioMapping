#pragma once

#include <M5Cardputer.h>

// Options > Large Interface: the main menu, Options, the GSR Calibration
// menu and the "Battery low" question show one item at a time in big text
// (menu_cardputer.cpp), for anyone who finds the normal lists hard to read.
// Every item is still there; only the drawing changes. The GPS + GSR and
// GSR Only screens get big versions too (screen_cardputer.cpp).
//
// It belongs to this Cardputer, not to the SD card, so it is kept in the
// chip's own memory (like Screen Timeout) and survives power-offs and
// flashing.

// Reads the setting at start-up and logs it ("[UI] Large Interface on").
void large_ui_begin(void);

bool large_ui_on(void);

// Changes the setting, saves it and logs it.
void large_ui_set(bool on);

// ── Drawing pieces shared by the big screens ────────────────────────────

// The taller top bar.
constexpr int LARGE_HEADER_H = 28;

enum class LargeAlign { Left, Centre, Right };

struct LargeTextBounds {
    int x, y, w, h;
};

// Measures the same font and placement used by large_ui_text().
LargeTextBounds large_ui_measure(M5Canvas& c, const char* text, int x, int y_mid,
                                 int biggest_pt, int max_w, LargeAlign align);

// Draws `text` at x (its left end, middle or right end, by align) with its
// capital letters' middle at y_mid, in bold: in the biggest size from
// biggest_pt down (24, 18, 12 or 9 point; capitals 34, 26, 18 and 13 px
// tall) that is at most max_w wide, or the normal font if none is. Leaves
// the normal font and top-left placing set. Returns the width drawn.
int large_ui_text(M5Canvas& c, const char* text, uint16_t col, int x, int y_mid, int biggest_pt,
                  int max_w, LargeAlign align = LargeAlign::Centre);

// large_ui_text() centred across the screen, with 4 px either side.
int large_ui_centred(M5Canvas& c, const char* text, uint16_t col, int y_mid, int biggest_pt);

// The taller top bar: `title` on the left and `right_text` on the right, in
// 9 point bold, and the battery at the far right if `battery`. The title
// drops to a smaller size, or is cut short, rather than run into the rest.
void large_ui_draw_header(M5Canvas& c, const char* title, const char* right_text = nullptr,
                          uint16_t right_col = TFT_LIGHTGREY, bool battery = false);
