#include "cpu_cardputer.h"

#include <M5Cardputer.h>

#include "cpu_speed.h"
#include "gsr_audio_cardputer.h"
#include "wifi_files_cardputer.h"

// Start-up runs at the board's 240 MHz until the first cpu_cardputer_apply().
static bool g_started = false;
static bool g_battery_test = false;

static void set_mhz(uint32_t mhz, bool quiet = false) {
    if(getCpuFrequencyMhz() == mhz) return;
    M5Cardputer.Display.waitDisplay();
    if(!setCpuFrequencyMhz(mhz)) {
        Serial.printf("[CPU] warning: could not set %lu MHz (still %lu MHz)\n",
                      (unsigned long)mhz, (unsigned long)getCpuFrequencyMhz());
        return;
    }
    if(!quiet) Serial.printf("[CPU] %lu MHz\n", (unsigned long)getCpuFrequencyMhz());
}

static uint32_t target_mhz(void) {
    return cpu_speed_target_mhz(!g_started, wifi_files_active(), gsr_audio_cardputer_active(),
                                g_battery_test);
}

void cpu_cardputer_set_fast(void) {
    set_mhz(CPU_MHZ_FAST);
}

void cpu_cardputer_apply(void) {
    g_started = true;
    set_mhz(target_mhz());
}

void cpu_cardputer_battery_test(bool on) {
    g_battery_test = on;
    set_mhz(target_mhz(), true);
}
