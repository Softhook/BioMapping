#include "sleep_cardputer.h"

#include <M5Cardputer.h>
#include <driver/gpio.h>
#include <driver/rtc_io.h>
#include <esp_attr.h>
#include <esp_rom_gpio.h>
#include <esp_sleep.h>
#include <soc/gpio_sig_map.h>

#include "backlight_cardputer.h"
#include "gps_cardputer.h"
#include "keys.h"
#include "motion_cardputer.h"
#include "speaker_cardputer.h"

static const gpio_num_t GPS_LINE_PIN  = GPIO_NUM_13;  // to the GPS's RX (gps_cardputer.cpp)
static const gpio_num_t BACKLIGHT_PIN = GPIO_NUM_38;
static const gpio_num_t IR_LED_PIN    = GPIO_NUM_44;  // load_test.cpp

// The SD card's select pin, as sd_cardputer.cpp has it from M5Unified.
// Kept through deep sleep (in the memory that stays powered) so start-up
// can let go of it before M5Unified has the pin list.
RTC_DATA_ATTR static int8_t g_sd_cs_held = -1;

// Takes the wire from whatever was driving it (the GPS serial port, the
// backlight's dimmer, the SD card's bus) and drives it at `level` itself,
// then holds it there through deep sleep. The serial line and the card's
// select line rest high and the backlight is already off, so the hand-over
// makes no blip.
static void hold_pin(gpio_num_t pin, int level) {
    gpio_set_level(pin, level);
    esp_rom_gpio_connect_out_signal(pin, SIG_GPIO_OUT_IDX, false, false);
    gpio_set_direction(pin, GPIO_MODE_OUTPUT);
    gpio_hold_en(pin);
}

void sleep_cardputer_release_pins(void) {
    gpio_deep_sleep_hold_dis();
    gpio_hold_dis(GPS_LINE_PIN);
    gpio_hold_dis(BACKLIGHT_PIN);
    gpio_hold_dis(IR_LED_PIN);
    if(g_sd_cs_held >= 0) gpio_hold_dis((gpio_num_t)g_sd_cs_held);
    g_sd_cs_held = -1;
    // Waiting for a key handed the two wake pins to the part of the chip
    // that stays awake; until they are handed back, the main processor
    // can't read them (ESP-IDF's sleep notes). Harmless if it hadn't.
    rtc_gpio_deinit(keys_int_pin());
    rtc_gpio_deinit(keys_g0_pin());
}

void sleep_cardputer_log_wake(void) {
    switch(esp_sleep_get_wakeup_cause()) {
    case ESP_SLEEP_WAKEUP_EXT1: {
        uint64_t pins = esp_sleep_get_ext1_wakeup_status();
        Serial.printf("[Sleep] Woke: %s\n", (pins & (1ULL << keys_g0_pin())) ? "G0" : "key");
        break;
    }
    case ESP_SLEEP_WAKEUP_TIMER: Serial.println("[Sleep] Woke: timer"); break;
    default: break;  // not a wake from deep sleep
    }
}

void sleep_cardputer_now(uint32_t wake_after_ms) {
    Serial.printf("[Sleep] Going to sleep (wake on a key%s)\n", wake_after_ms ? " or timer" : "");
    Serial.flush();

    speaker_cardputer_power_down();
    gps_cardputer_sleep();  // already asleep on the menu: does nothing then
    motion_cardputer_sleep();
    backlight_cardputer_off_for_sleep();
    keys_clear_for_sleep();

    hold_pin(GPS_LINE_PIN, 1);
    hold_pin(BACKLIGHT_PIN, 0);
    hold_pin(IR_LED_PIN, 0);
    int sd_cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    if(sd_cs >= 0) {
        hold_pin((gpio_num_t)sd_cs, 1);
        g_sd_cs_held = (int8_t)sd_cs;
    }
    gpio_deep_sleep_hold_en();

    // Either pin pulled low wakes it: the keyboard chip's (3.3k pull-up on
    // the board) or the G0 button's (pulled up here too, which needs the
    // part of the chip that looks after these pins to stay powered).
    gpio_num_t key_pin = keys_int_pin();
    gpio_num_t g0_pin = keys_g0_pin();
    esp_sleep_pd_config(ESP_PD_DOMAIN_RTC_PERIPH, ESP_PD_OPTION_ON);
    esp_sleep_enable_ext1_wakeup((1ULL << key_pin) | (1ULL << g0_pin), ESP_EXT1_WAKEUP_ANY_LOW);
    rtc_gpio_pulldown_dis(g0_pin);
    rtc_gpio_pullup_en(g0_pin);
    if(wake_after_ms) esp_sleep_enable_timer_wakeup((uint64_t)wake_after_ms * 1000ULL);
    Serial.flush();  // the lines logged while putting the parts to sleep
    esp_deep_sleep_start();
}
