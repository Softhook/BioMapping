#include "large_ui_cardputer.h"

#include <Arduino.h>
#include <Preferences.h>

#include "battery_cardputer.h"
#include "ui_theme.h"

static const char* const NVS_SPACE = "ui";
static const char* const NVS_LARGE = "large";

static bool g_large = false;

static void log_setting(void) {
    Serial.printf("[UI] Large Interface %s\n", g_large ? "on" : "off");
}

void large_ui_begin(void) {
    Preferences prefs;
    // Opened for writing even here: opening a space that doesn't exist yet
    // read-only fails with an error in the log.
    if(prefs.begin(NVS_SPACE, false)) {
        g_large = prefs.getBool(NVS_LARGE, false);
        prefs.end();
    }
    log_setting();
}

bool large_ui_on(void) {
    return g_large;
}

void large_ui_set(bool on) {
    g_large = on;
    Preferences prefs;
    if(prefs.begin(NVS_SPACE, false)) {
        prefs.putBool(NVS_LARGE, on);
        prefs.end();
    }
    log_setting();
}

// ── Drawing ─────────────────────────────────────────────────────────────

struct LargeFont {
    int pt;
    const lgfx::IFont* font;
    int cap_h;  // capital letters' height, px
};

static const LargeFont FONTS[] = {
    {24, &fonts::FreeSansBold24pt7b, 34},
    {18, &fonts::FreeSansBold18pt7b, 26},
    {12, &fonts::FreeSansBold12pt7b, 18},
    {9, &fonts::FreeSansBold9pt7b, 13},
};
static const int FONT2_CAP_H = 10;

struct ChosenFont {
    const lgfx::IFont* font;
    int cap_h;
    int width;
};

static ChosenFont choose_font(M5Canvas& c, const char* text, int biggest_pt, int max_w) {
    const lgfx::IFont* font = &fonts::Font2;
    int cap_h = FONT2_CAP_H;
    for(const LargeFont& f : FONTS) {
        if(f.pt > biggest_pt) continue;
        c.setFont(f.font);
        if(c.textWidth(text) <= max_w) {
            font = f.font;
            cap_h = f.cap_h;
            break;
        }
    }
    c.setFont(font);
    return {font, cap_h, c.textWidth(text)};
}

LargeTextBounds large_ui_measure(M5Canvas& c, const char* text, int x, int y_mid,
                                 int biggest_pt, int max_w, LargeAlign align) {
    const ChosenFont chosen = choose_font(c, text, biggest_pt, max_w);
    lgfx::FontMetrics metrics;
    chosen.font->getDefaultMetric(&metrics);
    c.setFont(&fonts::Font2);
    const int left = align == LargeAlign::Left ? x : align == LargeAlign::Right
                     ? x - chosen.width : x - (chosen.width >> 1);
    return {left, y_mid + chosen.cap_h / 2 - metrics.baseline, chosen.width, metrics.height};
}

int large_ui_text(M5Canvas& c, const char* text, uint16_t col, int x, int y_mid, int biggest_pt,
                  int max_w, LargeAlign align) {
    const ChosenFont chosen = choose_font(c, text, biggest_pt, max_w);
    c.setTextDatum(align == LargeAlign::Left    ? textdatum_t::baseline_left
                   : align == LargeAlign::Right ? textdatum_t::baseline_right
                                                : textdatum_t::baseline_center);
    c.setTextColor(col);
    c.drawString(text, x, y_mid + chosen.cap_h / 2);
    c.setFont(&fonts::Font2);
    c.setTextDatum(textdatum_t::top_left);
    return chosen.width;
}

int large_ui_centred(M5Canvas& c, const char* text, uint16_t col, int y_mid, int biggest_pt) {
    return large_ui_text(c, text, col, UI_SCREEN_W / 2, y_mid, biggest_pt, UI_SCREEN_W - 8);
}

void large_ui_draw_header(M5Canvas& c, const char* title, const char* right_text,
                          uint16_t right_col, bool battery) {
    const int mid = LARGE_HEADER_H / 2;
    c.fillRect(0, 0, UI_SCREEN_W, LARGE_HEADER_H, UI_COL_HEADER_BG);
    c.drawFastHLine(0, LARGE_HEADER_H, UI_SCREEN_W, UI_COL_SEL_EDGE);
    int right = UI_SCREEN_W - 6;
    if(battery) right = battery_cardputer_draw_header(c, mid, true) - 8;
    if(right_text && right_text[0]) {
        right -= large_ui_text(c, right_text, right_col, right, mid, 9, right - 6, LargeAlign::Right) + 8;
    }
    c.setClipRect(0, 0, right, LARGE_HEADER_H);
    large_ui_text(c, title, TFT_WHITE, 6, mid, 9, right - 6, LargeAlign::Left);
    c.clearClipRect();
}
