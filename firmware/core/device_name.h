#pragma once

// A Cardputer's name, such as "scary-cozy": two words from the EFF short word
// list (eff_short_wordlist.h), picked from the chip's factory MAC address, so
// the same Cardputer always gets the same name. It is the main
// menu's heading, the Wi-Fi Files hotspot's name and the name the device test
// writes in its report. Plain C, host-tested in
// firmware/tests/test_cardputer_rules.c.
//
// Every word in the list can be used, so there are 1296 x 1296 (about 1.7
// million) names: among 20 Cardputers the chance two share one is about 1 in
// 8800. One word, "yo-yo", has its own dash, so "yo-yo-scary" is a name too.
//
// The name is worked out afresh at every start-up and never stored, so
// changing the word list or the shuffle in device_name.c renames every
// Cardputer.

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// The longest name with its NUL: 5 letters + "-" + 5 letters.
#define DEVICE_NAME_MAX 12

// Writes the name for the 6-byte factory MAC address (esp_efuse_mac_get_default(),
// the address in a recording's "# HardwareAddress" line). A NULL address
// counts as all zeros. Always NUL-terminated; cut short if `out_sz` is
// below DEVICE_NAME_MAX.
void device_name_format(const uint8_t mac[6], char* out, size_t out_sz);

#ifdef __cplusplus
}
#endif
