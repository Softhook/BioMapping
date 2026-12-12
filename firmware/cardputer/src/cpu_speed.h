#pragma once

// Which processor speed (in MHz) the Cardputer should run at right now.
// Plain C, so the host tests can check the rule (tests/test_cardputer_rules.c).
//
// Both 80 MHz and 240 MHz keep the ESP32-S3's 80 MHz peripheral clock
// unchanged, so the GPS serial port, GSR and keyboard/motion I2C wires,
// SD card SPI, USB, Bluetooth and speaker clocks stay at their normal rates:
//   - 240 MHz during start-up (the animation and the battery view), while
//     Wi-Fi Files is open (faster downloads so the Wi-Fi radio goes off
//     sooner), while GSR Audio renders live 48 kHz soundscapes, and for the
//     1.2 s of each battery test on the menu (the test's dip thresholds were
//     measured at 240 MHz; at 80 MHz the dip is about 3 mV smaller);
//   - 80 MHz everywhere else: menus, Options, calibration, recordings
//     (GPS + GSR, GSR Only) and Live Stream, cutting the processor's own
//     power draw roughly in half on walks.

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CPU_MHZ_NORMAL 80u
#define CPU_MHZ_FAST   240u

static inline uint32_t cpu_speed_target_mhz(bool startup, bool wifi_files, bool gsr_audio,
                                            bool battery_test) {
    return (startup || wifi_files || gsr_audio || battery_test) ? CPU_MHZ_FAST : CPU_MHZ_NORMAL;
}

#ifdef __cplusplus
}
#endif
