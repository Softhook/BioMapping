#pragma once

// Cardputer settings and GSR calibration, kept in /sd/biomapping/ on the
// built-in SD card (biomap.settings and biomap.cal). The record formats,
// magic numbers, versions, checksums and bounds checks are shared with the
// Flipper in core/biomap_format.h; how the files survive a card that fails is
// in settings_store.h.
//
// Everything here runs on the main loop.

#include <string.h>

#include "biomap_config.h"
#include "biomap_format.h"

struct CardputerSettings {
    bool        zoom_enabled = true;
    bool        backlight_on = true;   // true = bright (128), false = dim (24)
    bool        sound_enabled = true;
    GpsNavModel nav_model = GpsNavModelPedestrian;
    bool        super_s = true;
    bool        debug_fields_enabled = false;

    bool     cal_active = false;
    float    cal_gain = 1.0f;
    float    cal_zero_counts = 0.0f;
    uint32_t cal_timestamp = 0;
    float    cal_r_squared = 0.0f;
    float    cal_noise_std_dev[CAL_POINTS] = {0.0f, 0.0f, 0.0f};

    void set_calibration(float gain, float zero_counts, uint32_t timestamp,
                         float r_squared, const float noise_std_dev[CAL_POINTS]) {
        cal_active = true;
        cal_gain = gain;
        cal_zero_counts = zero_counts;
        cal_timestamp = timestamp;
        cal_r_squared = r_squared;
        memcpy(cal_noise_std_dev, noise_std_dev, sizeof(cal_noise_std_dev));
    }

    void clear_calibration(void) {
        cal_active = false;
        cal_gain = 1.0f;
        cal_zero_counts = 0.0f;
        cal_timestamp = 0;
        cal_r_squared = 0.0f;
        memset(cal_noise_std_dev, 0, sizeof(cal_noise_std_dev));
    }
};

extern CardputerSettings g_settings;

// At start-up: the defaults above, then whatever the card holds.
void settings_cardputer_load(void);

// Reads what the card couldn't give earlier (it was slow to start, or a read
// failed); does nothing once everything has been read. Called wherever the
// settings or the calibration are about to matter. Not during a recording.
void settings_cardputer_load_missing(void);

// Prints the settings in use as one "[Settings] In use:" line. Called once
// the start-up animation is over: the lines printed while loading go out
// before a computer has the USB port open again, so the test tool
// (tools/hw_test.py) reads this one.
void settings_cardputer_log_in_use(void);

// Saves g_settings (Options items). If the card's settings haven't been read
// yet, reads them first, so g_settings can change.
bool settings_cardputer_save(void);

// Saves a new GSR calibration and starts using it. False, with the old one
// still in use, if the card didn't take it.
bool settings_cardputer_save_cal(float gain, float zero_counts, float r_squared,
                                 const float noise_std_dev[CAL_POINTS]);

// Deletes the calibration and goes back to the default (1.0 / 0.0). False,
// with it still in use, if the card didn't let go of it.
bool settings_cardputer_reset_cal(void);
