#pragma once

// The battery indicator a user sees: a small one at the top right of the
// header, always there, and a big one shown for a few seconds at start-up to
// say whether the Cardputer is ready, charging or needs something done.
// Only drawing lives here, and which picture goes with which answer;
// battery_rules.h finds the answer. The main firmware (battery_cardputer.cpp)
// and the battery logger (../../cardputer_battery) both use these pictures;
// the grey is the main firmware's UI_COL_MUTED (ui_theme.h), repeated here
// so the logger needs none of its other files.

#include <M5Cardputer.h>
#include <stdint.h>

#include "battery_rules.h"

enum BatteryShow {
    BATT_SHOW_CHECKING,  // the first few seconds: grey outline
    BATT_SHOW_BATTERY,   // running on its battery: filled to its level
    BATT_SHOW_LOW,       // on its battery and low: red
    BATT_SHOW_CHARGING,  // plugged in and charging: filling up, over and over
    BATT_SHOW_FULL,      // plugged in, charging finished: full and green
    BATT_SHOW_TURN_ON,   // plugged in, but the switch is off: red cross
};

// The picture for an answer. low: on battery and low (BatteryRules.low).
// "Full, or the switch off" shows as full: it is only said when the battery
// was last seen nearly full (or not seen), so little is lost if the switch
// was really off, and it never asks for a switch that is already on to be
// flipped.
BatteryShow battery_show_for(BatteryVerdict verdict, bool low);
// The indicator at the right of a header bar whose middle is at y_mid: the
// icon, with a percentage or a word to its left. pct is 0-100, or -1 if not
// known yet. Returns the x where its text starts.
int battery_icon_header(M5Canvas& c, BatteryShow show, int pct, int y_mid, uint32_t now_ms);

// The start-up view: a big icon in the middle and what it means underneath.
void battery_icon_flash(M5Canvas& c, BatteryShow show, int pct, uint32_t now_ms);

// What it means, in a few words ("Charging", "Not charging"), and a second
// line saying what to do. line_out gets the second line; pct fills in a
// percentage where one is shown.
const char* battery_show_title(BatteryShow show);
void battery_show_line(BatteryShow show, int pct, char* line_out, size_t line_size);
uint16_t battery_show_colour(BatteryShow show);

// True while the picture moves, so the screen needs redrawing every
// BATTERY_ICON_FRAME_MS.
bool battery_show_animates(BatteryShow show);
static const uint32_t BATTERY_ICON_FRAME_MS = 400;
