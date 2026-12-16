#include "settings_cardputer.h"

#include <M5Cardputer.h>

#include "backlight_cardputer.h"
#include "clock_cardputer.h"
#include "sd_cardputer.h"
#include "settings_store.h"

CardputerSettings g_settings;

// What is written when, and what happens when the card fails, is decided in
// settings_store.c.
static SettingsStore g_store;

static void log_line(const char* line) {
    Serial.printf("[Settings] %s\n", line);
}

static BioMapSettings record_in_use(void) {
    return biomap_settings_make(
        g_settings.zoom_enabled, g_settings.backlight_on, g_settings.sound_enabled,
        g_settings.nav_model, g_settings.super_s, g_settings.debug_fields_enabled);
}

static void use_record(const BioMapSettings& s) {
    bool backlight_changed = g_settings.backlight_on != s.backlight_on;
    g_settings.zoom_enabled         = s.zoom_enabled;
    g_settings.backlight_on         = s.backlight_on;
    g_settings.sound_enabled        = s.sound_enabled;
    g_settings.nav_model            = (GpsNavModel)s.nav_model;
    g_settings.super_s              = s.super_s;
    g_settings.debug_fields_enabled = s.debug_fields_enabled;
    if(backlight_changed) backlight_cardputer_apply();
}

void settings_cardputer_log_in_use(void) {
    const CardputerSettings& s = g_settings;
    Serial.printf("[Settings] In use: zoom=%d backlight=%d sound=%d nav=%lu super_s=%d debug=%d cal=%d\n",
                  s.zoom_enabled, s.backlight_on, s.sound_enabled, (unsigned long)s.nav_model,
                  s.super_s, s.debug_fields_enabled, s.cal_active);
}

void settings_cardputer_load(void) {
    g_settings = CardputerSettings{};
    BioMapSettings defaults = record_in_use();
    settings_store_init(&g_store, SD_BIOMAP_DIR, &defaults, log_line);
    settings_cardputer_load_missing();
}

void settings_cardputer_load_missing(void) {
    if(g_store.settings_known && g_store.cal_known) return;
    if(!sd_card_mount()) return;

    BioMapSettings s = record_in_use();
    if(settings_store_load(&g_store, &s) == SettingsStoreRead) {
        use_record(s);
        Serial.printf("[Settings] Loaded settings: zoom=%d backlight=%d sound=%d nav=%lu super_s=%d debug=%d\n",
                      s.zoom_enabled, s.backlight_on, s.sound_enabled,
                      (unsigned long)s.nav_model, s.super_s, s.debug_fields_enabled);
    }
    BioMapCalibration cal;
    if(settings_store_load_cal(&g_store, &cal) == SettingsStoreRead) {
        g_settings.set_calibration(cal.gain, cal.zero_counts, cal.timestamp,
                                   cal.r_squared, cal.noise_std_dev);
        Serial.printf("[Settings] Loaded calibration v%lu: gain=%.4f zero=%.1f r2=%.4f time=%lu\n",
                      (unsigned long)cal.version, (double)cal.gain, (double)cal.zero_counts,
                      (double)cal.r_squared, (unsigned long)cal.timestamp);
    }
}

bool settings_cardputer_save(void) {
    if(!sd_card_mount()) return false;
    BioMapSettings s = record_in_use();
    bool ok = settings_store_save(&g_store, &s);
    use_record(s);  // it may have read the others from the card first
    return ok;
}

bool settings_cardputer_save_cal(float gain, float zero_counts, float r_squared,
                                 const float noise_std_dev[CAL_POINTS]) {
    if(!sd_card_mount()) return false;
    uint32_t timestamp = clock_cardputer_epoch_now();
    BioMapCalibration cal =
        biomap_calibration_make(gain, zero_counts, timestamp, r_squared, noise_std_dev);
    if(!settings_store_save_cal(&g_store, &cal)) return false;
    g_settings.set_calibration(gain, zero_counts, timestamp, r_squared, noise_std_dev);
    Serial.printf("[Settings] Saved calibration v%d: gain=%.4f zero=%.1f r2=%.4f time=%lu\n",
                  BIOMAP_CAL_VERSION, (double)gain, (double)zero_counts,
                  (double)r_squared, (unsigned long)timestamp);
    return true;
}

bool settings_cardputer_reset_cal(void) {
    if(!sd_card_mount() || !settings_store_delete_cal(&g_store)) return false;
    g_settings.clear_calibration();
    Serial.println("[Settings] Reset calibration to default");
    return true;
}
