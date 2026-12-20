#pragma once
// Stand-in for the Arduino core when the screen code is built on a computer
// (reference.cpp).
#include <stdint.h>
#include <stdio.h>

uint32_t millis(void);  // reference.cpp: a fixed time, so the graph doesn't drift

struct StubSerial {
    template <typename... Args> void printf(const char*, Args...) {}
};
extern StubSerial Serial;
