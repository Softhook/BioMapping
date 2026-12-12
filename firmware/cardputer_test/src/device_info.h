#pragma once

// Facts about this Cardputer and this run, filled in by main.cpp.

#include <esp_system.h>
#include <stdint.h>

#include "device_name.h"

#ifndef TEST_GIT_REV
#define TEST_GIT_REV "unknown"
#endif

#define TEST_FIRMWARE "device-test 1.0 (" TEST_GIT_REV ")"

// This program's flash settings, apart from the main firmware's.
#define DEVTEST_NVS "devtest"
// Set while the battery step waits with USB unplugged; still set at the next
// start means the Cardputer turned off when it lost USB.
#define BATTERY_MARK "batt_unplug"

struct DeviceInfo {
    char     name[DEVICE_NAME_MAX] = "";  // "scary-cozy": the main firmware's Wi-Fi name
    uint32_t boot_count = 0;       // starts of this program, kept in flash
    esp_reset_reason_t reset_reason = ESP_RST_UNKNOWN;
    int      batt_mv = 0;          // updated once a second
    uint32_t key_presses = 0;      // since the last R on the live screen
    bool     battery_died = false; // the last run turned off when USB was unplugged in the battery step
};

extern DeviceInfo dev;

const char* reset_text(esp_reset_reason_t r);

// A crash, a watchdog or a brownout (the power dipped).
bool reset_is_bad(esp_reset_reason_t r);
