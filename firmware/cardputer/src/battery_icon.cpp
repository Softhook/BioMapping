#include "battery_icon.h"

#include <stdio.h>

static const uint16_t COL_GREY = 0x8410;  // the main firmware's muted grey
static const int CHARGE_STEPS = 4;        // segments the charging picture fills

// Colours of the outline and of the filling.
static uint16_t edge_colour(BatteryShow show) {
    switch(show) {
    case BATT_SHOW_LOW: return TFT_RED;
    case BATT_SHOW_CHECKING:
    case BATT_SHOW_TURN_ON: return COL_GREY;
    default: return TFT_WHITE;
    }
}

static uint16_t fill_colour(BatteryShow show) {
    switch(show) {
    case BATT_SHOW_LOW: return TFT_RED;
    case BATT_SHOW_CHARGING:
    case BATT_SHOW_FULL: return TFT_GREEN;
    default: return TFT_WHITE;
    }
}

// A thick line, as several 1-pixel lines side by side, stacked across the
// line's shorter direction so a shallow line gets thick too.
static void thick_line(M5Canvas& c, int x0, int y0, int x1, int y1, int width, uint16_t col) {
    const bool shallow = abs(x1 - x0) > abs(y1 - y0);
    for(int i = 0; i < width; i++) {
        int d = i - width / 2;
        if(shallow) c.drawLine(x0, y0 + d, x1, y1 + d, col);
        else c.drawLine(x0 + d, y0, x1 + d, y1, col);
    }
}

// The lightning bolt drawn over the big charging battery, centred on cx, cy,
// s high from the middle to each end.
static void bolt(M5Canvas& c, int cx, int cy, int s, uint16_t col) {
    c.fillTriangle(cx + s * 3 / 10, cy - s, cx - s / 2, cy + s / 6, cx + s / 10, cy + s / 6, col);
    c.fillTriangle(cx - s * 3 / 10, cy + s, cx + s / 2, cy - s / 6, cx - s / 10, cy - s / 6, col);
}

// The inside of a battery body w x h at x, y (inside the outline, with a
// small gap), and how wide pct of it is.
struct Inside {
    int x, y, w, h;
};

// The outline's thickness: 3 px on the big start-up picture, 2 px on Large
// Interface's header picture, 1 px on the normal header's.
static int outline_px(int h) {
    return h >= 30 ? 3 : h >= 15 ? 2 : 1;
}

static Inside inside_of(int x, int y, int w, int h) {
    const int gap = outline_px(h) * 2;  // outline, then the same again as a gap
    return {x + gap, y + gap, w - 2 * gap, h - 2 * gap};
}

static int fill_width(const Inside& in, int pct) {
    if(pct <= 0) return 0;
    int fw = in.w * pct / 100;
    return fw < 1 ? 1 : fw;  // a sliver while anything is left
}

// The battery: a rounded body w x h with its top left at x, y, and the
// terminal nub to the right of it (extra to w).
static void draw_battery(M5Canvas& c, int x, int y, int w, int h, BatteryShow show, int pct, uint32_t now_ms) {
    const bool big = h >= 30;
    const int line = outline_px(h);
    const int radius = big ? 7 : line + 1;
    const uint16_t edge = edge_colour(show);
    if(line > 1) {
        // One solid shape with the middle cut out, so the corners stay smooth.
        c.fillRoundRect(x, y, w, h, radius, edge);
        c.fillRoundRect(x + line, y + line, w - 2 * line, h - 2 * line, radius - line, TFT_BLACK);
    } else {
        c.drawRoundRect(x, y, w, h, radius, edge);
    }
    const int nub_w = big ? 7 : line + 1;
    const int nub_h = h / 2;
    c.fillRect(x + w, y + (h - nub_h) / 2, nub_w, nub_h, edge);

    const Inside in = inside_of(x, y, w, h);
    const uint16_t fill = fill_colour(show);

    switch(show) {
    case BATT_SHOW_BATTERY:
    case BATT_SHOW_LOW:
        if(pct >= 0) c.fillRect(in.x, in.y, fill_width(in, pct), in.h, fill);
        break;
    case BATT_SHOW_FULL:
        c.fillRect(in.x, in.y, in.w, in.h, fill);
        break;
    case BATT_SHOW_CHARGING: {
        // Fills one segment at a time, then starts again empty.
        const int step_gap = line;
        const int seg_w = (in.w - (CHARGE_STEPS - 1) * step_gap) / CHARGE_STEPS;
        const int shown = (int)((now_ms / BATTERY_ICON_FRAME_MS) % (CHARGE_STEPS + 1));
        for(int i = 0; i < shown; i++) c.fillRect(in.x + i * (seg_w + step_gap), in.y, seg_w, in.h, fill);
        if(big) bolt(c, x + w / 2, y + h / 2, h / 2 - 2, TFT_YELLOW);
        break;
    }
    case BATT_SHOW_TURN_ON: {
        const int width = big ? 6 : line + 1;
        const int inset = big ? 6 : line + 1;
        thick_line(c, x + inset, y + inset, x + w - 1 - inset, y + h - 1 - inset, width, TFT_RED);
        thick_line(c, x + inset, y + h - 1 - inset, x + w - 1 - inset, y + inset, width, TFT_RED);
        break;
    }
    case BATT_SHOW_CHECKING:
        break;
    }
}

BatteryShow battery_show_for(BatteryVerdict verdict, bool low) {
    switch(verdict) {
    case BatteryOnBattery: return low ? BATT_SHOW_LOW : BATT_SHOW_BATTERY;
    case BatteryCharging: return BATT_SHOW_CHARGING;
    case BatteryFull:
    case BatteryFullOrOff: return BATT_SHOW_FULL;
    case BatterySwitchOff: return BATT_SHOW_TURN_ON;
    case BatteryChecking: break;
    }
    return BATT_SHOW_CHECKING;
}

static const char* show_title(BatteryShow show) {
    switch(show) {
    case BATT_SHOW_BATTERY: return "Ready";
    case BATT_SHOW_LOW: return "Battery low";
    case BATT_SHOW_CHARGING: return "Charging";
    case BATT_SHOW_FULL: return "Full";
    case BATT_SHOW_TURN_ON: return "Not charging";
    default: return "Checking battery";
    }
}

static void show_line(BatteryShow show, int pct, char* line_out, size_t line_size) {
    switch(show) {
    case BATT_SHOW_BATTERY: snprintf(line_out, line_size, "Running on its battery"); return;
    case BATT_SHOW_LOW:
        if(pct >= 0) snprintf(line_out, line_size, "Only %d%% left: charge it soon", pct);
        else snprintf(line_out, line_size, "Charge it soon");
        return;
    case BATT_SHOW_CHARGING: snprintf(line_out, line_size, "Leave it plugged in"); return;
    case BATT_SHOW_FULL: snprintf(line_out, line_size, "100%%: ready to use"); return;
    case BATT_SHOW_TURN_ON: snprintf(line_out, line_size, "Turn the switch ON to charge"); return;
    default: snprintf(line_out, line_size, "A few seconds"); return;
    }
}

static uint16_t show_colour(BatteryShow show) {
    switch(show) {
    case BATT_SHOW_LOW:
    case BATT_SHOW_TURN_ON: return TFT_RED;
    case BATT_SHOW_CHARGING:
    case BATT_SHOW_FULL: return TFT_GREEN;
    case BATT_SHOW_BATTERY: return TFT_WHITE;
    default: return COL_GREY;
    }
}

bool battery_show_animates(BatteryShow show) {
    return show == BATT_SHOW_CHARGING;
}

int battery_icon_header(M5Canvas& c, BatteryShow show, int pct, int y_mid, uint32_t now_ms,
                        bool large) {
    const int w = large ? 30 : 24;
    const int h = large ? 15 : 12;
    const int x = c.width() - 6 - (outline_px(h) + 1) - w;  // 6 px margin, then the nub
    draw_battery(c, x, y_mid - h / 2, w, h, show, pct, now_ms);

    char text[16] = "";
    switch(show) {
    case BATT_SHOW_BATTERY:
    case BATT_SHOW_LOW:
        if(pct >= 0) snprintf(text, sizeof(text), "%d%%", pct);
        break;
    case BATT_SHOW_FULL: snprintf(text, sizeof(text), "100%%"); break;
    case BATT_SHOW_CHARGING: snprintf(text, sizeof(text), "Charging"); break;
    case BATT_SHOW_TURN_ON: snprintf(text, sizeof(text), "Turn on"); break;
    case BATT_SHOW_CHECKING: break;
    }
    const int right = x - 5;
    if(!text[0]) return right;
    c.setTextColor(show_colour(show));
    if(large) {
        // Letters 13 px tall, their middle on y_mid.
        c.setFont(&fonts::FreeSansBold9pt7b);
        c.setTextDatum(textdatum_t::baseline_right);
        c.drawString(text, right, y_mid + 7);
    } else {
        c.setFont(&fonts::Font2);
        c.setTextDatum(textdatum_t::middle_right);
        c.drawString(text, right, y_mid + 1);
    }
    int left = right - c.textWidth(text);
    c.setFont(&fonts::Font2);
    c.setTextDatum(textdatum_t::top_left);
    return left;
}

void battery_icon_flash(M5Canvas& c, BatteryShow show, int pct, uint32_t now_ms) {
    const int w = 100;
    const int h = 48;
    const int x = (c.width() - w - 7) / 2;  // 7 px nub
    const int y = 12;
    draw_battery(c, x, y, w, h, show, pct, now_ms);

    // On battery, somewhere between empty and full: the percentage across
    // the battery, black over the filled part and white over the empty part,
    // so it reads everywhere and the edge of the fill still shows.
    if(show == BATT_SHOW_BATTERY && pct >= 0) {
        char num[16];
        snprintf(num, sizeof(num), "%d%%", pct);
        const Inside in = inside_of(x, y, w, h);
        const int fw = fill_width(in, pct);
        c.setFont(&fonts::Font4);
        c.setTextDatum(textdatum_t::middle_center);
        const int nx = x + w / 2;
        const int ny = y + h / 2 + 1;
        c.setClipRect(in.x, in.y, fw, in.h);
        c.setTextColor(TFT_BLACK);
        c.drawString(num, nx, ny);
        c.setClipRect(in.x + fw, in.y, in.w - fw, in.h);
        c.setTextColor(TFT_WHITE);
        c.drawString(num, nx, ny);
        c.clearClipRect();
    }

    const int cx = c.width() / 2;
    c.setTextDatum(textdatum_t::top_center);
    c.setFont(&fonts::Font4);
    c.setTextColor(show_colour(show));
    c.drawString(show_title(show), cx, 72);

    char line[48];
    show_line(show, pct, line, sizeof(line));
    c.setFont(&fonts::Font2);
    c.setTextColor(TFT_WHITE);
    c.drawString(line, cx, 104);
    c.setTextDatum(textdatum_t::top_left);
}
