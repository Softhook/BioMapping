#pragma once

// Options > Large Interface: the main menu, Options, the GSR Calibration
// menu and the "Battery low" question show one item at a time in big text
// (menu_cardputer.cpp), for anyone who finds the normal lists hard to read.
// Every item is still there; only the drawing changes. The recording
// screens are not changed.
//
// It belongs to this Cardputer, not to the SD card, so it is kept in the
// chip's own memory (like Screen Timeout) and survives power-offs and
// flashing.

// Reads the setting at start-up and logs it ("[UI] Large Interface on").
void large_ui_begin(void);

bool large_ui_on(void);

// Changes the setting, saves it and logs it.
void large_ui_set(bool on);
