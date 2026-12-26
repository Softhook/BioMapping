// Host test for the battery readings (cardputer/src/load_test.cpp, unchanged):
// they work outside a recording, and during one the battery is never read and
// the test's load never comes on.

#include <Arduino.h>
#include <driver/gpio.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "cardputer/src/load_test.h"
#include "cardputer/src/session_cardputer.h"

CardputerSession g_session;

// ── A pretend Cardputer ─────────────────────────────────────────────────

static uint32_t g_us = 0;
static int g_reads = 0;
static int g_load_on = 0;  // times the load was switched on
static int g_wakes = 0;    // times the busy core was woken
static bool g_loaded = false;

uint32_t millis(void) { return g_us / 1000; }
void delayMicroseconds(uint32_t us) { g_us += us; }
uint32_t analogReadMilliVolts(int) {
    g_reads++;
    return g_loaded ? 1943 : 1950;  // half the battery: 3900 mV, 14 mV less with the load on
}
void analogSetPinAttenuation(int, int) {}
int xTaskCreatePinnedToCore(void (*)(void*), const char*, uint32_t, void*, int, TaskHandle_t* handle, int) {
    static int task;
    *handle = &task;
    return 1;
}
uint32_t ulTaskNotifyTake(int, uint32_t) { return 0; }
void xTaskNotifyGive(TaskHandle_t) { g_wakes++; }
void vTaskDelay(uint32_t) {}
void gpio_reset_pin(gpio_num_t) {}
void gpio_set_direction(gpio_num_t, int) {}
void gpio_set_drive_capability(gpio_num_t, int) {}
void gpio_set_level(gpio_num_t, uint32_t level) {
    g_loaded = level != 0;
    if(g_loaded) g_load_on++;
}

static void check(bool ok, const char* what) {
    if(ok) return;
    printf("FAILED: %s\n", what);
    exit(1);
}

static void check_works(void) {
    g_reads = 0;
    check(fabsf(load_test_level(128) - 3900.0f) < 0.5f && g_reads == 128, "a plain reading");
    check(fabsf(load_test_quick_level() - 3900.0f) < 0.5f, "a quick reading");
    BatteryTest t = {};
    check(load_test_run(&t, nullptr), "a whole test");
    check(fabsf(t.level_mv - 3900.0f) < 0.5f && fabsf(t.dip_mv - 14.0f) < 0.5f && !t.disturbed,
          "a test's level and dip");
    check(!g_loaded, "the load is off after a test");
}

int main(void) {
    printf("Battery readings:\n");
    load_test_begin();
    check_works();
    printf("  no recording: readings and tests work: ok\n");

    g_session.core.recording.active = true;
    g_reads = g_load_on = g_wakes = 0;
    uint32_t before_us = g_us;
    BatteryTest t = {};
    check(isnan(load_test_level(128)), "a plain reading during a recording");
    check(isnan(load_test_quick_level()), "a quick reading during a recording");
    check(!load_test_run(&t, nullptr), "a test during a recording");
    check(g_reads == 0, "the battery was read during a recording");
    check(g_load_on == 0 && g_wakes == 0, "the load came on during a recording");
    check(g_us == before_us, "the main loop was held up during a recording");
    printf("  during a recording: nothing read, no load, no wait: ok\n");

    g_session.core.recording.active = false;
    check_works();
    printf("  after it: readings and tests work again: ok\n");
    return 0;
}
