#include "load_test.h"

#include <Arduino.h>
#include <driver/gpio.h>
#include <math.h>

#include <atomic>

// G10: the battery reading, through a 100k/100k divider, so the pin sees half.
static const int BAT_PIN = 10;
static const gpio_num_t IR_PIN = GPIO_NUM_44;
static const int QUICK_READINGS = 32;
static const uint32_t IDLE_EVERY_MS = 20;

static std::atomic<bool> g_spin{false};
static volatile uint32_t g_spin_sink = 0;
static bool g_running = false;
static bool g_disturbed = false;

static void spin_task(void*) {
    uint32_t x = 1;
    for(;;) {
        if(!g_spin.load()) {
            vTaskDelay(pdMS_TO_TICKS(5));
            continue;
        }
        uint32_t t0 = millis();
        while(g_spin.load() && millis() - t0 < 50) x = x * 1664525u + 1013904223u;
        g_spin_sink = x;
        vTaskDelay(1);  // lets the idle task run, so the watchdog stays quiet
    }
}

static void set_load(bool on) {
    g_spin.store(on);
    gpio_set_level(IR_PIN, on ? 1 : 0);
}

void load_test_begin(void) {
    gpio_reset_pin(IR_PIN);
    gpio_set_direction(IR_PIN, GPIO_MODE_OUTPUT);
    gpio_set_drive_capability(IR_PIN, GPIO_DRIVE_CAP_3);
    gpio_set_level(IR_PIN, 0);
    analogSetPinAttenuation(BAT_PIN, ADC_11db);
    xTaskCreatePinnedToCore(spin_task, "spin", 2048, nullptr, 1, nullptr, 0);
}

struct Sum {
    double mv = 0;
    uint32_t n = 0;
    float mean(void) const { return n ? (float)(2.0 * mv / n) : NAN; }  // x2: the divider halves it
};

// One half of the test: the load on or off for LOAD_TEST_HALF_MS, reading
// every 1 ms once LOAD_TEST_SKIP_MS has passed.
static void half(bool loaded, Sum* sum, void (*idle)(void)) {
    set_load(loaded);
    uint32_t t0 = millis();
    uint32_t last_idle = t0;
    while(millis() - t0 < LOAD_TEST_HALF_MS) {
        if(millis() - t0 >= LOAD_TEST_SKIP_MS) {
            sum->mv += analogReadMilliVolts(BAT_PIN);
            sum->n++;
        }
        if(millis() - last_idle >= IDLE_EVERY_MS) {
            last_idle = millis();
            idle();
        }
        delayMicroseconds(1000);
    }
}

BatteryTest load_test_run(void (*idle)(void)) {
    g_running = true;
    g_disturbed = false;
    Sum rest_first, rest_second, loaded;
    for(int r = 0; r < LOAD_TEST_REPS; r++) {
        half(false, r < LOAD_TEST_REPS / 2 ? &rest_first : &rest_second, idle);
        half(true, &loaded, idle);
    }
    set_load(false);
    g_running = false;
    BatteryTest t = {};
    t.level_mv = (rest_first.mean() + rest_second.mean()) / 2.0f;
    t.dip_mv = t.level_mv - loaded.mean();
    t.spread_mv = fabsf(rest_first.mean() - rest_second.mean());
    t.disturbed = g_disturbed;
    return t;
}

void load_test_disturb(void) {
    if(g_running) g_disturbed = true;
}

float load_test_quick_level(void) {
    double sum = 0;
    for(int i = 0; i < QUICK_READINGS; i++) {
        sum += analogReadMilliVolts(BAT_PIN);
        delayMicroseconds(1000);
    }
    return (float)(2.0 * sum / QUICK_READINGS);
}
