#pragma once

// Keeping the settings and the GSR calibration on the SD card, whatever the
// card does. Plain C, host-tested (tests/test_settings_store.c). Mounting the
// card and using the values are in settings_cardputer.cpp; the record formats
// are in core/biomap_format.h.
//
// Each record has its own file, "biomap.settings" or "biomap.cal", and a spare
// with ".tmp" on the end that is only there during a save:
//   1. the new record goes in the spare,
//   2. then in the file itself,
//   3. then the spare is deleted.
// So there is a good record on the card at every moment. If the file isn't
// good when the next save starts (the last one was cut short at step 2), the
// spare may be the only copy, and step 1 is left out so as not to touch it.
// Nothing is renamed: a rename that fails half-way can leave the card's file
// system (FatFs) with two names for the same bytes, and deleting one of them
// then spoils the other.
//
// "The card couldn't be read" is never taken for "there is no file". What
// hasn't been read yet is asked for again later, and a save before then first
// tries to read, so that the settings nobody touched keep their values.
//
// Every card call that fails is tried 3 times, 50 ms apart. All of this holds
// up the main loop, so none of it may be called during a recording. Not
// thread-safe: one caller at a time, with the card mounted.

#include <stdbool.h>

#include "biomap_format.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SETTINGS_STORE_TRIES    3
#define SETTINGS_STORE_RETRY_MS 50

typedef enum {
    SettingsStoreRead,     // read from the card
    SettingsStoreNothing,  // nothing to read: no file, a damaged one, or read before
    SettingsStoreFailed,   // the card couldn't be read: ask again later
} SettingsStoreResult;

typedef struct {
    const char* dir;
    void (*log)(const char* line);
    BioMapSettings defaults;
    // Whether the card has said what it holds (a record, or none). Until it
    // has, the values in use may not be the user's own.
    bool settings_known;
    bool cal_known;
} SettingsStore;

// `dir` isn't copied. `defaults` are the values in use until the card is read.
void settings_store_init(SettingsStore* s, const char* dir, const BioMapSettings* defaults,
                         void (*log)(const char* line));

// Reads the settings if they haven't been read yet. An option that has been
// changed from its default meanwhile keeps the change; the others are set from
// the card.
SettingsStoreResult settings_store_load(SettingsStore* s, BioMapSettings* in_use);

// The same for the calibration. `out` is only written with SettingsStoreRead.
SettingsStoreResult settings_store_load_cal(SettingsStore* s, BioMapCalibration* out);

// Saves the settings. If they haven't been read yet, reads them first (as
// above), so `in_use` can change. A file that still can't be read then is
// replaced: otherwise one bad spot on the card would mean no setting could
// ever be kept again.
//
// False if the card didn't take them; the card then has the old settings or
// the new ones, never neither.
bool settings_store_save(SettingsStore* s, BioMapSettings* in_use);
bool settings_store_save_cal(SettingsStore* s, const BioMapCalibration* cal);

// Deletes the calibration. False if it is still there.
bool settings_store_delete_cal(SettingsStore* s);

#ifdef __cplusplus
}
#endif
