#pragma once

// The GSR Resistor Test's screen (Options > GSR Calibration > Resistor Test).
// The steps, the checks and the file are in resistor_test.c; this file reads
// the sensor ten times a second from the main loop, collects the details of
// this Cardputer for the top of the file, and draws each step.

#include <M5Cardputer.h>

#include "biomap_session.h"  // SessionKey

// What a key did.
enum class ResistorTestScreenKey {
    Ignored,
    Handled,
    Closed,  // back to the calibration menu; the GSR sensor has been stopped
};

// Reads the GPS module's ID (a few seconds the first time), puts it to sleep
// and starts the GSR sensor. Without a sensor or a card the screen says so.
void resistor_test_cardputer_open(void);

// Enter, Esc, Left and Right.
ResistorTestScreenKey resistor_test_cardputer_key(SessionKey key);

// Call every pass of the main loop while the test is open. Returns true when
// the screen should be redrawn.
bool resistor_test_cardputer_poll(void);

void resistor_test_cardputer_draw(M5Canvas& canvas);
