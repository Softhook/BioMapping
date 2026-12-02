#pragma once

// The step-by-step test: one part of the Cardputer or the Bio Mapping board
// at a time, each ending in pass, fail or skipped, then a results screen.
// The results also go to the USB serial port and to the SD card
// (/biomapping/test_NNNN.csv), so the Wi-Fi Files page can fetch them.

// Starts again from the first step.
void test_start(void);

// Every loop pass, with the key pressed (K_NONE if none). from_serial: the
// key came from the serial port, not the keyboard. Returns true when the
// person leaves the results screen.
bool test_run(int key, bool from_serial);

// Once a second, after gsr_second() and gps_second().
void test_second(void);
