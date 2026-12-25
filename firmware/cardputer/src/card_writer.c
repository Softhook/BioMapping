#include "card_writer.h"

#include <errno.h>
#include <stdio.h>
#include <unistd.h>

static void lock(CardWriter* w) {
    w->platform.lock(w->platform.ctx);
}

static void unlock(CardWriter* w) {
    w->platform.unlock(w->platform.ctx);
}

static void wait_ms(CardWriter* w, uint32_t ms) {
    w->platform.wait_ms(w->platform.ctx, ms);
}

static uint32_t now_ms(CardWriter* w) {
    return w->platform.now_ms(w->platform.ctx);
}

static void unstick(CardWriter* w) {
    w->platform.unstick(w->platform.ctx);
}

// Before using the file again: only after a failure could the card be stuck.
static void unstick_after_failure(CardWriter* w) {
    if(w->file.broken || w->file.unsaved) unstick(w);
}

void card_writer_init(CardWriter* w, const CardWriterPlatform* platform, const char* dir) {
    *w = (CardWriter){.platform = *platform, .dir = dir, .file = CARD_FILE_CLOSED, .direct = true};
}

void card_writer_set_queue(CardWriter* w, uint8_t* buf, size_t size) {
    lock(w);
    write_queue_init(&w->q, buf, buf ? size : 0);
    w->direct = !buf;
    unlock(w);
}

// ── The writing task ────────────────────────────────────────────────────

bool card_writer_retrying(CardWriter* w) {
    lock(w);
    bool retrying = w->write_fails > 0;
    unlock(w);
    return retrying;
}

void card_writer_work(CardWriter* w) {
    lock(w);
    if(w->q.count == 0) {
        unlock(w);
        return;
    }
    w->busy = true;
    unlock(w);

    // Everything waiting, including whatever is added meanwhile, then
    // one sync.
    uint32_t start = now_ms(w);
    uint32_t reopens = w->file.reopens;
    bool ok = true;
    unstick_after_failure(w);
    for(;;) {
        const uint8_t* p;
        lock(w);
        size_t n = write_queue_peek(&w->q, &p);
        unlock(w);
        if(n == 0) break;
        size_t done = card_file_write(&w->file, p, n);
        lock(w);
        write_queue_drop(&w->q, done);
        unlock(w);
        if(done < n) {
            ok = false;
            break;
        }
    }
    bool synced = ok && card_file_sync(&w->file);
    uint32_t took = now_ms(w) - start;
    if(ok && w->file.reopens != reopens) {
        w->platform.log(w->platform.ctx, SdLogWarning,
                        "a card write failed; opened the file again and carried on");
    }

    lock(w);
    if(took > w->peak_ms) w->peak_ms = took;
    w->write_fails = ok ? 0 : w->write_fails + 1;
    if(ok && !synced) w->sync_failed = true;
    w->busy = false;
    unlock(w);
}

// ── The main loop ───────────────────────────────────────────────────────

// What drain() does with bytes stuck at the front of the queue after a
// failed write.
typedef enum {
    StuckKeep,   // keep them, so a caller can stop instead of seeking over
                 // bytes that never reached the card
    StuckDrop,   // drop them, so the end-of-recording trim still cuts where
                 // the card's data ends, and the task leaves a closing file
                 // alone
} StuckBytes;

// Waits until the queue is on the card. Returns false if that has failed
// `tries` times in a row (whatever `stuck` then did with the stuck bytes).
// With 1, a failure from before this call is enough; with more, those count
// as one.
static bool drain(CardWriter* w, StuckBytes stuck, uint32_t tries) {
    lock(w);
    if(tries > 1 && w->write_fails > 1) w->write_fails = 1;
    unlock(w);
    for(;;) {
        lock(w);
        bool failed = !w->busy && w->write_fails >= tries;
        bool idle = !w->busy && w->q.count == 0;
        if(failed && stuck == StuckDrop) write_queue_clear(&w->q);
        unlock(w);
        if(failed) return false;
        if(idle) return true;
        wait_ms(w, 1);
    }
}

// Does `step` to the file until it works, CARD_WRITER_END_TRIES times at
// most. Only with the queue empty.
static bool keep_trying(CardWriter* w, bool (*step)(CardFile*)) {
    for(uint32_t tries = 1;; tries++) {
        unstick_after_failure(w);
        if(step(&w->file)) return true;
        if(tries == CARD_WRITER_END_TRIES) return false;
        wait_ms(w, CARD_WRITER_RETRY_MS);
    }
}

int card_writer_last_save(CardWriter* w, SdLogger* logger) {
    w->ending = true;
    // First what is already queued: while it is stuck, the rows are refused.
    bool written = drain(w, StuckKeep, CARD_WRITER_END_TRIES);
    int n = sd_logger_batch_flush_all(logger);
    if(!written || n < 0) return -1;
    // The logger has handed over its rows. Wait for them too: a failure now
    // has to be reported, and would make the "# End" line be refused.
    written = drain(w, StuckKeep, CARD_WRITER_END_TRIES);
    return written && keep_trying(w, card_file_make_sure) ? n : -1;
}

uint32_t card_writer_peak_ms(CardWriter* w) {
    lock(w);
    uint32_t peak = w->peak_ms;
    unlock(w);
    return peak;
}

SdOpenResult card_writer_open_new(CardWriter* w, const char* name) {
    char path[sizeof(w->file.path)];
    snprintf(path, sizeof(path), "%s/%s", w->dir, name);
    unstick(w);  // whatever used the card last may have left it stuck
    if(!card_file_open_new(&w->file, path)) {
        return errno == EEXIST ? SdOpenNameTaken : SdOpenFailed;
    }
    w->direct_write_ms = 0;
    w->in_prealloc = false;
    w->prealloc_sync_pending = false;
    w->start_sync_pending = true;
    w->ending = false;
    lock(w);
    // Empty already, but this also goes back to the start of the queue's
    // memory. The file's whole blocks then begin on 4-byte boundaries in
    // it, so the driver can send them as they are. Otherwise it borrows
    // 8 KB and copies them there first.
    write_queue_clear(&w->q);
    w->write_fails = 0;
    w->sync_failed = false;
    w->peak_ms = 0;
    unlock(w);
    return SdOpenOk;
}

static SdOpenResult sd_open_new(void* ctx, const char* name) {
    return card_writer_open_new(ctx, name);
}

// Straight to the card. At the end of a recording nothing comes after it to
// try again, so it tries again itself; once that has failed, the rest of the
// end gets one try each.
static size_t write_direct(CardWriter* w, const uint8_t* p, size_t len) {
    size_t done = 0;
    for(uint32_t tries = 1;; tries++) {
        unstick_after_failure(w);
        done += card_file_write(&w->file, p + done, len - done);
        if(done == len || !w->ending) return done;
        if(tries == CARD_WRITER_END_TRIES) {
            w->ending = false;
            return done;
        }
        wait_ms(w, CARD_WRITER_RETRY_MS);
    }
}

// Queues the bytes for the writing task. Waits only if the queue is full,
// and takes nothing while bytes are stuck (see card_writer.h).
static size_t sd_write(void* ctx, const void* data, size_t len) {
    CardWriter* w = ctx;
    if(w->direct || w->in_prealloc) {
        uint32_t start = now_ms(w);
        size_t done = write_direct(w, data, len);
        if(w->direct) w->direct_write_ms += now_ms(w) - start;
        return done;
    }
    const uint8_t* p = data;
    size_t done = 0;
    while(done < len) {
        lock(w);
        bool failed = w->write_fails > 0;
        if(!failed) done += write_queue_put(&w->q, p + done, len - done);
        unlock(w);
        if(failed) break;
        w->platform.wake(w->platform.ctx);
        if(done < len) wait_ms(w, 1);  // full: wait for the card
    }
    return done;
}

static bool sd_sync(void* ctx) {
    CardWriter* w = ctx;
    bool start_sync = w->start_sync_pending;
    w->start_sync_pending = false;
    bool prealloc_sync = w->prealloc_sync_pending;
    w->prealloc_sync_pending = false;
    if(w->direct) {
        uint32_t start = now_ms(w);
        bool ok = card_file_sync(&w->file);
        uint32_t took = w->direct_write_ms + (now_ms(w) - start);
        w->direct_write_ms = 0;
        lock(w);
        if(took > w->peak_ms) w->peak_ms = took;
        unlock(w);
        return ok;
    }
    if(prealloc_sync && !start_sync) {
        return drain(w, StuckKeep, 1) && card_file_sync(&w->file);
    }
    bool drained = !start_sync || drain(w, StuckKeep, 1);
    lock(w);
    bool ok = drained && w->write_fails == 0 && !w->sync_failed;
    w->sync_failed = false;
    unlock(w);
    return ok;
}

// FatFs grows the file when asked to move past its end.
static bool sd_seek(void* ctx, uint32_t pos) {
    CardWriter* w = ctx;
    if(!drain(w, StuckKeep, 1)) return false;
    uint32_t cur = w->file.pos;
    unstick_after_failure(w);
    bool ok = card_file_seek(&w->file, pos);
    if(w->in_prealloc) {
        w->in_prealloc = false;
        w->prealloc_sync_pending = ok;
    } else if(ok && pos > cur) {
        w->in_prealloc = true;
    }
    return ok;
}

// Only the trim at the end of a recording truncates, and nothing comes after
// it to try again, so it waits here for a card in trouble. If writing still
// fails, the stuck bytes are dropped and the cut lands where the card's data
// ends: the space reserved past it isn't wiped, and can hold old, deleted
// recordings.
static bool sd_truncate(void* ctx) {
    CardWriter* w = ctx;
    drain(w, StuckDrop, CARD_WRITER_END_TRIES);
    return keep_trying(w, card_file_truncate);
}

static void sd_close(void* ctx) {
    CardWriter* w = ctx;
    drain(w, StuckDrop, 1);
    lock(w);
    w->write_fails = 0;
    w->sync_failed = false;
    unlock(w);
    card_file_close(&w->file);
}

static bool sd_remove(void* ctx, const char* name) {
    CardWriter* w = ctx;
    char path[sizeof(w->file.path)];
    snprintf(path, sizeof(path), "%s/%s", w->dir, name);
    unstick(w);  // only a failed start comes here
    return unlink(path) == 0 || errno == ENOENT;
}

static uint32_t sd_now_ms(void* ctx) {
    return now_ms(ctx);
}

static void sd_log(void* ctx, SdLogLevel level, const char* line) {
    CardWriter* w = ctx;
    w->platform.log(w->platform.ctx, level, line);
}

SdPlatform card_writer_sd_platform(CardWriter* w) {
    return (SdPlatform){
        .ctx = w,
        .open_new = sd_open_new,
        .write = sd_write,
        .sync = sd_sync,
        .seek = sd_seek,
        .truncate = sd_truncate,
        .close = sd_close,
        .remove = sd_remove,
        .now_ms = sd_now_ms,
        .log = sd_log,
    };
}
