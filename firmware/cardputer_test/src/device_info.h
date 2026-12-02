#pragma once

// Facts about this Cardputer and this run, filled in by main.cpp.

#include <esp_system.h>
#include <stdint.h>

#ifndef TEST_GIT_REV
#define TEST_GIT_REV "unknown"
#endif

#define TEST_FIRMWARE "device-test 1.0 (" TEST_GIT_REV ")"

struct DeviceInfo {
    char     name[20] = "";        // "BioMapping-3E5C": the main firmware's Wi-Fi name
    uint32_t boot_count = 0;       // starts of this program, kept in flash
    esp_reset_reason_t reset_reason = ESP_RST_UNKNOWN;
    int      batt_mv = 0;          // updated once a second
    uint32_t key_presses = 0;      // since the last R on the live screen
};

extern DeviceInfo dev;

const char* reset_text(esp_reset_reason_t r);

// A crash, a watchdog or a brownout (the power dipped).
bool reset_is_bad(esp_reset_reason_t r);
