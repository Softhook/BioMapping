#pragma once

// Just enough of the Arduino and FreeRTOS calls for cardputer/src/load_test.cpp
// to build on a computer. test_load_test.cpp supplies them.

#include <stdint.h>

#define ADC_11db 3
#define pdTRUE 1
#define portMAX_DELAY 0xFFFFFFFFu

typedef void* TaskHandle_t;

uint32_t millis(void);
void     delayMicroseconds(uint32_t us);
uint32_t analogReadMilliVolts(int pin);
void     analogSetPinAttenuation(int pin, int attenuation);

int      xTaskCreatePinnedToCore(void (*task)(void*), const char* name, uint32_t stack, void* arg,
                                 int priority, TaskHandle_t* handle, int core);
uint32_t ulTaskNotifyTake(int clear, uint32_t wait);
void     xTaskNotifyGive(TaskHandle_t task);
void     vTaskDelay(uint32_t ticks);
