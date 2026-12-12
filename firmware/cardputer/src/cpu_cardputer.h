#pragma once

// The processor's clock speed (80 MHz or 240 MHz; see cpu_speed.h), decided
// in one place and changed only on the main loop between modes, when no SD
// write, GPS command, GSR read or menu tone is running:
//   - start-up runs at the board's default 240 MHz until the start-up
//     animation and battery view finish, then drops to 80 MHz via
//     cpu_cardputer_apply();
//   - Wi-Fi Files and GSR Audio raise it to 240 MHz before starting their
//     background work (cpu_cardputer_set_fast()), and cpu_cardputer_apply()
//     drops it back to 80 MHz after they stop (or if starting failed);
//   - each battery test on the menu runs at 240 MHz
//     (cpu_cardputer_battery_test()).

// Raises the processor to 240 MHz before opening a fast mode (Wi-Fi Files or
// GSR Audio), while all sensors, radios and sounds are quiet.
void cpu_cardputer_set_fast(void);

// Sets the speed that matches what is active now (240 MHz if Wi-Fi Files or
// GSR Audio is running, 80 MHz otherwise). Call at the end of start-up, after
// a fast mode stops, or if starting a fast mode failed.
void cpu_cardputer_apply(void);

// 240 MHz for a battery test (on = true), then back to the speed for what is
// active (on = false). Prints nothing: a test runs every 10 s on the menu.
void cpu_cardputer_battery_test(bool on);
