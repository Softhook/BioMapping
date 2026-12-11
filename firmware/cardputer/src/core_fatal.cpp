// core_fatal() for the Cardputer: see core/core_check.h.
//
// The shared code calls this when one of its rules is broken (a NULL
// pointer, memory running out). Like the Flipper's crash screen, it shows
// the message and stops. It writes straight to the display, not through a
// sprite, so it works even when memory has run out.

#include <M5Cardputer.h>

#include "core_check.h"
#include "ui_theme.h"

void core_fatal(const char* msg) {
    Serial.printf("core_fatal: %s\n", msg);
    Serial.flush();
    auto& d = M5Cardputer.Display;
    // Light the screen even if the Cardputer was face down when this happened.
    // Face down, the screen's chip is asleep too (backlight_cardputer.cpp).
    // Waking it is safe if it is awake; if it has only just gone to sleep it
    // needs 120 ms before it can wake, and 5 ms after.
    delay(120);
    d.wakeup();
    delay(5);
    d.setBrightness(UI_BRIGHTNESS_ON);
    d.fillScreen(TFT_RED);
    d.setTextColor(TFT_WHITE, TFT_RED);
    d.setFont(&fonts::Font2);
    d.setCursor(4, 4);
    d.println("BioMapping stopped:");
    d.println(msg);
    d.println();
    d.println("Restart the Cardputer.");
    for(;;) delay(1000);
}
