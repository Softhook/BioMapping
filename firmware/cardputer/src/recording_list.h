#pragma once

// The list of recordings on the card, for Wi-Fi Files: which files count,
// newest first, and whether the whole folder could be read. Plain C,
// host-tested (tests/test_recording_list.c). The web server is in
// wifi_files_cardputer.cpp.
//
// When the card fails part-way through the folder, the file calls only say
// "no more files", with the reason in errno. Taken at its word, that gives a
// short list that looks whole: "Download all" would leave recordings out
// without a word, and "Delete all" would then delete the ones never
// downloaded. So a list says whether it is whole, and those two must refuse
// when it isn't.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "zip_stream.h"  // ZipStreamEntry

#ifdef __cplusplus
extern "C" {
#endif

// The folder is read again after a failure: this many times, this far apart.
#define RECORDING_LIST_TRIES    3
#define RECORDING_LIST_RETRY_MS 50

typedef enum {
    RecordingListWhole,
    RecordingListUnreadable,  // the card failed: there may be more than these
    RecordingListNoMemory,    // no items; the counts are 0
} RecordingListState;

typedef struct {
    RecordingListState state;
    ZipStreamEntry*    items;  // newest first
    size_t             count;  // how many items
    size_t             found;  // how many recordings, with those over the limit
    uint64_t           bytes;  // the size of all of those
} RecordingList;

// Reads the folder `dir`. Keeps the newest `max_items` recordings; with 0,
// only counts. Counts as a recording: a file with a name that
// wifi_files_name_valid() takes, of less than 2 GB.
void recording_list_read(RecordingList* l, const char* dir, size_t max_items);

void recording_list_free(RecordingList* l);

// Writes the web page's file list (JSON) to `out` and returns its length,
// without a closing NUL. With `out` NULL, only says how long it will be.
// `battery_pct` is -1 when the level isn't known.
size_t recording_list_json(const RecordingList* l, const char* ssid, const char* firmware,
                           int battery_pct, char* out);

#ifdef __cplusplus
}
#endif
