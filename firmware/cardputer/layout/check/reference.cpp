// The Cardputer's real recording-screen code, run on a computer.
//
// Builds screen_cardputer.cpp and large_ui_cardputer.cpp from src/, and
// core/biomap_screen.c, unchanged, with the real screen library (M5GFX)
// and the layout build_reference.sh was given, against a pretend session. For each case in the cases file it draws one
// screen into a 240 x 135 canvas, just as the Cardputer would, and saves
// the pixels as <out>/<name>.rgb565 (2 bytes a pixel, low byte first).
// check.mjs compares these with what the layout editor draws.
//
// The cases file has one case per line: a name, then key=value pairs
// (check.mjs writes it from the editor's own sample states):
//   mode=gps_gsr|gsr_only  large=0|1  recording=0|1  armed=0|1
//   gsr=0|1 (sensor there)  cuffs=0|1 (on the fingers)  gps_fix=0|1
//   hacc=<m>  ns=<nS>  ticks=<recording ticks>  retrying=0|1  sd_error=0|1
//   hold=none|hint|holding  progress=<0..1>  zoom=<x>  level=<graph scale>
//   samples=<126 numbers, oldest first>
//
// Usage: reference <cases file> <out folder>

#include <M5GFX.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <map>
#include <sstream>
#include <string>
#include <vector>

#include "large_ui_cardputer.h"
#include "screen_cardputer.h"
#include "session_cardputer.h"
#include "ui_theme.h"

// ── The pretend device ──────────────────────────────────────────────────

static const uint32_t NOW_MS = 100000;

struct Case {
    bool gsr = true;
    bool cuffs = true;
    bool gps_fix = true;
    float hacc = 4.2f;
    bool armed = false;
};
static Case g_case;

StubSerial Serial;
uint32_t millis(void) { return NOW_MS; }

CardputerSession g_session;

bool session_cardputer_armed(void) { return g_case.armed; }
void session_cardputer_lock(void) {}
void session_cardputer_unlock(void) {}

// Stand-ins for sensors: any non-null pointer will do.
static int g_dummy_gsr;
static int g_dummy_gps;

extern "C" {

bool gsr_sensor_available(const GsrSensor*) { return g_case.gsr; }
bool gsr_sensor_is_connected(const GsrSensor*) { return g_case.cuffs; }

GpsStatus gps_uart_get_status(const GpsUart*) {
    GpsStatus g;
    memset(&g, 0, sizeof(g));
    g.fix_valid = g_case.gps_fix;
    g.fix_quality = g_case.gps_fix ? 1 : 0;
    g.fix_type = g_case.gps_fix ? 3 : 1;
    g.hacc = g_case.hacc;
    g.hdop = 99.9f;
    return g;
}
bool gps_uart_is_ready(const GpsUart*) { return true; }

// Read only by the Diagnostics screen, which no case draws.
uint8_t gsr_sensor_get_pga_index(const GsrSensor*) { return 0; }
int32_t gsr_sensor_get_mean_count(const GsrSensor*) { return 0; }
int32_t gsr_sensor_get_window_samples(const GsrSensor*) { return 0; }
uint32_t gsr_sensor_get_pga_change_count(const GsrSensor*) { return 0; }
float gsr_sensor_get_bias_volts(const GsrSensor*) { return 0; }
float gsr_sensor_get_worker_hz(const GsrSensor*) { return 0; }
float gsr_sensor_get_success_rate(const GsrSensor*) { return 0; }
uint32_t gsr_sensor_get_consecutive_failures(const GsrSensor*) { return 0; }
uint32_t gsr_sensor_get_duplicate_gap_min_ms(const GsrSensor*) { return 0; }
float gsr_sensor_get_duplicate_rate(const GsrSensor*) { return 0; }
float gsr_sensor_get_stale_rate(const GsrSensor*) { return 0; }
float gsr_sensor_get_raw(const GsrSensor*) { return 0; }

const char* sd_logger_get_filename(const SdLogger*) { return nullptr; }

}  // extern "C"

ScreenLink bt_cardputer_get_link(void) { return ScreenLinkUnavailable; }
uint32_t bt_cardputer_get_drop_count(void) { return 0; }

// large_ui_draw_header() draws the battery; no recording screen uses it.
int battery_cardputer_draw_header(M5Canvas&, int, bool) { return UI_SCREEN_W - 6; }

// ── Cases ───────────────────────────────────────────────────────────────

static std::map<std::string, std::string> parse_line(const std::string& line, std::string* name) {
    std::map<std::string, std::string> kv;
    std::istringstream in(line);
    in >> *name;
    std::string item;
    while(in >> item) {
        size_t eq = item.find('=');
        if(eq == std::string::npos) {
            fprintf(stderr, "reference: '%s' has no '='\n", item.c_str());
            exit(2);
        }
        kv[item.substr(0, eq)] = item.substr(eq + 1);
    }
    return kv;
}

static std::string get(const std::map<std::string, std::string>& kv, const char* key,
                       const char* def) {
    auto it = kv.find(key);
    return it == kv.end() ? def : it->second;
}

static bool get_bool(const std::map<std::string, std::string>& kv, const char* key, bool def) {
    return get(kv, key, def ? "1" : "0") == "1";
}

static float get_float(const std::map<std::string, std::string>& kv, const char* key, float def) {
    auto it = kv.find(key);
    return it == kv.end() ? def : strtof(it->second.c_str(), nullptr);
}

static void draw_case(M5Canvas& canvas, const std::map<std::string, std::string>& kv) {
    g_case = Case();
    g_case.gsr = get_bool(kv, "gsr", true);
    g_case.cuffs = get_bool(kv, "cuffs", true);
    g_case.gps_fix = get_bool(kv, "gps_fix", true);
    g_case.hacc = get_float(kv, "hacc", 4.2f);
    g_case.armed = get_bool(kv, "armed", false);

    large_ui_set(get_bool(kv, "large", false));

    SessionCore& s = g_session.core;
    memset(&s, 0, sizeof(s));
    std::string mode = get(kv, "mode", "gps_gsr");
    if(mode == "gps_gsr") s.mode = BioMapModeGpsGsr;
    else if(mode == "gsr_only") s.mode = BioMapModeGsrOnly;
    else {
        fprintf(stderr, "reference: unknown mode '%s'\n", mode.c_str());
        exit(2);
    }
    s.gsr = reinterpret_cast<GsrSensor*>(&g_dummy_gsr);
    s.gps = s.mode == BioMapModeGpsGsr ? reinterpret_cast<GpsUart*>(&g_dummy_gps) : nullptr;
    s.recording.active = get_bool(kv, "recording", false);
    s.recording.total_ticks = (uint32_t)get_float(kv, "ticks", 0);
    s.recording.flush_fail_streak = get_bool(kv, "retrying", false) ? 1 : 0;
    s.recording.write_stopped = get_bool(kv, "sd_error", false);
    s.pipeline.display.filtered_ns = get_float(kv, "ns", 0);
    s.pipeline.zoom.level = get_float(kv, "zoom", 1.0f);
    s.pipeline.graph.level = (int)get_float(kv, "level", 0);
    s.pipeline.graph.ticks = 0;

    GraphRing& ring = s.pipeline.graph.ring[s.pipeline.graph.level];
    ring.head = 0;
    std::string samples = get(kv, "samples", "");
    std::istringstream sin(samples);
    std::string v;
    for(int i = 0; i < GRAPH_N && std::getline(sin, v, ','); i++) {
        ring.buf[i] = strtof(v.c_str(), nullptr);
    }

    screen_cache_init(&g_session.screen);
    g_session.last_graph_tick_ms = NOW_MS;
    g_session.logger = nullptr;
    g_session.bt_active = false;

    screen_cardputer_draw_session(canvas);
    std::string hold = get(kv, "hold", "none");
    screen_cardputer_draw_hold(canvas, hold == "holding", get_float(kv, "progress", 0),
                               hold == "hint", false);
}

int main(int argc, char** argv) {
    if(argc != 3) {
        fprintf(stderr, "usage: reference <cases file> <out folder>\n");
        return 2;
    }
    FILE* f = fopen(argv[1], "r");
    if(!f) {
        perror(argv[1]);
        return 2;
    }
    M5Canvas canvas;
    canvas.setColorDepth(16);
    if(!canvas.createSprite(UI_SCREEN_W, UI_SCREEN_H)) {
        fprintf(stderr, "reference: no memory for the canvas\n");
        return 2;
    }
    char buf[16384];
    int count = 0;
    while(fgets(buf, sizeof(buf), f)) {
        std::string line(buf);
        while(!line.empty() && (line.back() == '\n' || line.back() == '\r')) line.pop_back();
        if(line.empty() || line[0] == '#') continue;
        std::string name;
        auto kv = parse_line(line, &name);
        draw_case(canvas, kv);

        std::string path = std::string(argv[2]) + "/" + name + ".rgb565";
        FILE* out = fopen(path.c_str(), "wb");
        if(!out) {
            perror(path.c_str());
            return 2;
        }
        for(int y = 0; y < UI_SCREEN_H; y++) {
            for(int x = 0; x < UI_SCREEN_W; x++) {
                uint16_t p = canvas.readPixel(x, y);
                fputc(p & 0xFF, out);
                fputc(p >> 8, out);
            }
        }
        fclose(out);
        count++;
    }
    fclose(f);
    printf("reference: drew %d screens\n", count);
    return 0;
}
