#include "load_test.h"

#include <Arduino.h>
#include <driver/gpio.h>
#include <math.h>

#include <atomic>

#include "session_cardputer.h"

// G10: the battery reading, through a 100k/100k divider, so the pin sees half.
static const int BAT_PIN = 10;
static const gpio_num_t IR_PIN = GPIO_NUM_44;
static const int QUICK_READINGS = 32;
static const uint32_t IDLE_EVERY_MS = 20;

// The battery is never read, and the load never switched on, while a
// recording runs (load_test.h). Asked of the session itself, so no caller
// can forget it.
static bool blocked(void) {
    return g_session.core.recording.active;
}

static std::atomic<bool> g_spin{false};
static volatile uint32_t g_spin_sink = 0;
static TaskHandle_t g_spin_task = nullptr;

// The busy core. It sleeps until set_load(true) wakes it, so between tests
// (all through a recording, say) it costs nothing.
static void spin_task(void*) {
    uint32_t x = 1;
    for(;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        while(g_spin.load()) {
            uint32_t t0 = millis();
            while(g_spin.load() && millis() - t0 < 50) x = x * 1664525u + 1013904223u;
            g_spin_sink = x;
            vTaskDelay(1);  // lets the idle task run, so the watchdog stays quiet
        }
    }
}

static void set_load(bool on) {
    g_spin.store(on);
    if(on && g_spin_task) xTaskNotifyGive(g_spin_task);
    gpio_set_level(IR_PIN, on ? 1 : 0);
}

void load_test_begin(void) {
    gpio_reset_pin(IR_PIN);
    gpio_set_direction(IR_PIN, GPIO_MODE_OUTPUT);
    gpio_set_drive_capability(IR_PIN, GPIO_DRIVE_CAP_3);
    gpio_set_level(IR_PIN, 0);
    analogSetPinAttenuation(BAT_PIN, ADC_11db);
    xTaskCreatePinnedToCore(spin_task, "spin", 2048, nullptr, 1, &g_spin_task, 0);
}

struct Sum {
    double mv = 0;
    uint32_t n = 0;
    float mean(void) const { return n ? (float)(2.0 * mv / n) : NAN; }  // x2: the divider halves it
};

// One half of the test: the load on or off for LOAD_TEST_HALF_MS, reading
// every 1 ms once LOAD_TEST_SKIP_MS has passed. Returns false, with the
// load off, if idle() asked to stop. *last_idle carries idle()'s beat from
// one half to the next, so its calls come evenly through the whole test.
// *fewest keeps the smallest number of readings any half got: idle() takes
// its time out of the half's readings.
static bool half(bool loaded, Sum* sum, bool (*idle)(void), uint32_t* last_idle, uint32_t* fewest) {
    set_load(loaded);
    uint32_t t0 = millis();
    uint32_t n = 0;
    while(millis() - t0 < LOAD_TEST_HALF_MS) {
        if(millis() - t0 >= LOAD_TEST_SKIP_MS) {
            sum->mv += analogReadMilliVolts(BAT_PIN);
            sum->n++;
            n++;
        }
        if(millis() - *last_idle >= IDLE_EVERY_MS) {
            *last_idle = millis();
            if(idle && idle()) {
                set_load(false);
                return false;
            }
        }
        delayMicroseconds(1000);
    }
    if(n < *fewest) *fewest = n;
    return true;
}

bool load_test_run(BatteryTest* out, bool (*idle)(void)) {
    if(blocked()) return false;
    Sum rest_first, rest_second, loaded;
    bool whole = true;
    uint32_t last_idle = millis();
    uint32_t fewest = UINT32_MAX;
    for(int r = 0; r < LOAD_TEST_REPS && whole; r++) {
        whole = half(false, r < LOAD_TEST_REPS / 2 ? &rest_first : &rest_second, idle, &last_idle, &fewest) &&
                half(true, &loaded, idle, &last_idle, &fewest);
    }
    set_load(false);
    if(!whole) return false;
    out->level_mv = (rest_first.mean() + rest_second.mean()) / 2.0f;
    out->dip_mv = out->level_mv - loaded.mean();
    out->spread_mv = fabsf(rest_first.mean() - rest_second.mean());
    out->readings = fewest > UINT16_MAX ? UINT16_MAX : (uint16_t)fewest;
    out->disturbed = fewest < LOAD_TEST_MIN_READINGS;
    return true;
}

float load_test_level(int readings) {
    if(readings <= 0 || blocked()) return NAN;
    double sum = 0;
    for(int i = 0; i < readings; i++) {
        sum += analogReadMilliVolts(BAT_PIN);
        delayMicroseconds(1000);
    }
    return (float)(2.0 * sum / readings);
}

float load_test_quick_level(void) {
    return load_test_level(QUICK_READINGS);
}
