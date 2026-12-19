#include "session_cardputer.h"

#include <M5Cardputer.h>

#include "armed_start.h"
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

// Enter arms a GPS recording, and the GPS being ready starts it
// (armed_start.h).
static ArmedStart g_start = {};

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

// Set while session_cardputer_close_quietly() closes the session.
static bool g_quiet = false;

static void plat_cue(void* ctx, BioMapCue cue) {
    (void)ctx;
    if(g_quiet) return;
    cues_cardputer_play(g_session.core.settings.sound_enabled, cue);
}

static void plat_log(void* ctx, SessionLogLevel level, const char* line) {
    (void)ctx;
    static const char* const LEVEL[] = {"", " warning:", " error:"};
    Serial.printf("[Session]%s %s\n", LEVEL[level], line);
}

// UK time, set from GPS (clock_cardputer.cpp). Before GPS time it is 1970,
// and the session treats the time as not set (year before 2020): the
// header's start time is 0 and the file name says "nodate". In GPS+GSR mode
// a recording can't start until then (gps_ready()).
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
    return all ? sd_cardputer_last_save(g_session.logger) : sd_logger_batch_flush(g_session.logger);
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
    // DeviceName is the same on every Cardputer; this tells them apart.
    cfg.hardware_address = device_cardputer_hardware_address();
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
    g_start = {};
    settings_cardputer_load_missing();  // the calibration, above all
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

// One of the six buttons, or the GPS being ready on an armed recording, to the
// shared session.
// A recording is about to start: on a low battery the warning sound plays
// first. Heard even face down: an armed start, or a second walk in the same
// visit, never passes the menu's Battery low question.
static void warn_if_battery_low(void) {
    if(!battery_cardputer_low_for_recording()) return;
    Serial.println("[Session] battery low");
    session_core_cue(&g_session.core, BioMapCueBatteryLow);
    // Kept apart from the start sound; the speaker goes quiet before the
    // bias check.
    if(g_session.core.settings.sound_enabled) delay(GSR_TONE_SETTLE_MS);
}

static bool core_key(SessionKey key) {
    bool was_recording = g_session.core.recording.active;
    if(key == SessionKeyOk && !was_recording && session_mode_records(g_session.core.mode)) {
        warn_if_battery_low();
    }
    bool redraw = session_core_key(&g_session.core, key);
    if(!was_recording && g_session.core.recording.active) {
        // Starting took about half a second or more (bias check, file,
        // sound, settle). That wait isn't a stall: clear the motion FIFO
        // readings from that wait, and schedule row 0 one tick from now
        // rather than as a catch-up burst.
        motion_cardputer_reset_row();
        tick_schedule_restart(&g_ticks, millis());
    }
    return redraw;
}

// A GPS recording can start: the clock is set, so the file name and start
// time are right, and there is a position that has settled (armed_start.h).
static bool gps_ready(const GpsUart* gps) {
    bool locked = false;
    float hacc_m = GPS_UNKNOWN_DOP;
    if(gps && clock_cardputer_is_set()) {
        GpsStatus st = gps_uart_get_status(gps);
        locked = gps_status_has_fix(&st) && !isnan(st.latitude) && !isnan(st.longitude);
        hacc_m = st.hacc;
    }
    return armed_start_gps_ready(&g_start, locked, hacc_m, millis());
}

// Plays the GPS ready fanfare when it is due, and starts an armed recording
// after it. Returns true when the screen should be redrawn. Lock not held:
// the fanfare blocks for about half a second, which the tick catch-up (or
// core_key(), once recording) covers.
static bool start_poll(const GpsUart* gps) {
    if(!has_gps(g_session.core.mode)) return false;
    // Asked every pass, to time how long the GPS has been locked on.
    bool ready = gps_ready(gps);
    ArmedStartEvent event = armed_start_poll(&g_start, ready, g_session.core.recording.active);
    if(event == ArmedStartNothing) return false;
    Serial.println("[Session] GPS ready");
    session_core_cue(&g_session.core, BioMapCueGpsReady);
    if(event == ArmedStartFanfareAndRecord) {
        // A recording opens with a bias check: let the speaker go quiet
        // first. It also keeps the fanfare and the start sound apart.
        if(g_session.core.settings.sound_enabled) delay(GSR_TONE_SETTLE_MS);
        core_key(SessionKeyOk);
    }
    return true;
}

bool session_cardputer_poll(void) {
    // GPS parsing happens without the session lock: a GPS reconfigure
    // waits for seconds.
    GpsUart* gps = g_session.open ? g_session.core.gps : nullptr;
    bool redraw = false;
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
    if(start_poll(gps)) redraw = true;
    return redraw;
}

bool session_cardputer_key(SessionKey key) {
    if(!g_session.open || !g_session.core.running) return false;
    // The core reads `recording` only on this thread, so no lock is needed.
    if(key == SessionKeyOk && has_gps(g_session.core.mode) && !g_session.core.recording.active) {
        switch(armed_start_enter(&g_start, gps_ready(g_session.core.gps))) {
        case ArmedStartArmed:
            Serial.println("[Session] armed: recording starts when the GPS is ready");
            session_core_cue(&g_session.core, BioMapCueToggleOn);
            return true;
        case ArmedStartCancelled:
            Serial.println("[Session] armed recording cancelled");
            session_core_cue(&g_session.core, BioMapCueToggleOff);
            return true;
        case ArmedStartNow:
            break;
        }
    }
    return core_key(key);
}

bool session_cardputer_armed(void) {
    return g_start.armed;
}

void session_cardputer_close_quietly(void) {
    if(!session_cardputer_running()) return;
    g_quiet = true;
    session_cardputer_key(SessionKeyBack);
    session_cardputer_poll();
    g_quiet = false;
}

bool session_cardputer_running(void) {
    return g_session.open && g_session.core.running;
}

// After Back: closes a recording that is still open and frees the modules.
static void end_session(void) {
    g_start = {};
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
