#pragma once

// The pin calls cardputer/src/load_test.cpp uses. test_load_test.cpp
// supplies them.

#include <stdint.h>

typedef int gpio_num_t;
#define GPIO_NUM_44 44
#define GPIO_MODE_OUTPUT 2
#define GPIO_DRIVE_CAP_3 3

void gpio_reset_pin(gpio_num_t pin);
void gpio_set_direction(gpio_num_t pin, int mode);
void gpio_set_drive_capability(gpio_num_t pin, int strength);
void gpio_set_level(gpio_num_t pin, uint32_t level);
