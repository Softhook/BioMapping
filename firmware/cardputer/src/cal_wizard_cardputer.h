#pragma once

// The GSR Calibration wizard screen on the Cardputer (Options > GSR
// Calibration > Start Wizard). The four steps themselves are shared with
// the Flipper in core/cal_wizard.c; this file starts and stops the GSR
// sensor, ticks the wizard ten times a second from the main loop without
// blocking it, saves the result, and draws each step at 240 × 135.

#include <M5Cardputer.h>

#include "biomap_session.h"  // SessionKey

// What a key did to the wizard.
enum class CalWizardKey {
    Ignored,    // not a key the wizard uses here: nothing to redraw
    Handled,    // the wizard is still open
    Done,       // saved (or the save failed): back to Options
    Cancelled,  // left without saving: back to the calibration menu
};

// Puts the GPS to sleep, starts the GSR sensor and opens the wizard at
// step 1.
void cal_wizard_cardputer_open(void);

// Enter or Esc. On Done or Cancelled the GSR sensor has been stopped.
CalWizardKey cal_wizard_cardputer_key(SessionKey key);

// Call every pass of the main loop while the wizard is open. Returns true
// when the screen should be redrawn.
bool cal_wizard_cardputer_poll(void);

void cal_wizard_cardputer_draw(M5Canvas& canvas);
