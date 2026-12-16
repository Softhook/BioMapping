#pragma once

// The recording file on the SD card (sd_cardputer.cpp), through the plain
// file calls, with a way back after a failed write. Plain C, host-tested.
//
// The card's file system (FatFs) remembers a failed write on the open file
// and refuses every later write, seek and truncate on it, however well the
// card works by then. Only opening the file again clears that. So after a
// failure the next call here saves what it can, closes the file, opens it
// again and goes back to where the good data ends, then carries on. Each
// call tries once: the caller calls again if it failed.
//
// Not thread-safe: one caller at a time.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    int      fd;       // -1 when closed, or while a reopen hasn't worked yet
    bool     broken;   // a call failed: reopen before using the file again
    bool     unsaved;  // a save failed since the file was last opened
    uint32_t pos;      // where the next byte goes
    uint32_t reopens;  // how often the file has been opened again
    char     path[96];
} CardFile;

#define CARD_FILE_CLOSED {.fd = -1}

// Creates the file and opens it. False if that fails, with the reason in
// errno: EEXIST when the name is taken (an existing file is never touched).
bool card_file_open_new(CardFile* f, const char* path);

// Writes `len` bytes at `pos` and returns how many the file took: all of
// them, the first part if the card is full, or 0 if the write failed. After
// a failure `pos` hasn't moved, so the caller sends the same bytes again.
size_t card_file_write(CardFile* f, const void* data, size_t len);

// Saves everything written so far to the card.
bool card_file_sync(CardFile* f);

// After a card_file_sync(): true once what it was to save is on the card.
// Costs nothing if it worked; opens the file again if it didn't.
bool card_file_make_sure(CardFile* f);

bool card_file_seek(CardFile* f, uint32_t pos);

// Cuts the file off at `pos` and saves it.
bool card_file_truncate(CardFile* f);

void card_file_close(CardFile* f);

#ifdef __cplusplus
}
#endif
