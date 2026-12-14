#include "sd_cardputer.h"

#include <M5Cardputer.h>
#include <SD.h>
#include <SPI.h>
#include <errno.h>
#include <esp_heap_caps.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "core_check.h"
#include "write_queue.h"

// Arduino's SD library mounts the card's FAT file system at /sd. The file
// itself is written with the plain POSIX calls underneath it (open, write,
// fsync, lseek, ftruncate): Arduino's File has no truncate, and its own
// buffering would split the whole-block writes back up.
static const char* const MOUNT = "/sd";
// 25 MHz, the SD card's standard speed. The bench measured whole-block
// writes at 15 ms typical, 57 ms worst at this speed; 40 MHz was faster
// but not needed (docs/cardputer_port.md, "SD card pauses").
static const uint32_t SD_HZ = 25000000;
static const uint32_t BLOCK_BYTES = 512;

static bool mounted = false;

// The card sits inside the Cardputer and can't come out while it runs, so
// once mounted it stays mounted. A failed mount (no card at start-up) is
// tried again at the next session.
bool sd_card_mount(void) {
    if(mounted) return true;
    int cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    SPI.begin(M5.getPin(m5::pin_name_t::sd_spi_sclk), M5.getPin(m5::pin_name_t::sd_spi_miso),
              M5.getPin(m5::pin_name_t::sd_spi_mosi), cs);
    if(!SD.begin(cs, SPI, SD_HZ, MOUNT)) return false;
    if(mkdir(SD_BIOMAP_DIR, 0777) != 0 && errno != EEXIST) return false;
    mounted = true;
    return true;
}

bool sd_card_ready(void) {
    return mounted;
}

size_t sd_write_all(int fd, const void* data, size_t len) {
    const uint8_t* p = static_cast<const uint8_t*>(data);
    size_t done = 0;
    // write() may take less than asked; carry on until it stops taking any.
    while(done < len) {
        ssize_t n = write(fd, p + done, len - done);
        if(n <= 0) break;
        done += (size_t)n;
    }
    return done;
}

// ── Recording writes in the background ─────────────────────────────────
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
// bytes again every second; once they're on the card, writes are taken
// again and the logger's own retry lands after them, in order.
//
// Seek, truncate and close only happen at the start and end of a
// recording. They wait for the queue to empty first, so they find the file
// where the logger left it.
//
// The task and its queue exist only while a recording session is open,
// like the GSR reader's task, so Wi-Fi Files and Live Stream find memory
// as it was without them: Bluetooth after a few Wi-Fi visits needs all of
// it. If either can't be had, the logger writes directly, as it used to.
// The task runs on core 0, away from the main loop and the GSR reader on
// core 1. Core 0 also carries Bluetooth and Wi-Fi, but neither runs during
// a recording.

// ~11 s of the widest rows (GPS + GSR with motion and Debug Fields; ~18 s
// without Debug Fields), more than one 10 s flush. No bigger: with it, a
// recording leaves about 54 KB free.
static const size_t   QUEUE_BYTES = 16 * 1024;
static const uint32_t RETRY_MS = 1000;
static const uint32_t WRITER_STACK = 4096;
static const UBaseType_t WRITER_PRIORITY = 1;

// All guarded by g_q_mutex, which is made once and never freed (its
// memory is static).
static StaticSemaphore_t g_q_mutex_mem;
static SemaphoreHandle_t g_q_mutex = nullptr;
static WriteQueue g_q;
static int  g_q_fd = -1;             // the recording file, -1 when none
static bool g_writer_busy = false;   // a write or sync is under way
static bool g_write_failed = false;  // bytes are stuck at the front of the queue
static bool g_sync_failed = false;   // a sync failed; the next plat_sync() says so
static bool g_start_sync_pending = false;  // next sync must confirm queued header
static uint32_t g_write_peak_ms = 0; // slowest write + sync this recording
static bool g_writer_stop = false;   // asks the task to end
static TaskHandle_t g_writer = nullptr;  // nullptr once the task has ended

static void q_lock(void) {
    xSemaphoreTake(g_q_mutex, portMAX_DELAY);
}

static void q_unlock(void) {
    xSemaphoreGive(g_q_mutex);
}

static void writer_task(void* arg) {
    (void)arg;
    for(;;) {
        q_lock();
        bool retry = g_write_failed;
        bool stop = g_writer_stop;
        q_unlock();
        if(stop) break;
        ulTaskNotifyTake(pdTRUE, retry ? pdMS_TO_TICKS(RETRY_MS) : portMAX_DELAY);

        q_lock();
        int fd = g_q_fd;
        if(fd < 0 || g_q.count == 0) {
            q_unlock();
            continue;
        }
        g_writer_busy = true;
        q_unlock();

        // Everything waiting, including whatever is added meanwhile, then
        // one sync.
        uint32_t start = millis();
        bool ok = true;
        for(;;) {
            const uint8_t* p;
            q_lock();
            size_t n = write_queue_peek(&g_q, &p);
            q_unlock();
            if(n == 0) break;
            size_t w = sd_write_all(fd, p, n);
            q_lock();
            write_queue_drop(&g_q, w);
            q_unlock();
            if(w < n) {
                ok = false;
                break;
            }
        }
        bool synced = ok && fsync(fd) == 0;
        uint32_t took = millis() - start;

        q_lock();
        if(took > g_write_peak_ms) g_write_peak_ms = took;
        g_write_failed = !ok;
        if(ok && !synced) g_sync_failed = true;
        g_writer_busy = false;
        q_unlock();
    }
    q_lock();
    g_writer = nullptr;
    q_unlock();
    vTaskDelete(nullptr);
}

// What drain() does with bytes stuck at the front of the queue after a
// failed write.
enum class StuckBytes {
    Keep,   // keep them, so a caller can stop instead of seeking over bytes
            // that never reached the card
    Drop,   // drop them, so the end-of-recording trim still cuts where the
            // card's data ends
    Close,  // drop them and detach the file under the same lock, so the task
            // can't start another write on the closing fd
};

// Waits until the queue is on the card. Returns false if a write has failed
// (whatever `stuck` then did with the stuck bytes).
static bool drain(StuckBytes stuck = StuckBytes::Keep) {
    for(;;) {
        q_lock();
        bool failed = !g_writer_busy && g_write_failed;
        bool idle = !g_writer_busy && g_q.count == 0;
        if(failed && stuck != StuckBytes::Keep) write_queue_clear(&g_q);
        if((failed || idle) && stuck == StuckBytes::Close) g_q_fd = -1;
        q_unlock();
        if(failed) return false;
        if(idle) return true;
        vTaskDelay(1);
    }
}

uint32_t sd_cardputer_write_peak_ms(void) {
    if(!g_q_mutex) return 0;  // no recording session yet
    q_lock();
    uint32_t peak = g_write_peak_ms;
    q_unlock();
    return peak;
}

struct SdCardputer {
    int fd = -1;  // -1 when no file is open
    // No memory for the queue: writes go straight to the card, holding up
    // the main loop as they used to.
    bool direct = false;
    uint32_t direct_write_ms = 0;  // time in write() since the last sync
    // Pre-allocation seeks past EOF, writes one optional dummy byte, rewinds,
    // and syncs. Doing that dummy write synchronously keeps a disk-full
    // pre-allocation failure from poisoning the async queue and aborting start.
    bool in_prealloc = false;
    bool prealloc_sync_pending = false;
};

static SdOpenResult plat_open_new(void* ctx, const char* name) {
    auto* c = static_cast<SdCardputer*>(ctx);
    if(!sd_card_mount()) return SdOpenFailed;
    char path[96];
    snprintf(path, sizeof(path), "%s/%s", SD_BIOMAP_DIR, name);
    // O_EXCL: the card refuses a name that already exists.
    c->fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666);
    if(c->fd >= 0) {
        c->direct_write_ms = 0;
        c->in_prealloc = false;
        c->prealloc_sync_pending = false;
        q_lock();
        g_q_fd = c->fd;
        g_write_failed = false;
        g_sync_failed = false;
        g_start_sync_pending = true;
        g_write_peak_ms = 0;
        q_unlock();
        return SdOpenOk;
    }
    return errno == EEXIST ? SdOpenNameTaken : SdOpenFailed;
}

// Queues the bytes for the writing task. Waits only if the queue is full,
// and takes nothing while bytes are stuck (see above).
static size_t plat_write(void* ctx, const void* data, size_t len) {
    auto* c = static_cast<SdCardputer*>(ctx);
    if(c->direct || c->in_prealloc) {
        uint32_t start = millis();
        size_t w = sd_write_all(c->fd, data, len);
        if(c->direct) c->direct_write_ms += millis() - start;
        return w;
    }
    const uint8_t* p = static_cast<const uint8_t*>(data);
    size_t done = 0;
    while(done < len) {
        q_lock();
        bool failed = g_write_failed;
        size_t n = failed ? 0 : write_queue_put(&g_q, p + done, len - done);
        q_unlock();
        if(failed) break;
        done += n;
        xTaskNotifyGive(g_writer);
        if(done < len) vTaskDelay(1);  // full: wait for the card
    }
    return done;
}

static bool plat_sync(void* ctx) {
    auto* c = static_cast<SdCardputer*>(ctx);
    bool start_sync = g_start_sync_pending;
    if(start_sync) g_start_sync_pending = false;
    bool prealloc_sync = c->prealloc_sync_pending;
    c->prealloc_sync_pending = false;
    if(c->direct) {
        uint32_t start = millis();
        bool ok = fsync(c->fd) == 0;
        uint32_t took = c->direct_write_ms + (millis() - start);
        c->direct_write_ms = 0;
        q_lock();
        if(took > g_write_peak_ms) g_write_peak_ms = took;
        q_unlock();
        return ok;
    }
    if(start_sync) {
        bool ok = drain();
        q_lock();
        bool failed = g_write_failed || g_sync_failed;
        g_sync_failed = false;
        q_unlock();
        return ok && !failed;
    }
    if(prealloc_sync) {
        return drain() && fsync(c->fd) == 0;
    }
    q_lock();
    bool ok = !g_write_failed && !g_sync_failed;
    g_sync_failed = false;
    q_unlock();
    return ok;
}

// FatFs grows the file when asked to move past its end.
static bool plat_seek(void* ctx, uint32_t pos) {
    auto* c = static_cast<SdCardputer*>(ctx);
    if(!drain()) return false;
    off_t cur = lseek(c->fd, 0, SEEK_CUR);
    bool ok = lseek(c->fd, (off_t)pos, SEEK_SET) == (off_t)pos;
    if(c->in_prealloc) {
        c->in_prealloc = false;
        c->prealloc_sync_pending = ok;
    } else if(ok && cur >= 0 && (off_t)pos > cur) {
        c->in_prealloc = true;
    }
    return ok;
}

// Only the trim at the end of a recording truncates. If a write has failed,
// its stuck bytes are dropped (the recording has already counted the
// failure) and the cut still lands where the card's data ends: the space
// reserved past it isn't wiped, and can hold old, deleted recordings.
static bool plat_truncate(void* ctx) {
    drain(StuckBytes::Drop);
    int fd = static_cast<SdCardputer*>(ctx)->fd;
    off_t pos = lseek(fd, 0, SEEK_CUR);
    return pos >= 0 && ftruncate(fd, pos) == 0;
}

static void plat_close(void* ctx) {
    auto* c = static_cast<SdCardputer*>(ctx);
    if(c->fd >= 0) {
        drain(StuckBytes::Close);
        close(c->fd);
        c->fd = -1;
    }
}

static bool plat_remove(void* ctx, const char* name) {
    (void)ctx;
    char path[96];
    snprintf(path, sizeof(path), "%s/%s", SD_BIOMAP_DIR, name);
    return unlink(path) == 0 || errno == ENOENT;
}

static uint32_t plat_now_ms(void* ctx) {
    (void)ctx;
    return millis();
}

static void plat_log(void* ctx, SdLogLevel level, const char* line) {
    (void)ctx;
    static const char* const LEVEL[] = {"", " warning:", " error:"};
    Serial.printf("[SD]%s %s\n", LEVEL[level], line);
}

SdLogger* sd_cardputer_alloc(void) {
    if(!g_q_mutex) g_q_mutex = xSemaphoreCreateMutexStatic(&g_q_mutex_mem);
    auto* c = new SdCardputer();
    SdPlatform platform = {};
    platform.ctx = c;
    platform.open_new = plat_open_new;
    platform.write = plat_write;
    platform.sync = plat_sync;
    platform.seek = plat_seek;
    platform.truncate = plat_truncate;
    platform.close = plat_close;
    platform.remove = plat_remove;
    platform.now_ms = plat_now_ms;
    platform.log = plat_log;
    // The logger's own buffer first: it can't do without it. After Wi-Fi
    // the free memory can be in pieces too small for the queue.
    SdLogger* logger = sd_logger_create(&platform, BLOCK_BYTES);
    auto* buf = static_cast<uint8_t*>(malloc(QUEUE_BYTES));
    q_lock();
    write_queue_init(&g_q, buf, buf ? QUEUE_BYTES : 0);
    g_writer_stop = false;
    q_unlock();
    TaskHandle_t task = nullptr;
    if(buf && xTaskCreatePinnedToCore(writer_task, "sd_write", WRITER_STACK, nullptr,
                                      WRITER_PRIORITY, &task, 0) == pdPASS) {
        q_lock();
        g_writer = task;
        q_unlock();
    } else {
        Serial.printf("[SD] warning: no memory for the card-writing task (largest free piece "
                      "%u bytes); writing directly\n",
                      (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
        q_lock();
        write_queue_init(&g_q, nullptr, 0);
        q_unlock();
        free(buf);
        c->direct = true;
    }
    return logger;
}

void sd_cardputer_free(SdLogger* logger) {
    auto* c = static_cast<SdCardputer*>(sd_logger_platform_ctx(logger));  // stops on NULL
    sd_logger_destroy(logger);  // closes the file: the queue is empty after
    delete c;
    // End the task, and wait until it has.
    q_lock();
    bool was_running = g_writer != nullptr;
    bool running = was_running;
    if(running) {
        g_writer_stop = true;
        xTaskNotifyGive(g_writer);
    }
    q_unlock();
    while(running) {
        vTaskDelay(1);
        q_lock();
        running = g_writer != nullptr;
        q_unlock();
    }
    if(was_running) {
        delay(2);  // lets FreeRTOS IDLE0 free the self-deleted sd_write task's TCB & 4 KB stack
    }
    q_lock();
    uint8_t* buf = g_q.buf;
    write_queue_init(&g_q, nullptr, 0);
    q_unlock();
    free(buf);  // nothing when writing directly
}
