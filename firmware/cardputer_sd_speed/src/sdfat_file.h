#pragma once

// The test file through the SdFat library, which has its own file system.
// Kept apart from main.cpp because its names clash with ESP-IDF's. Each call
// returns false if it failed.

#include <stddef.h>
#include <stdint.h>

bool sdfat_start(int cs_pin);
// Makes a new file and reserves `reserve` bytes for it.
bool sdfat_create(const char* path, uint32_t reserve);
bool sdfat_write(const void* data, size_t len);
bool sdfat_sync(void);
// Cuts the file at `len` and goes back to its start, for reading.
bool sdfat_finish(uint32_t len);
int sdfat_read(void* data, size_t len);
bool sdfat_delete(const char* path);
