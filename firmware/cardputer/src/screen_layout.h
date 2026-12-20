#pragma once

// Where things go on the recording screens: positions and sizes in screen
// pixels, set with the layout editor (layout/README.md). The values are in
// layout/screen_layout_values.h, made from layout/screens.json at every
// firmware build.

#include "large_ui_cardputer.h"

// A filled box: its top-left corner, width and height.
struct LayoutBox {
    int x, y, w, h;
};

// A line of text, drawn with large_ui_text(). `x` is its left end, middle
// or right end (`align`); `x_rec` is the same while recording (only the
// normal screens' reading moves then); `y` is the middle of its capital
// letters; `size` is the biggest size to use (0: the small font only), and
// it drops a size at a time while the text is wider than `max_w`.
struct LayoutText {
    int x, x_rec, y;
    LargeAlign align;
    int size, max_w;
};

// Angle brackets, so a test build can put its own values first.
#include <screen_layout_values.h>
