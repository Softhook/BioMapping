#include "session_cardputer.h"

#include <M5Cardputer.h>
#include <esp_mac.h>

#include "battery_cardputer.h"
#include "biomap_format.h"
#include "bt_cardputer.h"
#include "clock_cardputer.h"
#include "cues_cardputer.h"
#include "device_cardputer.h"
#include "gps_cardputer.h"
#include "gsr_cardputer.h"
#include "motion_cardputer.h"
#include "recording_number.h"
#include "sd_cardputer.h"
#include "settings_cardputer.h"
#include "tick_schedule.h"

CardputerSession g_session;

static StaticSemaphore_t g_mutex_mem;
static SemaphoreHandle_t g_mutex = nullptr;
static TickSchedule      g_ticks = {};

// DeviceName is the same on every Cardputer, so the header also carries the
// chip's own MAC address, burned in at the factory (the one the flashing
// tool prints as "MAC:"). The Wi-Fi Files hotspot's name is made from this
// address (core/device_name.c), so a recording tells which Cardputer made it.
static const char* hardware_address(void) {
    static char text[18];
    if(text[0] == '\0') {
        uint8_t mac[6] = {};
        if(esp_efuse_mac_get_default(mac) != ESP_OK ||
           biomap_format_mac(text, sizeof(text), mac) < 0) {
            return nullptr;
        }
    }
    return text;
}

// How long the screen says "Waiting for GPS time" after Enter was pressed
// too early.
static const uint32_t NO_TIME_NOTICE_MS = 3000;
static uint32_t g_no_time_since_ms = 0;
static bool     g_no_time_notice = false;

// The GPS ready fanfare (BioMapCueGpsReady) has played on this visit to the
// screen, or a recording has started here, so it mustn't play.
static bool g_gps_ready_done = false;

// The tick schedule, with its catch-up after a stall, is in
// tick_schedule.c. tick_dt_ms in the debug columns records the real gap
// between ticks either way.

// ── Device functions for the shared session (SessionPlatform) ──────────
// Every one runs on the main loop.

static void plat_lock(void* ctx) {
    (void)ctx;
    if(!g_mutex) g_mutex = xSemaphoreCreateMutexStatic(&g_mutex_mem);
    xSemaphoreTake(g_mutex, portMAX_DELAY);
}

static void plat_unlock(void* ctx) {
    (void)ctx;
    xSemaphoreGive(g_mutex);
}

static uint32_t plat_now_ms(void* ctx) {
    (void)ctx;
    return millis();
}

static void plat_delay_ms(void* ctx, uint32_t ms) {
    (void)ctx;
    delay(ms);
}

static void plat_cue(void* ctx, BioMapCue cue) {
    (void)ctx;
    cues_cardputer_play(g_session.core.settings.sound_enabled, cue);
}

static void plat_log(void* ctx, SessionLogLevel level, const char* line) {
    (void)ctx;
    static const char* const LEVEL[] = {"", " warning:", " error:"};
    Serial.printf("[Session]%s %s\n", LEVEL[level], line);
}

// UK time, set from GPS (clock_cardputer.cpp). Before GPS time it is 1970,
// and the session treats the time as not set (year before 2020): the
// header's start time is 0 and the file name says "nodate". In GPS+GSR mode a recording can't start until then
// (session_cardputer_key()).
//
// The UTC offset at a recording's start is kept for its end time
// (clock_local.h says why).
static void plat_datetime_now(void* ctx, SessionDateTime* out) {
    (void)ctx;
    clock_cardputer_now(out, &g_session.recording_utc_offset_s);
}

static uint32_t plat_epoch_now(void* ctx) {
    (void)ctx;
    return clock_cardputer_epoch(g_session.recording_utc_offset_s);
}

// Puts the recording number in front of the shared session's stamp
// ("0042_2026-11-21_14-32-05" or "0043_nodate"); recording_number.h says why.
static bool plat_file_start(void* ctx, const char* header, const char* stamp) {
    (void)ctx;
    uint32_t n = recording_number_next();
    char numbered[40];
    snprintf(numbered, sizeof(numbered), "%04lu_%s", (unsigned long)n, stamp);
    if(!sd_logger_start(g_session.logger, header, numbered)) return false;
    recording_number_used(n);
    return true;
}

static void plat_file_stop(void* ctx, uint32_t end_epoch) {
    (void)ctx;
    sd_logger_stop(g_session.logger, end_epoch);
    // Now, not during the recording (battery_cardputer.h says why).
    battery_cardputer_recording_ended();
}

static bool plat_file_append(void* ctx, const char* row, size_t len) {
    (void)ctx;
    return sd_logger_batch_append(g_session.logger, row, len);
}

static int plat_file_flush(void* ctx, bool all) {
    (void)ctx;
    return all ? sd_logger_batch_flush_all(g_session.logger)
               : sd_logger_batch_flush(g_session.logger);
}

// Lock held: only hands over the sums kept since the last row.
static void plat_motion_take(void* ctx, MotionRow* out) {
    (void)ctx;
    motion_cardputer_take(out);
}

// Lock held: only reads the logger's counters.
static void plat_fill_diag(void* ctx, RowDiag* d) {
    (void)ctx;
    sd_logger_fill_diag(g_session.logger, d);
    // The card time, from the background writer: the logger's own timer
    // only sees the copy into the queue (sd_cardputer.cpp).
    d->flush_peak_ms = sd_cardputer_write_peak_ms();
}

// Once a second with debug fields on, lock released.
static void plat_second_diag(void* ctx, const SessionCore* s) {
    (void)ctx;
    Serial.printf("heartbeat heap:free=%u min=%u stack:main=%u gsr=%u\n",
                  (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMinFreeHeap(),
                  (unsigned)uxTaskGetStackHighWaterMark(nullptr),
                  (unsigned)(s->gsr ? gsr_cardputer_stack_free(s->gsr) : 0));
    if(s->mode == BioMapModeLiveStream && g_session.bt_active) {
        Serial.printf("bt_telemetry tick_dt=%u bt_tx_peak_ms=%u bt_drop=%u\n",
                      (unsigned)s->recording.tick_dt_ms,
                      (unsigned)bt_cardputer_get_tx_peak_ms(),
                      (unsigned)bt_cardputer_get_drop_count());
    }
}

static bool plat_live_connected(void* ctx) {
    (void)ctx;
    return g_session.bt_active && bt_cardputer_is_connected();
}

static void plat_live_send(void* ctx, const uint8_t* packet, size_t len) {
    (void)ctx;
    if(g_session.bt_active) bt_cardputer_send(packet, len);
}

static SessionPlatform session_platform(void) {
    SessionPlatform p = {};
    p.lock = plat_lock;
    p.unlock = plat_unlock;
    p.now_ms = plat_now_ms;
    p.delay_ms = plat_delay_ms;
    p.cue = plat_cue;
    p.log = plat_log;
    p.datetime_now = plat_datetime_now;
    p.epoch_now = plat_epoch_now;
    p.file_start = plat_file_start;
    p.file_stop = plat_file_stop;
    p.file_append = plat_file_append;
    p.file_flush = plat_file_flush;
    // Every recording has the six motion columns, if the sensor started.
    p.motion_take = motion_cardputer_ok() ? plat_motion_take : nullptr;
    p.fill_diag = plat_fill_diag;
    p.second_diag = plat_second_diag;
    p.live_connected = plat_live_connected;
    p.live_send = plat_live_send;
    // No CC1101 radio on the Cardputer: rf_snapshot stays NULL, so
    // session_core_init() refuses the radio modes.
    return p;
}

static SessionSettings session_settings(void) {
    SessionSettings cfg = {};
    cfg.sound_enabled = g_settings.sound_enabled;
    cfg.zoom_enabled = g_settings.zoom_enabled;
    cfg.debug_fields_enabled = g_settings.debug_fields_enabled;
    cfg.device_name = CARDPUTER_DEVICE_NAME;
    cfg.firmware = CARDPUTER_FIRMWARE_TEXT;
    cfg.hardware_address = hardware_address();
    cfg.cal_active = g_settings.cal_active;
    cfg.cal_gain = g_settings.cal_gain;
    cfg.cal_zero_counts = g_settings.cal_zero_counts;
    cfg.cal_r_squared = g_settings.cal_r_squared;
    memcpy(cfg.cal_noise_std_dev, g_settings.cal_noise_std_dev, sizeof(cfg.cal_noise_std_dev));
    cfg.cal_timestamp = g_settings.cal_timestamp;
    return cfg;
}

// ── Start, tick, keys, end ─────────────────────────────────────────────

static void end_session(void);

void session_cardputer_lock(void) { plat_lock(nullptr); }
void session_cardputer_unlock(void) { plat_unlock(nullptr); }

void session_cardputer_begin(BioMapMode mode) {
    g_no_time_notice = false;
    g_gps_ready_done = false;
    SessionPlatform platform = session_platform();
    SessionSettings cfg = session_settings();
    session_cardputer_lock();
    session_core_init(&g_session.core, mode, &platform, &cfg);
    screen_cache_init(&g_session.screen);
    g_session.recording_utc_offset_s = 0;
    session_cardputer_unlock();

    // Mounted at the first recording session; does nothing once it is.
    if(session_mode_records(mode)) sd_card_mount();
    // GPS modes reuse the awake module (or wake it if asleep); non-GPS modes
    // (GSR Only, Diagnostics) put the GPS to sleep.
    GpsUart* gps = nullptr;
    if(session_mode_needs_gps(mode)) {
        gps = gps_cardputer_start(g_settings.nav_model, g_settings.super_s);
    } else {
        gps_cardputer_sleep();
    }
    GsrSensor* gsr = session_mode_needs_gsr(mode) ? gsr_cardputer_start() : nullptr;
    if(gsr) gsr_sensor_set_calibration(gsr, cfg.cal_active, cfg.cal_gain, cfg.cal_zero_counts);
    SdLogger* logger = session_mode_records(mode) ? sd_cardputer_alloc() : nullptr;
    bool bt_active = false;
    if(mode == BioMapModeLiveStream) {
        bt_active = bt_cardputer_start();
    }

    session_cardputer_lock();
    g_session.core.gps = gps;
    g_session.core.gsr = gsr;
    g_session.logger = logger;
    g_session.bt_active = bt_active;
    g_session.open = true;
    g_session.last_graph_tick_ms = millis();
    session_cardputer_unlock();
    tick_schedule_restart(&g_ticks, millis());
}

// Plays the GPS ready fanfare the first time this screen could start a
// recording with a position: a fix with a latitude and longitude, and the
// clock set (Enter is refused until then, session_cardputer_key()). Only
// before the first recording here: no sound may play during one (rule 3 in
// core/biomap_cues.h), and once a walk has started the fanfare means
// nothing. Lock not held: the cue blocks for about half a second, which the
// tick catch-up covers.
static void play_gps_ready_once(GpsUart* gps) {
    if(g_gps_ready_done || !gps) return;
    BioMapMode mode = g_session.core.mode;
    if(!has_gps(mode) || !session_mode_records(mode)) return;
    if(g_session.core.recording.active) {
        g_gps_ready_done = true;
        return;
    }
    if(!clock_cardputer_is_set()) return;
    GpsStatus st = gps_uart_get_status(gps);
    if(!gps_status_has_fix(&st) || isnan(st.latitude) || isnan(st.longitude)) return;
    g_gps_ready_done = true;
    Serial.println("[Session] GPS ready");
    session_core_cue(&g_session.core, BioMapCueGpsReady);
}

bool session_cardputer_poll(void) {
    // GPS parsing happens without the session lock: a GPS reconfigure
    // waits for seconds.
    GpsUart* gps = g_session.open ? g_session.core.gps : nullptr;
    bool redraw = false;
    if(g_no_time_notice &&
       (clock_cardputer_is_set() || millis() - g_no_time_since_ms >= NO_TIME_NOTICE_MS)) {
        g_no_time_notice = false;
        redraw = true;
    }
    if(!g_session.open || !g_session.core.running) {
        gps_cardputer_poll(gps);
        clock_cardputer_poll(gps);
        // Back was pressed: the session has stopped any recording and
        // finished.
        if(g_session.open) {
            end_session();
            redraw = true;
        }
        return redraw;
    }

    uint32_t due = tick_schedule_due(&g_ticks, millis());
    if(due <= 1) {
        gps_cardputer_poll(gps);
    }
    // After a pause, the GPS bytes and BMI270 FIFO frames that came in during
    // it are sliced across the caught-up ticks (tick_schedule.h), so each row
    // gets the position and motion of its own moment.
    int waiting = (gps && due > 1) ? gps_cardputer_waiting_bytes() : 0;
    for(uint32_t k = 1; k <= due; k++) {
        if(due > 1) gps_cardputer_parse_down_to(gps, tick_schedule_gps_bytes_left(waiting, due, k));
        motion_cardputer_drain_slice(due, k);
        uint32_t prev_ticks = g_session.core.pipeline.graph.ticks;
        if(session_core_tick(&g_session.core)) redraw = true;
        if(g_session.core.pipeline.graph.ticks != prev_ticks) {
            g_session.last_graph_tick_ms = millis();
        }
        tick_schedule_ran(&g_ticks);
    }
    tick_schedule_after_run(&g_ticks, due, millis());
    if(due > 0 && g_session.core.running && mode_has_graph(g_session.core.mode)) {
        redraw = true;
    }
    clock_cardputer_poll(gps);
    play_gps_ready_once(gps);
    return redraw;
}

bool session_cardputer_key(SessionKey key) {
    if(!g_session.open || !g_session.core.running) return false;
    // The decided clock rule: in a GPS mode, wait for GPS time before
    // recording, so the file name and start time are always right. The
    // core reads `recording` only on this thread, so no lock is needed.
    if(key == SessionKeyOk && has_gps(g_session.core.mode) && !g_session.core.recording.active &&
       !clock_cardputer_is_set()) {
        session_core_cue(&g_session.core, BioMapCueError);
        g_no_time_notice = true;
        g_no_time_since_ms = millis();
        return true;
    }
    bool was_recording = g_session.core.recording.active;
    bool redraw = session_core_key(&g_session.core, key);
    if(!was_recording && g_session.core.recording.active) {
        g_no_time_notice = false;
        // Starting took about half a second or more (bias check, file,
        // sound, settle). That wait isn't a stall: clear the motion FIFO
        // readings from that wait, and schedule row 0 one tick from now
        // rather than as a catch-up burst.
        motion_cardputer_reset_row();
        tick_schedule_restart(&g_ticks, millis());
    }
    return redraw;
}

bool session_cardputer_no_time_notice(void) {
    return g_no_time_notice;
}

bool session_cardputer_running(void) {
    return g_session.open && g_session.core.running;
}

// After Back: closes a recording that is still open and frees the modules.
static void end_session(void) {
    g_no_time_notice = false;
    // Last resort: in normal use Back has already closed the file.
    session_core_end(&g_session.core);

    session_cardputer_lock();
    SdLogger* logger = g_session.logger;
    GsrSensor* gsr = g_session.core.gsr;
    GpsUart* gps = g_session.core.gps;
    bool bt_active = g_session.bt_active;
    g_session.logger = nullptr;
    g_session.core.gsr = nullptr;
    g_session.core.gps = nullptr;
    g_session.bt_active = false;
    g_session.open = false;
    session_cardputer_unlock();

    if(bt_active) bt_cardputer_stop();
    if(logger) sd_cardputer_free(logger);
    if(gsr) gsr_cardputer_stop(gsr);
    if(gps) {
        gps_cardputer_stop(gps);
        gps_cardputer_sleep();
    }
}
