#include "status_log_cardputer.h"

#include <M5Cardputer.h>
#include <math.h>

#include "battery_cardputer.h"
#include "bt_cardputer.h"
#include "clock_cardputer.h"
#include "gps_cardputer.h"
#include "gsr_audio_cardputer.h"
#include "motion_cardputer.h"
#include "sd_cardputer.h"
#include "session_cardputer.h"
#include "speaker_cardputer.h"
#include "wifi_files_cardputer.h"

void status_log_cardputer_print(uint32_t key_count) {
    session_cardputer_lock();
    const SessionCore& s = g_session.core;
    bool open = g_session.open && s.running;
    bool recording = open && s.recording.active;
    bool bt_active = open && g_session.bt_active;
    float ns = open ? s.pipeline.display.filtered_ns : 0.0f;
    if(open && s.mode == BioMapModeLiveStream && s.gsr) {
        ns = gsr_sensor_get_raw(s.gsr);
    }
    float hz = 0.0f, dup_pct = 0.0f, ok_pct = 0.0f;
    uint32_t i2c_peak_ms = 0;
    const GsrSensor* session_gsr = open ? s.gsr : nullptr;
    const GsrSensor* active_gsr = session_gsr ? session_gsr : gsr_audio_cardputer_sensor();
    if(!session_gsr && active_gsr) {
        ns = gsr_sensor_get_raw(active_gsr);
    }
    if(active_gsr) {
        hz = gsr_sensor_get_worker_hz(active_gsr);
        dup_pct = gsr_sensor_get_duplicate_rate(active_gsr);
        ok_pct = gsr_sensor_get_success_rate(active_gsr);
        i2c_peak_ms = gsr_sensor_get_i2c_peak_ms(active_gsr);
    }
    uint32_t flush_peak_ms = 0, flush_fails = 0;
    if(g_session.logger) {
        flush_peak_ms = sd_cardputer_write_peak_ms();
        flush_fails = sd_logger_get_flush_fail_count(g_session.logger);
    }
    GpsUart* gps = open ? s.gps : nullptr;
    session_cardputer_unlock();

    Serial.printf("t=%lu rec=%d cpu=%lu ns=%.2f hz=%.0f dup=%.1f ok=%.1f i2c_peak=%lu sd_peak=%lu "
                  "fails=%lu keys=%lu",
                  (unsigned long)(millis() / 1000), recording,
                  (unsigned long)getCpuFrequencyMhz(), ns, hz, dup_pct, ok_pct,
                  (unsigned long)i2c_peak_ms, (unsigned long)flush_peak_ms,
                  (unsigned long)flush_fails, (unsigned long)key_count);
    if(gps) {
        GpsStatus st = gps_uart_get_status(gps);
        bool fix = gps_status_has_fix(&st);
        uint32_t lost = gps_uart_get_rx_drop_count(gps);
        uint32_t full = gps_cardputer_buffer_full_count(gps);
        Serial.printf(" gps_fix=%d sats=%d hacc=%.1f lat=%.6f lon=%.6f gps_lost=%lu gps_full=%lu",
                      fix, st.satellites_tracked, st.hacc, st.latitude, st.longitude,
                      (unsigned long)lost, (unsigned long)full);
    }
    if(bt_active) {
        Serial.printf(" ble=%d ble_drop=%lu ble_peak=%lu",
                      (int)bt_cardputer_get_link(),
                      (unsigned long)bt_cardputer_get_drop_count(),
                      (unsigned long)bt_cardputer_get_tx_peak_ms());
    }
    if(wifi_files_active()) {
        Serial.printf(" wifi=1 wifi_clients=%d", wifi_files_client_count());
    }
    if(gsr_audio_cardputer_active()) {
        Serial.printf(" audio=1 speaker=%d", speaker_cardputer_audible());
    }
    if(clock_cardputer_is_set()) {
        SessionDateTime now;
        clock_cardputer_now(&now);
        Serial.printf(" time=%04u-%02u-%02u_%02u:%02u:%02u", now.year, now.month, now.day,
                      now.hour, now.minute, now.second);
    }
    if(motion_cardputer_ok()) {
        Serial.printf(" motion_hz=%lu face=%s", (unsigned long)motion_cardputer_rate(),
                      orientation_side_name(motion_cardputer_side()));
    }
    // The last answer and level from the battery tests on the menu.
    Serial.printf(" batt=%s", battery_cardputer_state_name());
    float batt_mv = battery_cardputer_level_mv();
    if(!isnan(batt_mv)) Serial.printf(" batt_mv=%.0f", (double)batt_mv);
    Serial.println();
}
