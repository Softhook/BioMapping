#include "screen_cardputer.h"

#include <math.h>
#include <stdio.h>

#include "armed_start.h"
#include "biomap_screen.h"
#include "bt_cardputer.h"
#include "large_ui_cardputer.h"
#include "session_cardputer.h"
#include "ui_theme.h"

// Stretch a 128 × 64 layout coordinate to 240 × 135.
static inline int sx(int x) { return (x * UI_SCREEN_W + SCREEN_W / 2) / SCREEN_W; }
static inline int sy(int y) { return (y * UI_SCREEN_H + SCREEN_H / 2) / SCREEN_H; }

// One layout unit in device pixels (at least 1).
static inline int sw(int x, int w) {
    int w_px = sx(x + w) - sx(x);
    return w_px > 0 ? w_px : 1;
}
static inline int sh(int y, int h) {
    int h_px = sy(y + h) - sy(y);
    return h_px > 0 ? h_px : 1;
}

struct DrawCtx {
    M5Canvas*   canvas;
    ScreenFont  font = ScreenFontSecondary;
    bool        inverted = false;
    bool        retrying = false;
    bool        write_stopped = false;
    bool        large = false;  // Large Interface: a bigger zoom label
    uint32_t    last_graph_tick_ms = 0;
};

static uint16_t fg_color(const DrawCtx* c) {
    return c->inverted ? TFT_BLACK : TFT_WHITE;
}

static void cp_clear(void* ctx) {
    auto* c = static_cast<DrawCtx*>(ctx);
    ui_reset_canvas(*c->canvas);
    c->inverted = false;
    c->font = ScreenFontSecondary;
}

static void cp_set_font(void* ctx, ScreenFont font) {
    auto* c = static_cast<DrawCtx*>(ctx);
    c->font = font;
    c->canvas->setFont(&fonts::Font2);
}

static void cp_draw_str(void* ctx, int x, int y, const char* text) {
    auto* c = static_cast<DrawCtx*>(ctx);
    // In layout units, `y` is the text baseline (about 8 units below the
    // top of the glyph). Font2 is 16 px tall; sy(y) - 14 aligns the baseline.
    int py = clampi(sy(y) - 14, 0, UI_SCREEN_H - 16);
    int px = sx(x);
    uint16_t col = (c->inverted && c->write_stopped) ? TFT_WHITE : fg_color(c);
    c->canvas->setTextColor(col);
    c->canvas->drawString(text, px, py);
    if(c->font == ScreenFontPrimary) {
        c->canvas->drawString(text, px + 1, py);
    }
}

static int cp_str_width(void* ctx, const char* text) {
    auto* c = static_cast<DrawCtx*>(ctx);
    int w_px = c->canvas->textWidth(text);
    if(c->font == ScreenFontPrimary && w_px > 0) w_px += 1;
    // Convert device pixel width back into 128-wide layout units, rounded up
    // so right-aligned text never clips past the right edge (biomap_screen.h).
    return (w_px * SCREEN_W + UI_SCREEN_W - 1) / UI_SCREEN_W;
}

static void cp_draw_dot(void* ctx, int x, int y) {
    auto* c = static_cast<DrawCtx*>(ctx);
    c->canvas->fillRect(sx(x), sy(y), sw(x, 1), sh(y, 1), TFT_CYAN);
}

static void cp_draw_line(void* ctx, int x1, int y1, int x2, int y2) {
    auto* c = static_cast<DrawCtx*>(ctx);
    int px1 = sx(x1), py1 = sy(y1), px2 = sx(x2), py2 = sy(y2);
    c->canvas->drawLine(px1, py1, px2, py2, TFT_LIGHTGREY);
}

static void cp_draw_box(void* ctx, int x, int y, int w, int h) {
    auto* c = static_cast<DrawCtx*>(ctx);
    uint16_t col = fg_color(c);
    // The recording mark and the SD-error banner (biomap_screen.h).
    if(x == SCREEN_REC_MARK_X && y == SCREEN_REC_MARK_Y && w == SCREEN_REC_MARK_SIZE &&
       h == SCREEN_REC_MARK_SIZE) {
        col = c->retrying ? TFT_ORANGE : TFT_RED;
    } else if(x == 0 && y == 0 && w == SCREEN_W && h == SCREEN_BANNER_H && c->write_stopped) {
        col = TFT_RED;
    }
    c->canvas->fillRect(sx(x), sy(y), sw(x, w), sh(y, h), col);
}

static void cp_draw_frame(void* ctx, int x, int y, int w, int h) {
    auto* c = static_cast<DrawCtx*>(ctx);
    c->canvas->drawRect(sx(x), sy(y), sw(x, w), sh(y, h), TFT_DARKGREY);
}

static void cp_invert(void* ctx) {
    auto* c = static_cast<DrawCtx*>(ctx);
    c->inverted = !c->inverted;
}

// ── Native 240 × 135 smooth spline GSR waveform ──────────────────────────
//
// Evaluates a Catmull-Rom cubic spline across the smoothed GSR rate buffer at
// full 240 px horizontal resolution, with sub-tick fractional time scrolling
// (30 FPS) so the curve glides continuously from right to left instead of
// jumping in 2 Hz steps.

// Zero-phase 3-tap binomial smoothing ([0.25, 0.5, 0.25]) over the linearised
// sample array `s` of length `N`, a light smoothing of the drawn curve that
// keeps every real phasic GSR wave.
static float filtered_sample(const float* s, int n, int idx) {
    if(idx <= 0) return 0.75f * s[0] + 0.25f * s[1];
    if(idx >= n - 1) return 0.25f * s[n - 2] + 0.75f * s[n - 1];
    return 0.25f * s[idx - 1] + 0.50f * s[idx] + 0.25f * s[idx + 1];
}

// Catmull-Rom cubic spline between p1 and p2 for t in [0, 1].
static float catmull_rom(float p0, float p1, float p2, float p3, float t) {
    float t2 = t * t;
    float t3 = t2 * t;
    return 0.5f * ((2.0f * p1) +
                   (-p0 + p2) * t +
                   (2.0f * p0 - 5.0f * p1 + 4.0f * p2 - p3) * t2 +
                   (-p0 + 3.0f * p1 - 3.0f * p2 + p3) * t3);
}

static void cp_draw_graph(void* ctx, const SessionCore* s, int layout_gx, int layout_gy,
                          int layout_gw, int layout_gh, bool visible) {
    auto* c = static_cast<DrawCtx*>(ctx);
    M5Canvas& canvas = *c->canvas;
    const int gx = sx(layout_gx);
    const int gy = sy(layout_gy);
    const int gw = sw(layout_gx, layout_gw);
    const int gh = sh(layout_gy, layout_gh);
    const int y0 = gy + 2;
    const int y1 = gy + gh - 3;
    const int cy = (y0 + y1) / 2;

    // Subtle background grid: centre zero-rate baseline + quarter lines.
    static const uint16_t COL_ZERO_LINE = 0x2124;  // centre baseline
    static const uint16_t COL_GLOW      = 0x0451;  // mid-cyan anti-alias halo
    static const uint16_t COL_CURVE     = 0x3FFF;  // bright cyan main trace

    int qh = (y1 - y0) / 4;
    canvas.drawFastHLine(gx + 1, cy - qh, gw - 2, UI_COL_GRID);
    canvas.drawFastHLine(gx + 1, cy + qh, gw - 2, UI_COL_GRID);
    ui_draw_dashed_hline(canvas, gx + 4, gx + gw - 2, cy, COL_ZERO_LINE);

    // 10-second time marks along the top of the graph frame. Each mark is
    // tied to a sample, so it scrolls left with the curve (including the
    // sub-step glide) and drops off the left edge.
    const int n = layout_gw - 2;
    const GraphRing* ring = graph_shown(&s->pipeline.graph);
    const uint32_t div = (uint32_t)graph_divider(&s->pipeline.graph);
    const uint32_t ticks = s->pipeline.graph.ticks;

    // How far the curve has moved toward its next sample, 0 .. 1: the
    // whole ticks since the ring last stepped, plus how far into the
    // current tick we are.
    float tick_frac = (float)(millis() - c->last_graph_tick_ms) / (1000.0f / TICK_HZ);
    if(tick_frac > 1.0f) tick_frac = 1.0f;
    float phase = ((float)(ticks % div) + tick_frac) / (float)div;
    if(phase > 1.0f) phase = 1.0f;

    const uint32_t ticks_per_notch = 10 * TICK_HZ;
    float samples_per_notch = (float)ticks_per_notch / (float)div;
    if(samples_per_notch > 2.0f) {
        float px_per_sample = (float)(gw - 3) / (float)(n - 2);
        float px_per_notch = samples_per_notch * px_per_sample;
        // How many samples ago the newest mark was. The ring's newest
        // sample was taken at tick (ticks - ticks % div); marks sit on
        // every 10 s of graph ticks.
        uint32_t newest_tick = ticks - ticks % div;
        float age_samples = (float)(newest_tick % ticks_per_notch) / (float)div;
        // Sample index i sits at x = right + (i - (n - 2) - phase) * px_per_sample,
        // the same mapping the curve uses below; the newest sample is n - 1.
        float right = (float)(gx + gw - 2);
        float xf = right + (1.0f - age_samples - phase) * px_per_sample;
        int notch_top = gy >= 5 ? gy - 5 : 0;
        for(; xf > (float)(gx + 2); xf -= px_per_notch) {
            if(xf > right) continue;  // not scrolled into view yet
            int x = (int)(xf + 0.5f);
            canvas.drawFastVLine(x, notch_top, gy - notch_top, TFT_DARKGREY);
        }
    }

    if(visible) {
        // Linearise the newest `n` samples from the circular buffer:
        // raw_s[0] is oldest (left), raw_s[n-1] is newest (right).
        float raw_s[GRAPH_N];
        int start = (ring->head + GRAPH_N - n) % GRAPH_N;
        for(int i = 0; i < n; i++) {
            raw_s[i] = ring->buf[(start + i) % GRAPH_N];
        }
        float filt[GRAPH_N];
        for(int i = 0; i < n; i++) {
            filt[i] = filtered_sample(raw_s, n, i);
        }

        // Scale to vertical pixels (48 layout units → gh device pixels).
        const float scale = s->pipeline.zoom.level * ((float)((y1 - y0) / 2 - 2) / 100.0f);
        const int plot_w = gw - 2;  // pixels gx+1 .. gx+gw-2

        int prev_y = cy;
        for(int px = 0; px < plot_w; px++) {
            // Map pixel column `px` into sample index [0 .. n-2], shifted
            // forward by `phase` so the curve glides left as time advances
            // toward the next sample arrival.
            float u = ((float)px / (float)(plot_w - 1)) * (float)(n - 2) + phase;
            int idx = (int)u;
            float t = u - (float)idx;
            if(idx < 0) { idx = 0; t = 0.0f; }
            if(idx > n - 2) { idx = n - 2; t = 1.0f; }

            float p0 = filt[idx > 0 ? idx - 1 : 0];
            float p1 = filt[idx];
            float p2 = filt[idx + 1];
            float p3 = filt[idx + 2 < n ? idx + 2 : n - 1];

            float val = catmull_rom(p0, p1, p2, p3, t) * scale;
            int y_cur = clampi((int)lroundf((float)cy - val), y0, y1);
            int x_cur = gx + 1 + px;

            if(px == 0) prev_y = y_cur;
            ui_draw_glow_span(canvas, x_cur, prev_y, y_cur, y0, y1, COL_CURVE, COL_GLOW);
            prev_y = y_cur;
        }
    }

    // Outer frame drawn over the fill edges.
    canvas.drawRect(gx, gy, gw, gh, UI_COL_FRAME);

    // Zoom label in the bottom-left corner of the graph.
    if(visible) {
        char zbuf[16];
        snprintf(zbuf, sizeof(zbuf), "%.1fx", (double)s->pipeline.zoom.level);
        if(c->large) {
            large_ui_text(canvas, zbuf, TFT_LIGHTGREY, gx + 5, gy + gh - 12, 9, 80, LargeAlign::Left);
        } else {
            canvas.setFont(&fonts::Font2);
            canvas.setTextColor(TFT_LIGHTGREY);
            canvas.drawString(zbuf, gx + 5, gy + gh - 18);
        }
    }
}

// The strip along the bottom, over the session screen: armed, or hold to
// stop.
static const int STRIP_H = 22;

static void draw_strip_text(M5Canvas& canvas, const char* text, uint16_t col) {
    if(large_ui_on()) {
        large_ui_text(canvas, text, col, UI_SCREEN_W / 2, UI_SCREEN_H - STRIP_H / 2, 9,
                      UI_SCREEN_W - 8);
        return;
    }
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(col);
    canvas.drawString(text, (UI_SCREEN_W - canvas.textWidth(text)) / 2, UI_SCREEN_H - STRIP_H + 3);
}

// ── Large Interface: big GPS + GSR and GSR Only screens ──────────────────

constexpr int LARGE_W = UI_SCREEN_W - 8;  // the widest big text
constexpr int BAND_H = 34;                // GPS + GSR's band across the top

// The time recorded so far: "4:05", "12:34", "1:02:03".
static void format_elapsed(char* out, size_t size, uint32_t total_ticks) {
    unsigned long sec = (unsigned long)(total_ticks / TICK_HZ);
    if(sec < 3600) snprintf(out, size, "%lu:%02lu", sec / 60, sec % 60);
    else snprintf(out, size, "%lu:%02lu:%02lu", sec / 3600, (sec / 60) % 60, sec % 60);
}

// The GPS line: "GPS 4 m", green at the accuracy a recording waits for
// (ARMED_START_HACC_M) or better and yellow when worse; "GPS fix" with no
// figure; "No GPS fix" in red.
static const char* gps_text(const SessionCore& s, char* buf, size_t size, uint16_t* col) {
    *col = TFT_RED;
    if(!s.gps) return "No GPS";
    GpsStatus g = gps_uart_get_status(s.gps);
    if(!gps_status_has_fix(&g)) return "No GPS fix";
    float m = screen_gps_accuracy_m(&g);
    *col = (m <= ARMED_START_HACC_M) ? TFT_GREEN : TFT_YELLOW;
    if(m >= SCREEN_GPS_ACCURACY_MAX_M) return "GPS fix";
    snprintf(buf, size, "GPS %.0f m", (double)m);
    return buf;
}

static bool cuffs_off(const SessionCore& s) {
    return s.gsr && gsr_sensor_available(s.gsr) && !gsr_sensor_is_connected(s.gsr);
}

// GPS + GSR: what is happening in a coloured band (RECORDING, ARMED, Not
// recording), the time recorded so far in big figures, the GPS, and a
// warning when the finger cuffs are off. No graph.
static void draw_gps_gsr_large(M5Canvas& c, const SessionCore& s, bool armed) {
    const int mid = UI_SCREEN_W / 2;
    uint16_t band_bg = UI_COL_HEADER_BG, band_fg = TFT_LIGHTGREY;
    const char* band = "Not recording";
    if(s.recording.write_stopped) {
        band_bg = TFT_RED;
        band_fg = TFT_WHITE;
        band = "SD ERROR";
    } else if(s.recording.active) {
        // Orange while a card write is being retried, as the normal mark.
        band_bg = s.recording.flush_fail_streak > 0 ? TFT_ORANGE : TFT_RED;
        band_fg = TFT_WHITE;
        band = "RECORDING";
    } else if(armed) {
        band_bg = TFT_YELLOW;
        band_fg = TFT_BLACK;
        band = "ARMED";
    }
    c.fillRect(0, 0, UI_SCREEN_W, BAND_H, band_bg);
    large_ui_text(c, band, band_fg, mid, BAND_H / 2, 18, LARGE_W);

    char buf[24];
    if(s.recording.active) {
        format_elapsed(buf, sizeof(buf), s.recording.total_ticks);
        large_ui_text(c, buf, TFT_WHITE, mid, 59, 24, LARGE_W);
    } else if(s.recording.write_stopped) {
        large_ui_text(c, "Recording stopped", TFT_WHITE, mid, 59, 18, LARGE_W);
    } else if(armed) {
        large_ui_text(c, "Waiting for GPS", TFT_WHITE, mid, 59, 18, LARGE_W);
    } else {
        large_ui_text(c, "Enter: record", TFT_LIGHTGREY, mid, 59, 18, LARGE_W);
    }

    uint16_t gps_col;
    char gps_buf[24];
    const char* gps = gps_text(s, gps_buf, sizeof(gps_buf), &gps_col);
    large_ui_text(c, gps, gps_col, mid, 94, 18, LARGE_W);

    if(cuffs_off(s)) large_ui_text(c, "Finger cuffs off", TFT_RED, mid, 124, 12, LARGE_W);
}

// GSR Only: the graph as usual, from y 36 down, with the reading and the
// time recorded so far in big text above it, and the graph's own labels
// (zoom, how much time it spans) in bigger letters.
static void draw_gsr_only_large(M5Canvas& c, const SessionCore& s, DrawCtx* dctx) {
    const bool visible = s.gsr && gsr_sensor_available(s.gsr) && gsr_sensor_is_connected(s.gsr);
    const int gy = 17;  // layout units: y 36 on the screen
    cp_draw_graph(dctx, &s, 0, gy, SCREEN_W, SCREEN_H - gy, visible);
    const int graph_top = sy(gy);
    const int graph_mid = (graph_top + UI_SCREEN_H) / 2;

    if(visible) {
        char span[16];
        int t_span = (GRAPH_N * graph_divider(&s.pipeline.graph)) / TICK_HZ;
        if(t_span >= 60) snprintf(span, sizeof(span), "%dm%ds", t_span / 60, t_span % 60);
        else snprintf(span, sizeof(span), "%ds", t_span);
        large_ui_text(c, span, UI_COL_MUTED, UI_SCREEN_W - 6, UI_SCREEN_H - 12, 9, 80,
                      LargeAlign::Right);
    } else if(cuffs_off(s)) {
        large_ui_text(c, "Finger cuffs", TFT_YELLOW, UI_SCREEN_W / 2, graph_mid - 14, 18, LARGE_W);
        large_ui_text(c, "disconnected", TFT_YELLOW, UI_SCREEN_W / 2, graph_mid + 16, 18, LARGE_W);
    }

    const int row_mid = 16;
    if(s.recording.write_stopped) {
        c.fillRect(0, 0, UI_SCREEN_W, BAND_H, TFT_RED);
        large_ui_text(c, "SD ERROR: stopped", TFT_WHITE, UI_SCREEN_W / 2, row_mid, 18, LARGE_W);
        return;
    }
    int right = UI_SCREEN_W - 4;
    if(s.recording.active) {
        char elapsed[24];
        format_elapsed(elapsed, sizeof(elapsed), s.recording.total_ticks);
        int w = large_ui_text(c, elapsed, TFT_WHITE, right, row_mid, 12, 90, LargeAlign::Right);
        c.fillCircle(right - w - 11, row_mid, 6,
                     s.recording.flush_fail_streak > 0 ? TFT_ORANGE : TFT_RED);
        right -= w + 20;
    }
    if(visible) {
        char ns[16];
        snprintf(ns, sizeof(ns), "%.0f nS", (double)s.pipeline.display.filtered_ns);
        large_ui_text(c, ns, TFT_WHITE, 4, row_mid, 18, right - 10, LargeAlign::Left);
    }
}

void screen_cardputer_draw_session(M5Canvas& canvas) {
    const bool armed = session_cardputer_armed();
    session_cardputer_lock();
    const SessionCore& s = g_session.core;

    DrawCtx dctx;
    dctx.canvas = &canvas;
    dctx.retrying = s.recording.flush_fail_streak > 0;
    dctx.write_stopped = s.recording.write_stopped;
    dctx.last_graph_tick_ms = g_session.last_graph_tick_ms;

    if(large_ui_on() && (s.mode == BioMapModeGpsGsr || s.mode == BioMapModeGsrOnly)) {
        dctx.large = true;
        ui_reset_canvas(canvas);
        if(s.mode == BioMapModeGpsGsr) draw_gps_gsr_large(canvas, s, armed);
        else draw_gsr_only_large(canvas, s, &dctx);
        session_cardputer_unlock();
        return;  // the band says ARMED: no strip
    }

    ScreenExtras extras = {};
    extras.file_name = g_session.logger ? sd_logger_get_filename(g_session.logger) : nullptr;
    // rf_dbm stays NULL: the Cardputer has no radio.
    extras.link = g_session.bt_active ? bt_cardputer_get_link() : ScreenLinkUnavailable;
    extras.link_dropped = g_session.bt_active ? bt_cardputer_get_drop_count() : 0;

    ScreenDraw draw = {};
    draw.ctx = &dctx;
    draw.clear = cp_clear;
    draw.set_font = cp_set_font;
    draw.draw_str = cp_draw_str;
    draw.str_width = cp_str_width;
    draw.draw_dot = cp_draw_dot;
    draw.draw_line = cp_draw_line;
    draw.draw_box = cp_draw_box;
    draw.draw_frame = cp_draw_frame;
    draw.invert = cp_invert;
    draw.draw_graph = cp_draw_graph;

    screen_draw_session(&draw, &s, &extras, &g_session.screen);
    session_cardputer_unlock();

    // Enter was pressed and a recording waits for the GPS (armed_start.h).
    // Along the bottom, so the top bar still shows the GPS and the reading.
    if(armed) {
        const int y = UI_SCREEN_H - STRIP_H;
        canvas.fillRect(0, y, UI_SCREEN_W, STRIP_H, TFT_YELLOW);
        draw_strip_text(canvas, "ARMED: records when GPS ready", TFT_BLACK);
    }
}

void screen_cardputer_draw_hold(M5Canvas& canvas, bool holding, float progress, bool hint,
                                bool live_stream) {
    if(!holding && !hint) return;
    const int y = UI_SCREEN_H - STRIP_H;
    canvas.fillRect(0, y, UI_SCREEN_W, STRIP_H, UI_COL_FOOTER_BG);
    if(holding) {
        int w = clampi((int)lroundf(progress * (float)UI_SCREEN_W), 0, UI_SCREEN_W);
        canvas.fillRect(0, y, w, STRIP_H, TFT_RED);
    }
    canvas.drawFastHLine(0, y, UI_SCREEN_W, holding ? TFT_RED : TFT_YELLOW);
    const char* text = holding       ? "Keep holding to stop"
                       : live_stream ? "Hold Esc to stop"
                                     : "Hold Enter or Esc to stop";
    draw_strip_text(canvas, text, holding ? TFT_WHITE : TFT_YELLOW);
}
