#include "ui.h"

#include <string.h>

M5Canvas canvas(&M5Cardputer.Display);

void ui_begin(void) {
    canvas.createSprite(M5Cardputer.Display.width(), M5Cardputer.Display.height());
    canvas.setFont(&fonts::Font2);
    // Text that doesn't fit is cut off at the edge rather than running onto
    // the next line; ui_wrap() breaks lines where that is wanted.
    canvas.setTextWrap(false, false);
}

void ui_line(int& y, uint16_t colour) {
    canvas.setTextColor(colour, TFT_BLACK);
    canvas.setCursor(2, y);
    y += LH;
}

void ui_wrap(int& y, const char* text, uint16_t colour) {
    const int max_w = canvas.width() - 4;
    char line[64];
    const char* p = text;
    while(*p) {
        // Take words while they fit.
        size_t len = 0, fit = 0;
        while(p[len] && len < sizeof(line) - 1) {
            size_t next = len;
            while(p[next] == ' ') next++;
            while(p[next] && p[next] != ' ' && next < sizeof(line) - 1) next++;
            memcpy(line, p, next);
            line[next] = 0;
            if(canvas.textWidth(line) > max_w) break;
            len = next;
            fit = next;
        }
        if(fit == 0) {  // one word wider than the screen: cut it
            fit = 1;
            while(p[fit] && fit < sizeof(line) - 1) {
                memcpy(line, p, fit + 1);
                line[fit + 1] = 0;
                if(canvas.textWidth(line) > max_w) break;
                fit++;
            }
        }
        memcpy(line, p, fit);
        line[fit] = 0;
        ui_line(y, colour);
        canvas.print(line);
        p += fit;
        while(*p == ' ') p++;
    }
}

void ui_footer(const char* text) {
    canvas.setTextColor(TFT_DARKGREY, TFT_BLACK);
    canvas.setCursor(2, canvas.height() - LH);
    canvas.print(text);
}

void ui_push(void) {
    canvas.pushSprite(0, 0);
}
