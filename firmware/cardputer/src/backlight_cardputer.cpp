#include "backlight_cardputer.h"

#include <M5Cardputer.h>

#include "motion_cardputer.h"
#include "settings_cardputer.h"
#include "ui_theme.h"
#include "wifi_files_cardputer.h"

// The screen's own chip (ST7789V2) sleeps while face down, as well as the
// light going off. Its datasheet asks for 120 ms between a sleep and a wake
// command, and 5 ms after waking before it is sent anything else. The
// library doesn't wait, so backlight_cardputer_poll() does, without
// stopping the main loop: a chip that can't switch yet is tried again on
// the next pass, and the light only comes back 5 ms after the chip woke.
static const uint32_t CHIP_SWITCH_GAP_MS = 120;
static const uint32_t CHIP_WAKE_SETTLE_MS = 5;

static bool g_dark = false;  // light off and nothing drawn
static bool g_menu_off = false;  // the menu's screen timeout
static bool g_chip_asleep = false;
static uint32_t g_chip_switched_ms = 0;

void backlight_cardputer_apply(void) {
    uint8_t level = g_settings.backlight_on ? UI_BRIGHTNESS_ON : UI_BRIGHTNESS_DIM;
    if(wifi_files_active()) level = UI_BRIGHTNESS_ON;
    if(g_dark) level = 0;
    M5Cardputer.Display.setBrightness(level);
}

bool backlight_cardputer_poll(void) {
    static bool was_face_down = false;
    bool face_down = motion_cardputer_side() == OrientationFaceDown;
    // Turned face up: someone wants to see it, so the menu's timeout ends
    // too, as after a key.
    if(was_face_down && !face_down) g_menu_off = false;
    was_face_down = face_down;
    bool want_dark = face_down || g_menu_off;
    uint32_t now = millis();
    if(want_dark && !g_dark) {
        g_dark = true;
        backlight_cardputer_apply();
        Serial.println(face_down ? "[Screen] off: face down" : "[Screen] off: menu left alone");
    }
    // Only the chip itself: the light is backlight_cardputer_apply()'s job.
    if(want_dark != g_chip_asleep && now - g_chip_switched_ms >= CHIP_SWITCH_GAP_MS) {
        M5Cardputer.Display.getPanel()->setSleep(want_dark);
        g_chip_asleep = want_dark;
        g_chip_switched_ms = now;
    }
    if(!want_dark && g_dark && !g_chip_asleep && now - g_chip_switched_ms >= CHIP_WAKE_SETTLE_MS) {
        g_dark = false;
        backlight_cardputer_apply();
        Serial.println("[Screen] on");
        return true;
    }
    return false;
}

void backlight_cardputer_off_for_sleep(void) {
    g_dark = true;
    M5Cardputer.Display.setBrightness(0);
    M5Cardputer.Display.waitDisplay();
    if(g_chip_asleep) return;
    uint32_t since = millis() - g_chip_switched_ms;
    if(since < CHIP_SWITCH_GAP_MS) delay(CHIP_SWITCH_GAP_MS - since);
    M5Cardputer.Display.getPanel()->setSleep(true);
    g_chip_asleep = true;
    g_chip_switched_ms = millis();
}

bool backlight_cardputer_dark(void) {
    return g_dark;
}

bool backlight_cardputer_transitioning(void) {
    bool want_dark = (motion_cardputer_side() == OrientationFaceDown) || g_menu_off;
    return want_dark != g_dark || want_dark != g_chip_asleep;
}

void backlight_cardputer_set_menu_off(bool off) {
    g_menu_off = off;
}

bool backlight_cardputer_menu_off(void) {
    return g_menu_off;
}
