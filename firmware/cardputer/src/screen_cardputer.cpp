#include "screen_cardputer.h"

#include <math.h>
#include <stdio.h>

#include "armed_start.h"
#include "biomap_screen.h"
#include "bt_cardputer.h"
#include "large_ui_cardputer.h"
#include "screen_layout.h"
#include "session_cardputer.h"
#include "ui_theme.h"

// ── Live Stream and Diagnostics: the shared 128 × 64 screens ─────────────
// These two still come from core/biomap_screen.c, stretched to 240 × 135.
// Neither records, so neither shows a recording mark or the SD banner.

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
    c->canvas->setTextColor(fg_color(c));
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
    c->canvas->fillRect(sx(x), sy(y), sw(x, w), sh(y, h), fg_color(c));
}

static void cp_draw_frame(void* ctx, int x, int y, int w, int h) {
    auto* c = static_cast<DrawCtx*>(ctx);
    c->canvas->drawRect(sx(x), sy(y), sw(x, w), sh(y, h), TFT_DARKGREY);
}

static void cp_invert(void* ctx) {
    auto* c = static_cast<DrawCtx*>(ctx);
    c->inverted = !c->inverted;
}

static void draw_core_screen(M5Canvas& canvas, const SessionCore& s) {
    DrawCtx dctx;
    dctx.canvas = &canvas;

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

    screen_draw_session(&draw, &s, &extras, &g_session.screen);
}

// ── The recording screens, from the layout ───────────────────────────────
// GPS + GSR and GSR Only, normal and Large Interface. Every position and
// size comes from the layout (screen_layout.h), and the layout editor draws
// these screens the same way (layout/web/screens.js): a change here needs
// the same change there.

namespace LGpsGsr = screen_layout::gps_gsr;
namespace LGsrOnly = screen_layout::gsr_only;
namespace LGpsGsrLarge = screen_layout::gps_gsr_large;
namespace LGsrOnlyLarge = screen_layout::gsr_only_large;

// Draws a line of text where the layout puts it and returns its left end.
// `x` is the layout's x or x_rec, and `max_w` its max_w or less.
static int put_text(M5Canvas& c, const LayoutText& t, const char* text, uint16_t col, int x,
                    int max_w) {
    int w = large_ui_text(c, text, col, x, t.y, t.size, max_w, t.align);
    return t.align == LargeAlign::Left ? x : t.align == LargeAlign::Right ? x - w : x - (w >> 1);
}

static int put_text(M5Canvas& c, const LayoutText& t, const char* text, uint16_t col) {
    return put_text(c, t, text, col, t.x, t.max_w);
}

static void put_box(M5Canvas& c, const LayoutBox& b, uint16_t col) {
    c.fillRect(b.x, b.y, b.w, b.h, col);
}

static void put_recording_mark(M5Canvas& c, const LayoutBox& b, const SessionCore& s) {
    const bool retrying = s.recording.flush_fail_streak > 0;
    if(!retrying || (s.recording.total_ticks / SCREEN_REDRAW_EVERY) % 2 == 0) {
        put_box(c, b, retrying ? TFT_ORANGE : TFT_RED);
    }
}

static bool gsr_board(const SessionCore& s) {
    return s.gsr && gsr_sensor_available(s.gsr);
}

static bool cuffs_on(const SessionCore& s) {
    return gsr_board(s) && gsr_sensor_is_connected(s.gsr);
}

// ── The GSR graph ─────────────────────────────────────────────────────────
// A Catmull-Rom curve through the newest GRAPH_N samples, worked out for
// every pixel across, gliding left between samples (30 frames a second)
// instead of jumping at each one.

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

// The smallest graph with lines, marks and a curve inside; a smaller one is
// only its frame.
constexpr int GRAPH_MIN_PX = 8;

// The frame, faint lines, the 10-second marks just above the frame, and
// (when `visible`) the curve.
static void draw_graph(M5Canvas& canvas, const SessionCore& s, const LayoutBox& box,
                       bool visible) {
    const int gx = box.x, gy = box.y, gw = box.w, gh = box.h;
    if(gw >= GRAPH_MIN_PX && gh >= GRAPH_MIN_PX) {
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

        // 10-second time marks along the top of the graph frame. Each mark
        // is tied to a sample, so it scrolls left with the curve (including
        // the sub-step glide) and drops off the left edge.
        const int n = GRAPH_N;
        const GraphRing* ring = graph_shown(&s.pipeline.graph);
        const uint32_t div = (uint32_t)graph_divider(&s.pipeline.graph);
        const uint32_t ticks = s.pipeline.graph.ticks;

        // How far the curve has moved toward its next sample, 0 .. 1: the
        // whole ticks since the ring last stepped, plus how far into the
        // current tick we are.
        float tick_frac = (float)(millis() - g_session.last_graph_tick_ms) / (1000.0f / TICK_HZ);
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

            // Zoom 1: a rate of 100 reaches the top or bottom, less 2 px.
            const float scale = s.pipeline.zoom.level * ((float)((y1 - y0) / 2 - 2) / 100.0f);
            const int plot_w = gw - 2;  // pixels gx+1 .. gx+gw-2

            int prev_y = cy;
            for(int px = 0; px < plot_w; px++) {
                // Map pixel column `px` into sample index [0 .. n-2], shifted
                // forward by `phase` so the curve glides left as time
                // advances toward the next sample arrival.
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
    }

    // Outer frame drawn over the fill edges.
    canvas.drawRect(gx, gy, gw, gh, UI_COL_FRAME);
}

static void zoom_text(const SessionCore& s, char* buf, size_t size) {
    snprintf(buf, size, "%.1fx", (double)s.pipeline.zoom.level);
}

static void reading_text(const SessionCore& s, char* buf, size_t size) {
    snprintf(buf, size, "%.0f nS", (double)s.pipeline.display.filtered_ns);
}

// ── Normal screens ────────────────────────────────────────────────────────
// The graph under a top line: the GPS accuracy (GPS + GSR) or how much
// time the graph spans (GSR Only) on the left, the reading, and while
// recording the time and the recording square.

struct NormalLayout {
    const LayoutBox&  graph;
    const LayoutText& zoom;
    const LayoutText& top_left;  // GPS + GSR: gps; GSR Only: span
    const LayoutText& reading;
    const LayoutText& time;
    const LayoutBox&  mark;
    const LayoutText& cuffs1;
    const LayoutText& cuffs2;
    const LayoutBox&  sd_band;
    const LayoutText& sd_text;
};

static const NormalLayout GPS_GSR = {
    LGpsGsr::graph,  LGpsGsr::zoom,   LGpsGsr::gps,    LGpsGsr::reading, LGpsGsr::time,
    LGpsGsr::mark,   LGpsGsr::cuffs1, LGpsGsr::cuffs2, LGpsGsr::sd_band, LGpsGsr::sd_text,
};

static const NormalLayout GSR_ONLY = {
    LGsrOnly::graph, LGsrOnly::zoom,   LGsrOnly::span,   LGsrOnly::reading, LGsrOnly::time,
    LGsrOnly::mark,  LGsrOnly::cuffs1, LGsrOnly::cuffs2, LGsrOnly::sd_band, LGsrOnly::sd_text,
};

static void draw_normal(M5Canvas& c, const SessionCore& s, const NormalLayout& L) {
    const bool visible = cuffs_on(s);
    char buf[24];
    draw_graph(c, s, L.graph, visible);
    if(visible) {
        zoom_text(s, buf, sizeof(buf));
        put_text(c, L.zoom, buf, TFT_LIGHTGREY);
    }
    if(gsr_board(s)) {
        if(visible) {
            if(s.mode == BioMapModeGpsGsr) screen_gps_badge_text(&s, buf, sizeof(buf));
            else screen_time_span_text(&s, buf, sizeof(buf));
            put_text(c, L.top_left, buf, TFT_WHITE);
            reading_text(s, buf, sizeof(buf));
            put_text(c, L.reading, buf, TFT_WHITE,
                     s.recording.active ? L.reading.x_rec : L.reading.x, L.reading.max_w);
        } else {
            put_text(c, L.cuffs1, "Finger cuffs", TFT_WHITE);
            put_text(c, L.cuffs2, "disconnected", TFT_WHITE);
        }
    }
    if(s.recording.active) {
        screen_elapsed_text(&s, buf, sizeof(buf));
        put_text(c, L.time, buf, TFT_WHITE);
        put_recording_mark(c, L.mark, s);
    }
    // The SD card failed and the recording stopped: over the top of the
    // rest, which is stale now.
    if(s.recording.write_stopped) {
        put_box(c, L.sd_band, TFT_RED);
        put_text(c, L.sd_text, "REC STOPPED - SD ERROR", TFT_WHITE);
    }
}

// ── Large Interface ───────────────────────────────────────────────────────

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

// GPS + GSR: what is happening in a coloured band (RECORDING, ARMED, Not
// recording), the time recorded so far in big figures, the GPS, and a
// warning when the finger cuffs are off. No graph.
static void draw_gps_gsr_large(M5Canvas& c, const SessionCore& s, bool armed) {
    namespace L = LGpsGsrLarge;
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
    put_box(c, L::band, band_bg);
    put_text(c, L::status, band, band_fg);

    char buf[24];
    if(s.recording.active) {
        format_elapsed(buf, sizeof(buf), s.recording.total_ticks);
        put_text(c, L::time, buf, TFT_WHITE);
    } else if(s.recording.write_stopped) {
        put_text(c, L::message, "Recording stopped", TFT_WHITE);
    } else if(armed) {
        put_text(c, L::message, "Waiting for GPS", TFT_WHITE);
    } else {
        put_text(c, L::message, "Enter: record", TFT_LIGHTGREY);
    }

    uint16_t gps_col;
    const char* gps = gps_text(s, buf, sizeof(buf), &gps_col);
    put_text(c, L::gps, gps, gps_col);

    if(gsr_board(s) && !cuffs_on(s)) put_text(c, L::cuffs, "Finger cuffs off", TFT_RED);
}

// GSR Only: the graph with the reading and the time recorded so far in big
// text above it, and the graph's own labels (zoom, how much time it spans)
// in bigger letters.
static void draw_gsr_only_large(M5Canvas& c, const SessionCore& s) {
    namespace L = LGsrOnlyLarge;
    const bool visible = cuffs_on(s);
    char buf[24];
    draw_graph(c, s, L::graph, visible);
    if(visible) {
        zoom_text(s, buf, sizeof(buf));
        put_text(c, L::zoom, buf, TFT_LIGHTGREY);
        screen_time_span_text(&s, buf, sizeof(buf));
        put_text(c, L::span, buf, UI_COL_MUTED);
    } else if(gsr_board(s)) {
        put_text(c, L::cuffs1, "Finger cuffs", TFT_YELLOW);
        put_text(c, L::cuffs2, "disconnected", TFT_YELLOW);
    }

    if(s.recording.write_stopped) {
        put_box(c, L::sd_band, TFT_RED);
        put_text(c, L::sd_text, "SD ERROR: stopped", TFT_WHITE);
        return;
    }
    LargeTextBounds time_bounds = {};
    if(s.recording.active) {
        format_elapsed(buf, sizeof(buf), s.recording.total_ticks);
        time_bounds = large_ui_measure(c, buf, L::time.x, L::time.y, L::time.size,
                                       L::time.max_w, L::time.align);
        put_text(c, L::time, buf, TFT_WHITE);
        put_recording_mark(c, L::mark, s);
    }
    if(visible) {
        reading_text(s, buf, sizeof(buf));
        int max_w = L::reading.max_w;
        if(s.recording.active && L::reading.align == LargeAlign::Left) {
            const LargeTextBounds reading = large_ui_measure(c, buf, L::reading.x, L::reading.y,
                L::reading.size, max_w, L::reading.align);
            const LargeTextBounds obstacles[] = {
                time_bounds, {L::mark.x, L::mark.y, L::mark.w, L::mark.h},
            };
            for(const LargeTextBounds& obstacle : obstacles) {
                if(reading.y < obstacle.y + obstacle.h && obstacle.y < reading.y + reading.h &&
                   obstacle.x > L::reading.x) {
                    int available = obstacle.x - L::reading.x - 4;
                    if(available < max_w) max_w = available;
                }
            }
        }
        put_text(c, L::reading, buf, TFT_WHITE, L::reading.x, max_w);
    }
}

// ── The screen ────────────────────────────────────────────────────────────

void screen_cardputer_draw_session(M5Canvas& canvas) {
    const bool armed = session_cardputer_armed();
    session_cardputer_lock();
    const SessionCore& s = g_session.core;

    if(s.mode != BioMapModeGpsGsr && s.mode != BioMapModeGsrOnly) {
        draw_core_screen(canvas, s);
        session_cardputer_unlock();
        return;
    }

    ui_reset_canvas(canvas);
    if(large_ui_on()) {
        // The band says ARMED: no armed bar.
        if(s.mode == BioMapModeGpsGsr) draw_gps_gsr_large(canvas, s, armed);
        else draw_gsr_only_large(canvas, s);
    } else {
        draw_normal(canvas, s, s.mode == BioMapModeGpsGsr ? GPS_GSR : GSR_ONLY);
        // Enter was pressed and a recording waits for the GPS
        // (armed_start.h). Only GPS + GSR arms.
        if(armed) {
            put_box(canvas, LGpsGsr::armed_bar, TFT_YELLOW);
            put_text(canvas, LGpsGsr::armed_text, "ARMED: records when GPS ready", TFT_BLACK);
        }
    }
    session_cardputer_unlock();
}

void screen_cardputer_draw_hold(M5Canvas& canvas, bool holding, float progress, bool hint,
                                bool live_stream) {
    if(!holding && !hint) return;
    // Live Stream and Diagnostics use GPS + GSR's bar.
    const bool gsr_only = g_session.core.mode == BioMapModeGsrOnly;
    const bool large = large_ui_on();
    const LayoutBox& bar = large ? (gsr_only ? LGsrOnlyLarge::hold_bar : LGpsGsrLarge::hold_bar)
                                 : (gsr_only ? LGsrOnly::hold_bar : LGpsGsr::hold_bar);
    const LayoutText& words = large ? (gsr_only ? LGsrOnlyLarge::hold_text : LGpsGsrLarge::hold_text)
                                    : (gsr_only ? LGsrOnly::hold_text : LGpsGsr::hold_text);

    put_box(canvas, bar, UI_COL_FOOTER_BG);
    if(holding) {
        int w = clampi((int)lroundf(progress * (float)bar.w), 0, bar.w);
        canvas.fillRect(bar.x, bar.y, w, bar.h, TFT_RED);
    }
    canvas.drawFastHLine(bar.x, bar.y, bar.w, holding ? TFT_RED : TFT_YELLOW);
    const char* text = holding       ? "Keep holding to stop"
                       : live_stream ? "Hold Esc to stop"
                                     : "Hold Enter or Esc to stop";
    put_text(canvas, words, text, holding ? TFT_WHITE : TFT_YELLOW);
}
