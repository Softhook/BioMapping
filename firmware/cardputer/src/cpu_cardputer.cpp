#include "cpu_cardputer.h"

#include <M5Cardputer.h>

#include "cpu_speed.h"
#include "gsr_audio_cardputer.h"
#include "wifi_files_cardputer.h"

static void set_mhz(uint32_t mhz) {
    if(getCpuFrequencyMhz() == mhz) return;
    M5Cardputer.Display.waitDisplay();
    if(!setCpuFrequencyMhz(mhz)) {
        Serial.printf("[CPU] warning: could not set %lu MHz (still %lu MHz)\n",
                      (unsigned long)mhz, (unsigned long)getCpuFrequencyMhz());
        return;
    }
    Serial.printf("[CPU] %lu MHz\n", (unsigned long)getCpuFrequencyMhz());
}

void cpu_cardputer_set_fast(void) {
    set_mhz(cpu_speed_target_mhz(false, true, false));
}

void cpu_cardputer_apply(void) {
    set_mhz(cpu_speed_target_mhz(false, wifi_files_active(), gsr_audio_cardputer_active()));
}
