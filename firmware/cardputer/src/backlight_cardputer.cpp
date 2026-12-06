#include "backlight_cardputer.h"

#include <M5Cardputer.h>

#include "motion_cardputer.h"
#include "settings_cardputer.h"
#include "ui_theme.h"
#include "wifi_files_cardputer.h"

static bool g_dark = false;

void backlight_cardputer_apply(void) {
    uint8_t level = g_settings.backlight_on ? UI_BRIGHTNESS_ON : UI_BRIGHTNESS_DIM;
    if(wifi_files_active()) level = UI_BRIGHTNESS_ON;
    if(g_dark) level = 0;
    M5Cardputer.Display.setBrightness(level);
}

bool backlight_cardputer_poll(void) {
    bool dark = motion_cardputer_side() == OrientationFaceDown;
    if(dark == g_dark) return false;
    g_dark = dark;
    backlight_cardputer_apply();
    Serial.println(dark ? "[Screen] off: face down" : "[Screen] on");
    return !dark;
}

bool backlight_cardputer_dark(void) {
    return g_dark;
}
