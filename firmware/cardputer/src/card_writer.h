#pragma once

// Getting a recording onto the SD card, whatever the card does: what is
// queued, when a failed write is tried again, and when to give up. Plain C,
// host-tested (tests/test_card_writer.c). The card itself, the task and the
// lock are in sd_cardputer.cpp.
//
// A card write and sync usually takes about 15 ms, but now and then the
// first one of a recording takes most of a second (877 ms measured). Done
// on the main loop, that froze the GSR reading for as long. So the
// logger's writes only copy into a queue, and a task of its own puts the
// queue on the card and syncs it. The shared logger doesn't change: to it,
// every write and sync just takes no time.
//
// A failure comes back one call late. When the task can't write, the
// stuck bytes stay at the front of the queue, new writes are refused and
// the next sync fails, so the logger keeps its rows and counts a failed
// flush, as it would have when writing directly. The task tries the stuck
// bytes again every second, opening the file again first (card_file.h); once
// they're on the card, writes are taken again and the logger's own retry
// lands after them, in order.
//
// Seek, truncate and close only happen at the start and end of a
// recording. They wait for the queue to empty first, so they find the file
// where the logger left it.
//
// A card that was cut short in the middle of a write can get stuck, and then
// refuses everything. So it is asked whether it is (unstick() below) before
// each new recording, and before it is used again after any failure.
//
// Threads: card_writer_work() and card_writer_retrying() belong to the
// writing task, everything else to the main loop. Only one of them uses the
// card at a time: the main loop only while the queue is empty and the task
// idle.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "card_file.h"
#include "sd_logger.h"
#include "write_queue.h"

#ifdef __cplusplus
extern "C" {
#endif

// How long the task waits before it tries again after a failed write.
#define CARD_WRITER_RETRY_MS 1000u
// Tries in a row, CARD_WRITER_RETRY_MS apart and counted from the stop,
// before the end of a recording gives up on the card. During a recording
// there is no limit here: the session decides.
#define CARD_WRITER_END_TRIES 5u

// ── What the device supplies ────────────────────────────────────────────
// Every function gets `ctx` back as its first argument. All are required.
typedef struct {
    void* ctx;
    void (*lock)(void* ctx);
    void (*unlock)(void* ctx);
    void (*wake)(void* ctx);  // makes the writing task call card_writer_work()
    void (*wait_ms)(void* ctx, uint32_t ms);  // the task can run meanwhile
    uint32_t (*now_ms)(void* ctx);
    // Starts the card again if it is stuck; leaves it alone if it isn't.
    void (*unstick)(void* ctx);
    void (*log)(void* ctx, SdLogLevel level, const char* line);
} CardWriterPlatform;

typedef struct {
    CardWriterPlatform platform;
    const char* dir;  // where recordings go
    CardFile file;
    // No queue: writes go straight to the card, holding up the main loop.
    bool direct;
    uint32_t direct_write_ms;  // time in write() since the last sync
    // Pre-allocation seeks past EOF, writes one optional dummy byte, rewinds,
    // and syncs. Doing that dummy write synchronously keeps a disk-full
    // pre-allocation failure from poisoning the async queue and aborting start.
    bool in_prealloc;
    bool prealloc_sync_pending;
    bool start_sync_pending;  // next sync must confirm queued header
    bool ending;              // the recording is over: waiting holds nothing up

    // Below: guarded by the lock.
    WriteQueue q;         // always empty while no file is open
    bool busy;            // a write or sync is under way in the task
    uint32_t write_fails; // failed tries in a row; bytes are stuck at the
                          // front of the queue unless this is 0
    bool sync_failed;     // a sync failed; the logger's next one says so
    uint32_t peak_ms;     // slowest write + sync this recording
} CardWriter;

// Once, before anything else. `dir` isn't copied.
void card_writer_init(CardWriter* w, const CardWriterPlatform* platform, const char* dir);

// The queue's memory. NULL: no queue and no task, so every write goes
// straight to the card. Only with no file open.
void card_writer_set_queue(CardWriter* w, uint8_t* buf, size_t size);

// The functions the shared logger writes through.
SdPlatform card_writer_sd_platform(CardWriter* w);
// Its `open_new`, for a device that has something to do first.
SdOpenResult card_writer_open_new(CardWriter* w, const char* name);

// The last save of a recording, instead of sd_logger_batch_flush_all(), and
// with the same answer. Waits until every row is on the card, giving a card
// in trouble a few seconds to recover; < 0 if it didn't. Can be called again
// to give it longer.
int card_writer_last_save(CardWriter* w, SdLogger* logger);

// The slowest card write and sync of the current recording, in ms.
uint32_t card_writer_peak_ms(CardWriter* w);

// ── For the writing task ────────────────────────────────────────────────
// Puts everything waiting on the card, or tries to. The task calls it each
// time it is woken, and CARD_WRITER_RETRY_MS after a failed write.
void card_writer_work(CardWriter* w);
// Whether the last write failed.
bool card_writer_retrying(CardWriter* w);

#ifdef __cplusplus
}
#endif
