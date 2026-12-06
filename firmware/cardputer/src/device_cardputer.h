#pragma once

// What the Cardputer calls itself: the "# DeviceName" and "# Firmware"
// lines of every recording, its Bluetooth name, and the foot of the Wi-Fi
// Files page.

#include "biomap_config.h"  // BIOMAP_FIRMWARE_TEXT

#define CARDPUTER_DEVICE_NAME "Cardputer"

// Device, version and build. CARDPUTER_FIRMWARE_VERSION is
// custom_firmware_version in platformio.ini, passed in by build_info.py.
#define CARDPUTER_FIRMWARE_TEXT \
    BIOMAP_FIRMWARE_TEXT(CARDPUTER_DEVICE_NAME, CARDPUTER_FIRMWARE_VERSION)
