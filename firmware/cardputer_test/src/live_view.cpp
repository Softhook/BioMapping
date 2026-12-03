#include "live_view.h"

#include <M5Cardputer.h>
#include <math.h>

#include "device_info.h"
#include "gps_board.h"
#include "gsr_board.h"
#include "ui.h"

static const int ZERO_SECONDS = 3;

// One point every 100 ms, so the 220 points across the screen cover 22 s.
// Open circuit is stored as NAN and drawn as a gap.
static const int   GRAPH_POINTS = 220;
static const float GRAPH_MIN_SPAN_NS = 2.0f;  // stops pure noise filling the screen

static struct {
    float v[GRAPH_POINTS];
    int   head = 0;  // next slot to write
    int   count = 0;
} graph;

static bool show_graph = false;
static bool zeroing = false;

// A short message on the third line (the zero's result).
static struct {
    char     text[40] = "";
    uint32_t until_ms = 0;
} msg;

static void set_msg(const char* m) {
    snprintf(msg.text, sizeof(msg.text), "%s", m);
    msg.until_ms = millis() + 4000;
}

void live_tick_100ms(float ns) {
    graph.v[graph.head] = ns;
    graph.head = (graph.head + 1) % GRAPH_POINTS;
    if(graph.count < GRAPH_POINTS) graph.count++;
}

void live_enter(void) {
    const GsrBoard& g = gsr_board();
    zeroing = false;
    show_graph = false;
    Serial.printf("# %s  %s  boot=%lu reset=%s zero=%s", TEST_FIRMWARE, dev.name, (unsigned long)dev.boot_count,
                  reset_text(dev.reset_reason), g.zero_set ? "set" : "none");
    if(g.zero_set) Serial.printf(" zero_counts=%.1f", g.zero_counts);
    Serial.println();
    Serial.println("ms,ads_present,gsr_ns,raw_counts,zero_counts,pga,reads_per_s,ads_i2c_errors,"
                   "pga_changes,max_gap_ms,noise_pp_ns,bias_mv,gps_locked,gps_good_per_s,"
                   "gps_bad_per_s,gps_fix,gps_used,gps_heard,gps_in_view,gps_best_cno,"
                   "gps_top4_cno,gps_hdop,gps_utc,gps_ttff_s,batt_mv,key_presses");
}

void live_second(void) {
    const GsrBoard& g = gsr_board();
    const GpsStatus& p = gps_status();

    if(zeroing) {
        float counts;
        int state = gsr_average_state(&counts);
        if(state == -1) {
            zeroing = false;
            set_msg("Zero failed: no readings");
        } else if(state == 1) {
            zeroing = false;
            if(fabsf(counts) > GSR_ZERO_MAX_COUNTS) {
                set_msg("Zero refused: disconnect");
            } else {
                gsr_set_zero(counts);
                set_msg("Zero saved");
            }
        }
    }

    Serial.printf("%lu,%d,%.2f,%.1f,%.1f,%u,%lu,%lu,%lu,%.1f,%.2f,%.2f,%d,%lu,%lu,%d,%d,%d,%d,%d,%.1f,%.2f,%s,%lu,%d,%lu\n",
                  (unsigned long)millis(), g.present, g.ns, g.raw_mean, g.zero_set ? g.zero_counts : 0.0f, g.pga,
                  (unsigned long)g.reads_per_s, (unsigned long)g.errors, (unsigned long)g.pga_changes,
                  g.max_gap_us / 1000.0f, g.noise_pp, g.bias_mv, p.locked, (unsigned long)p.good_per_s,
                  (unsigned long)p.bad_per_s, p.fix, p.used, p.heard, p.in_view, p.best_cno, p.top4_cno, p.hdop,
                  p.utc, (unsigned long)p.ttff_s, dev.batt_mv, (unsigned long)dev.key_presses);
}

bool live_key(int key) {
    switch(key) {
    case 'z':
        if(!zeroing) {
            zeroing = true;
            gsr_average_start(ZERO_SECONDS);
        }
        break;
    case 'g':
        show_graph = !show_graph;
        break;
    case 'r':
        gsr_reset_counters();
        dev.key_presses = 0;
        break;
    case K_ESC:
        return true;
    default:
        break;
    }
    return false;
}

static void print_resistance(float ns) {
    float ohm = 1e9f / ns;
    if(ohm >= 1e6f) canvas.printf("%.2f Mohm", ohm / 1e6f);
    else canvas.printf("%.0f kohm", ohm / 1e3f);
}

static void draw_readings(void) {
    const GsrBoard& g = gsr_board();
    const GpsStatus& p = gps_status();
    const int W = canvas.width();
    const int H = canvas.height();
    int y = 0;
    canvas.fillSprite(TFT_BLACK);

    // 1. Board: converter found, bias and the supply worked out from it.
    if(!g.present) {
        ui_line(y, TFT_RED);
        canvas.print(g.bus_open ? "GSR converter not found" : "Can't open G5/G3 as I2C");
    } else if(isnan(g.bias_mv)) {
        ui_line(y, TFT_DARKGREY);
        canvas.print("Bias -");
    } else {
        bool ok = g.bias_mv >= GSR_BIAS_MIN_MV && g.bias_mv <= GSR_BIAS_MAX_MV;  // as step 13
        ui_line(y, ok ? TFT_GREEN : TFT_RED);
        canvas.printf("Bias %.1f mV  supply %.2f V", g.bias_mv, g.bias_mv * 6.6f / 1000.0f);
    }

    if(g.present) {
        // 2. GSR value and the resistance it means.
        if(zeroing) {
            ui_line(y, TFT_YELLOW);
            canvas.printf("Zeroing... %d s (no contact)", gsr_average_seconds_left());
        } else if(g.ns < GSR_VALID_MIN_NS) {
            ui_line(y, TFT_YELLOW);
            canvas.print("GSR open circuit");
        } else {
            ui_line(y, g.zero_set ? TFT_GREEN : TFT_YELLOW);
            canvas.printf("GSR %.1f nS  ", g.ns);
            print_resistance(g.ns);
        }

        // 3. Zero status, or noise.
        if(millis() < msg.until_ms) {
            ui_line(y, TFT_CYAN);
            canvas.print(msg.text);
        } else if(!g.zero_set) {
            ui_line(y, TFT_YELLOW);
            canvas.printf("No zero: open, press Z (%.0f)", g.raw_mean);
        } else {
            ui_line(y, TFT_WHITE);
            if(isnan(g.noise_pp)) canvas.printf("Noise -   zero %.0f", g.zero_counts);
            else canvas.printf("Noise %.2f nS  zero %.0f", g.noise_pp, g.zero_counts);
        }

        // 4. Bus health.
        ui_line(y, g.errors ? TFT_RED : TFT_WHITE);
        canvas.printf("%lu/s err %lu gap %lu ms pga %u", (unsigned long)g.reads_per_s, (unsigned long)g.errors,
                      (unsigned long)(g.max_gap_us / 1000), g.pga);
    } else {
        y += 3 * LH;
    }

    // 5–6. GPS.
    if(!p.locked) {
        ui_line(y, TFT_YELLOW);
        canvas.printf("GPS no data  %lu baud  %lu B/s", (unsigned long)p.baud, (unsigned long)p.bytes_per_s);
        y += LH;
    } else {
        ui_line(y, p.fix > 0 ? TFT_GREEN : TFT_WHITE);
        if(!p.gsv_seen) {
            canvas.printf("Sats used %d  (no GSV)", p.used < 0 ? 0 : p.used);
        } else {
            canvas.printf("Sats used %d heard %d seen %d", p.used < 0 ? 0 : p.used, p.heard, p.in_view);
        }
        ui_line(y, p.bad_per_s ? TFT_RED : (p.fix > 0 ? TFT_GREEN : TFT_WHITE));
        if(p.fix > 0) {
            canvas.printf("Fix (%lu s) hdop %.1f", (unsigned long)p.ttff_s, p.hdop);
            if(p.heard) canvas.printf(" sig %d", p.best_cno);
        } else {
            canvas.print("No fix");
            if(p.heard) canvas.printf("  best signal %d dB", p.best_cno);
        }
        if(p.bad_per_s) canvas.printf(" bad %lu", (unsigned long)p.bad_per_s);
    }

    // 7. Power and restarts.
    ui_line(y, reset_is_bad(dev.reset_reason) ? TFT_RED : TFT_WHITE);
    if(dev.batt_mv > 0) canvas.printf("Batt %.2f V  ", dev.batt_mv / 1000.0f);
    else canvas.print("Batt -  ");
    canvas.printf("boot %lu %s", (unsigned long)dev.boot_count, reset_text(dev.reset_reason));

    // Footer: keys, and the time since start-up.
    uint32_t up = millis() / 1000;
    char upbuf[12];
    snprintf(upbuf, sizeof(upbuf), "%lu:%02lu:%02lu", (unsigned long)(up / 3600), (unsigned long)(up / 60 % 60),
             (unsigned long)(up % 60));
    ui_footer("Z zero  G graph  R reset");
    canvas.drawString(upbuf, W - 2 - canvas.textWidth(upbuf), H - LH);
}

static void draw_graph(void) {
    const GsrBoard& g = gsr_board();
    const int W = canvas.width();
    const int H = canvas.height();
    const int TOP = LH + 2, BOTTOM = H - LH - 2;  // plot area rows
    const int LEFT = W - GRAPH_POINTS;           // plot area starts here

    canvas.fillSprite(TFT_BLACK);

    // Visible range, with a minimum span so a flat signal isn't blown up.
    float lo = INFINITY, hi = -INFINITY;
    for(int i = 0; i < graph.count; i++) {
        float v = graph.v[i];
        if(isnan(v)) continue;
        if(v < lo) lo = v;
        if(v > hi) hi = v;
    }
    bool any = lo <= hi;
    if(any && hi - lo < GRAPH_MIN_SPAN_NS) {
        float mid = (hi + lo) * 0.5f;
        lo = mid - GRAPH_MIN_SPAN_NS * 0.5f;
        hi = mid + GRAPH_MIN_SPAN_NS * 0.5f;
    }

    // Title line: the latest second's value.
    canvas.setCursor(2, 0);
    if(!g.present) {
        canvas.setTextColor(TFT_RED, TFT_BLACK);
        canvas.print("GSR: converter not found");
    } else if(g.ns < GSR_VALID_MIN_NS) {
        canvas.setTextColor(TFT_YELLOW, TFT_BLACK);
        canvas.print("GSR: open circuit");
    } else {
        canvas.setTextColor(g.zero_set ? TFT_GREEN : TFT_YELLOW, TFT_BLACK);
        canvas.printf("GSR: %.1f nS  ", g.ns);
        print_resistance(g.ns);
    }

    canvas.drawRect(LEFT - 1, TOP - 1, GRAPH_POINTS + 1, BOTTOM - TOP + 2, TFT_DARKGREY);

    if(any) {
        float span = hi - lo;
        float pad = span * 0.05f;
        lo -= pad;
        hi += pad;
        span = hi - lo;
        int prev_x = -1, prev_y = 0;
        // Oldest point on the left, newest on the right.
        int start = (graph.head - graph.count + GRAPH_POINTS) % GRAPH_POINTS;
        int x0 = LEFT + GRAPH_POINTS - graph.count;
        for(int i = 0; i < graph.count; i++) {
            float v = graph.v[(start + i) % GRAPH_POINTS];
            if(isnan(v)) {
                prev_x = -1;
                continue;
            }
            int x = x0 + i;
            int y = BOTTOM - (int)((v - lo) / span * (BOTTOM - TOP) + 0.5f);
            if(prev_x >= 0) canvas.drawLine(prev_x, prev_y, x, y, TFT_CYAN);
            else canvas.drawPixel(x, y, TFT_CYAN);
            prev_x = x;
            prev_y = y;
        }
        canvas.setTextColor(TFT_DARKGREY, TFT_BLACK);
        canvas.setCursor(2, BOTTOM + 2);
        canvas.printf("%.1f..%.1f nS", lo, hi);
    } else {
        canvas.setTextColor(TFT_DARKGREY, TFT_BLACK);
        canvas.setCursor(LEFT + 20, (TOP + BOTTOM - LH) / 2);
        canvas.print("no reading yet");
        canvas.setCursor(2, BOTTOM + 2);
        canvas.print("last 22 s");
    }
    canvas.drawString("G back", W - 2 - canvas.textWidth("G back"), BOTTOM + 2);
}

void live_draw(void) {
    if(show_graph) draw_graph();
    else draw_readings();
    ui_push();
}
