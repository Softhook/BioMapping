#include "large_ui_cardputer.h"

#include <Arduino.h>
#include <Preferences.h>

static const char* const NVS_SPACE = "ui";
static const char* const NVS_LARGE = "large";

static bool g_large = false;

static void log_setting(void) {
    Serial.printf("[UI] Large Interface %s\n", g_large ? "on" : "off");
}

void large_ui_begin(void) {
    Preferences prefs;
    // Opened for writing even here: opening a space that doesn't exist yet
    // read-only fails with an error in the log.
    if(prefs.begin(NVS_SPACE, false)) {
        g_large = prefs.getBool(NVS_LARGE, false);
        prefs.end();
    }
    log_setting();
}

bool large_ui_on(void) {
    return g_large;
}

void large_ui_set(bool on) {
    g_large = on;
    Preferences prefs;
    if(prefs.begin(NVS_SPACE, false)) {
        prefs.putBool(NVS_LARGE, on);
        prefs.end();
    }
    log_setting();
}
