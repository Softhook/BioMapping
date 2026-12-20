#pragma once
// Stand-in for the chip's settings memory when the screen code is built on a
// computer (reference.cpp): nothing is kept.
#include <stddef.h>

class Preferences {
public:
    bool begin(const char*, bool) { return true; }
    void end() {}
    bool getBool(const char*, bool def) { return def; }
    size_t putBool(const char*, bool) { return 1; }
};
