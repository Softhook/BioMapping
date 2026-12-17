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

// This one Cardputer's own name, such as "scary-cozy" (core/device_name.h):
// the main menu's heading and the Wi-Fi Files hotspot's name. Made from the
// factory address, the one in each recording's "# HardwareAddress" line, so
// a recording tells which Cardputer made it.
const char* device_cardputer_own_name(void);

// The chip's own MAC address, burned in at the factory (the one the flashing
// tool prints as "MAC:"), or NULL if it can't be read.
const char* device_cardputer_hardware_address(void);
