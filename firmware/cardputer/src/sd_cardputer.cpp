#include "sd_cardputer.h"

#include <M5Cardputer.h>
#include <driver/sdspi_host.h>
#include <driver/spi_common.h>
#include <errno.h>
#include <esp_heap_caps.h>
#include <esp_idf_version.h>
#include <esp_vfs_fat.h>
#include <sd_protocol_defs.h>
#include <sdmmc_cmd.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "card_file.h"
#include "core_check.h"
#include "write_queue.h"

// ESP-IDF's own SD card driver, not Arduino's SD library, mounts the card's
// FAT file system at /sd. Files are then used through the plain calls (open,
// write, fsync, lseek, ftruncate). Arduino's driver counts a write as failed
// when the card is busy for more than 500 ms, and the first save of a
// recording has come close to that (docs/cardputer_port.md, "SD card pauses").
static const char* const MOUNT = "/sd";
// How long the card may stay busy before a write counts as failed. The
// driver's own limit for writes is 5 s, but it waits without letting anything
// else run on its core, and after 5 s of that the watchdog restarts the
// Cardputer. A write can end in two waits back to back, so 2 s each. Waits
// earlier in the write don't add to that: the driver sleeps while each block
// is sent, which lets the watchdog see that all is well.
static const int CARD_BUSY_MS = 2000;
static const uint32_t BLOCK_BYTES = 512;

static bool mounted = false;
static sdmmc_card_t* g_card = nullptr;  // set once the card has started

// Every command to the card goes through here, to change two things ESP-IDF's
// driver (5.5.5) does around a write:
//
// - After a good write it asks the card for its status twice and only looks
//   at the second answer. Reading the status clears its errors, so an error
//   could be missed. Here the second question gets the first answer again,
//   without asking.
// - After a failed write of several blocks it asks how many arrived, only for
//   its log. If that short answer comes at the wrong moment, the driver
//   writes far past its memory and the Cardputer restarts. (ESP-IDF's later
//   versions check for this.) The question takes two commands. The first one
//   is refused here, so it is never asked.
//
// Both depend on the exact order of commands in ESP-IDF 5.5.5, so another
// version stops the build until they have been checked against it.
#if ESP_IDF_VERSION != ESP_IDF_VERSION_VAL(5, 5, 5)
#error "card_command() was written for ESP-IDF 5.5.5: check it against this version's sdmmc_write_sectors_dma(), and update vendor/esp_sd"
#endif
static esp_err_t card_command(int slot, sdmmc_command_t* cmd) {
    enum Last { Other, Write, WriteStatus, FailedWrite };
    static Last last = Other;
    static uint32_t status = 0;
    bool asks_status = cmd->opcode == MMC_SEND_STATUS;
    if(asks_status && last == WriteStatus) {
        last = Other;
        cmd->response[0] = status;
        return ESP_OK;
    }
    if(cmd->opcode == MMC_APP_CMD && last == FailedWrite) {
        last = Other;
        return ESP_ERR_NOT_SUPPORTED;
    }
    esp_err_t err = sdspi_host_do_transaction(slot, cmd);
    bool several = cmd->opcode == MMC_WRITE_BLOCK_MULTIPLE;
    if(err == ESP_OK && (several || cmd->opcode == MMC_WRITE_BLOCK_SINGLE)) {
        last = Write;
    } else if(several) {
        last = FailedWrite;
    } else if(asks_status && last == FailedWrite) {
        // Comes between the failed write and the question.
    } else if(err == ESP_OK && asks_status && last == Write) {
        last = WriteStatus;
        status = cmd->response[0];
    } else {
        last = Other;
    }
    return err;
}

// Set up as in M5Stack's own firmware for this board (M5Cardputer-UserDemo,
// hal.cpp). The bus stays open if the card doesn't start, for the next try.
static esp_err_t start_card(void) {
    sdmmc_host_t host = SDSPI_HOST_DEFAULT();  // SPI2 (the screen is on SPI3), 20 MHz
    host.command_timeout_ms = CARD_BUSY_MS;
    host.do_transaction = card_command;
    auto bus_id = (spi_host_device_t)host.slot;
    static bool bus_open = false;
    if(!bus_open) {
        spi_bus_config_t bus = {};
        bus.mosi_io_num = M5.getPin(m5::pin_name_t::sd_spi_mosi);
        bus.miso_io_num = M5.getPin(m5::pin_name_t::sd_spi_miso);
        bus.sclk_io_num = M5.getPin(m5::pin_name_t::sd_spi_sclk);
        bus.quadwp_io_num = -1;
        bus.quadhd_io_num = -1;
        bus.max_transfer_sz = 4000;
        esp_err_t err = spi_bus_initialize(bus_id, &bus, SDSPI_DEFAULT_DMA);
        if(err != ESP_OK) return err;
        bus_open = true;
    }
    sdspi_device_config_t slot = SDSPI_DEVICE_CONFIG_DEFAULT();
    slot.gpio_cs = (gpio_num_t)M5.getPin(m5::pin_name_t::sd_spi_ss);
    slot.host_id = bus_id;
    esp_vfs_fat_sdmmc_mount_config_t mount = {};
    mount.max_files = 5;
    return esp_vfs_fat_sdspi_mount(MOUNT, &host, &slot, &mount, &g_card);
}

// Call before using the card again after a failed write. If the driver gave
// up part-way through several blocks, the card still waits for the rest of
// them. It then refuses every other command as "illegal", or doesn't answer
// at all, until it is started again. Starting it again changes neither what
// is on the card nor what the file system holds in memory.
//
// Nothing is done to a card that is still busy: starting it again then could
// spoil what it is storing. It can't be mistaken for a stuck one, because a
// busy card holds its answer line at 0, and one that doesn't answer leaves
// it at 1.
static void unstick_card(void) {
    sdmmc_command_t ask = {};
    ask.opcode = MMC_SEND_STATUS;
    ask.flags = SCF_CMD_AC | SCF_RSP_R1;
    ask.timeout_ms = CARD_BUSY_MS;
    esp_err_t err = g_card->host.do_transaction(g_card->host.slot, &ask);
    bool refused = err == ESP_OK && (ask.response[0] & SD_SPI_R1_ILLEGAL_CMD);
    bool silent = err == ESP_ERR_TIMEOUT;
    if(!refused && !silent) return;
    sdmmc_card_t fresh;
    err = sdmmc_card_init(&g_card->host, &fresh);
    if(err != ESP_OK) {
        Serial.printf("[SD] warning: the card is stuck and didn't start again: %s\n", esp_err_to_name(err));
        return;
    }
    *g_card = fresh;
    Serial.println("[SD] warning: the card was stuck; started it again");
}

// The card sits inside the Cardputer and can't come out while it runs, so
// once mounted it stays mounted. A failed mount (no card at start-up) is
// tried again at the next session.
bool sd_card_mount(void) {
    if(mounted) return true;
    if(!g_card) {
        esp_err_t err = start_card();
        if(err != ESP_OK) {
            Serial.printf("[SD] warning: the card didn't start: %s\n", esp_err_to_name(err));
            return false;
        }
    }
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
// bytes again every second, opening the file again first (card_file.h); once
// they're on the card, writes are taken again and the logger's own retry
// lands after them, in order.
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
// Tries in a row, RETRY_MS apart and counted from the stop, before the end of
// a recording gives up on the card. During a recording there is no limit
// here: the session decides.
static const uint32_t END_TRIES = 5;
static const uint32_t WRITER_STACK = 4096;
static const UBaseType_t WRITER_PRIORITY = 1;

// All guarded by g_q_mutex, which is made once and never freed (its
// memory is static).
static StaticSemaphore_t g_q_mutex_mem;
static SemaphoreHandle_t g_q_mutex = nullptr;
static WriteQueue g_q;
static CardFile* g_q_file = nullptr; // the recording file, nullptr when none
static bool g_writer_busy = false;   // a write or sync is under way
static uint32_t g_write_fails = 0;   // failed tries in a row; bytes are stuck at
                                     // the front of the queue unless this is 0
static bool g_sync_failed = false;   // a sync failed; the next plat_sync() says so
static bool g_unstick_pending = false;  // a sync failed; check if the card is stuck before next use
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
        bool retry = g_write_fails > 0;
        bool stop = g_writer_stop;
        q_unlock();
        if(stop) break;
        ulTaskNotifyTake(pdTRUE, retry ? pdMS_TO_TICKS(RETRY_MS) : portMAX_DELAY);

        q_lock();
        CardFile* file = g_q_file;
        if(!file || g_q.count == 0) {
            q_unlock();
            continue;
        }
        bool need_unstick = file->broken || g_unstick_pending;
        g_unstick_pending = false;
        g_writer_busy = true;
        q_unlock();

        // Everything waiting, including whatever is added meanwhile, then
        // one sync.
        uint32_t start = millis();
        uint32_t reopens = file->reopens;
        bool ok = true;
        if(need_unstick) unstick_card();
        for(;;) {
            const uint8_t* p;
            q_lock();
            size_t n = write_queue_peek(&g_q, &p);
            q_unlock();
            if(n == 0) break;
            size_t w = card_file_write(file, p, n);
            q_lock();
            write_queue_drop(&g_q, w);
            q_unlock();
            if(w < n) {
                ok = false;
                break;
            }
        }
        bool synced = ok && card_file_sync(file);
        uint32_t took = millis() - start;
        if(ok && file->reopens != reopens) {
            Serial.println("[SD] warning: a card write failed; opened the file again and carried on");
        }

        q_lock();
        if(took > g_write_peak_ms) g_write_peak_ms = took;
        g_write_fails = ok ? 0 : g_write_fails + 1;
        if(ok && !synced) {
            g_sync_failed = true;
            g_unstick_pending = true;
        }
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
            // can't start another write on the closing file
};

// Waits until the queue is on the card. Returns false if that has failed
// `tries` times in a row (whatever `stuck` then did with the stuck bytes).
// With 1, a failure from before this call is enough; with more, those count
// as one.
static bool drain(StuckBytes stuck = StuckBytes::Keep, uint32_t tries = 1) {
    q_lock();
    if(tries > 1 && g_write_fails > 1) g_write_fails = 1;
    q_unlock();
    for(;;) {
        q_lock();
        bool failed = !g_writer_busy && g_write_fails >= tries;
        bool idle = !g_writer_busy && g_q.count == 0;
        if(failed && stuck != StuckBytes::Keep) write_queue_clear(&g_q);
        if((failed || idle) && stuck == StuckBytes::Close) g_q_file = nullptr;
        q_unlock();
        if(failed) return false;
        if(idle) return true;
        vTaskDelay(1);
    }
}

void sd_cardputer_wait_for_card(void) {
    drain(StuckBytes::Keep, END_TRIES);
}

uint32_t sd_cardputer_write_peak_ms(void) {
    if(!g_q_mutex) return 0;  // no recording session yet
    q_lock();
    uint32_t peak = g_write_peak_ms;
    q_unlock();
    return peak;
}

struct SdCardputer {
    CardFile file = CARD_FILE_CLOSED;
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
    if(card_file_open_new(&c->file, path)) {
        c->direct_write_ms = 0;
        c->in_prealloc = false;
        c->prealloc_sync_pending = false;
        q_lock();
        // Empty already, but this also goes back to the start of the queue's
        // memory. The file's whole blocks then begin on 4-byte boundaries in
        // it, so the driver can send them as they are. Otherwise it borrows
        // 8 KB and copies them there first.
        write_queue_clear(&g_q);
        g_q_file = &c->file;
        g_write_fails = 0;
        g_sync_failed = false;
        g_unstick_pending = false;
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
        if(c->file.broken) unstick_card();
        size_t w = card_file_write(&c->file, data, len);
        if(c->direct) c->direct_write_ms += millis() - start;
        return w;
    }
    const uint8_t* p = static_cast<const uint8_t*>(data);
    size_t done = 0;
    while(done < len) {
        q_lock();
        bool failed = g_write_fails > 0;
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
        bool ok = card_file_sync(&c->file);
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
        bool failed = g_write_fails > 0 || g_sync_failed;
        g_sync_failed = false;
        q_unlock();
        return ok && !failed;
    }
    if(prealloc_sync) {
        return drain() && card_file_sync(&c->file);
    }
    q_lock();
    bool ok = g_write_fails == 0 && !g_sync_failed;
    g_sync_failed = false;
    q_unlock();
    return ok;
}

// FatFs grows the file when asked to move past its end.
static bool plat_seek(void* ctx, uint32_t pos) {
    auto* c = static_cast<SdCardputer*>(ctx);
    if(!drain()) return false;
    uint32_t cur = c->file.pos;
    bool ok = card_file_seek(&c->file, pos);
    if(c->in_prealloc) {
        c->in_prealloc = false;
        c->prealloc_sync_pending = ok;
    } else if(ok && pos > cur) {
        c->in_prealloc = true;
    }
    return ok;
}

// Only the trim at the end of a recording truncates, and nothing comes after
// it to try again, so it waits here for a card in trouble. If writing still
// fails, the stuck bytes are dropped and the cut lands where the card's data
// ends: the space reserved past it isn't wiped, and can hold old, deleted
// recordings.
static bool plat_truncate(void* ctx) {
    auto* c = static_cast<SdCardputer*>(ctx);
    drain(StuckBytes::Drop, END_TRIES);
    for(uint32_t tries = 0; tries < END_TRIES; tries++) {
        if(tries > 0) delay(RETRY_MS);
        q_lock();
        bool need_unstick = c->file.broken || g_unstick_pending;
        g_unstick_pending = false;
        q_unlock();
        if(need_unstick) unstick_card();
        if(card_file_truncate(&c->file)) return true;
    }
    return false;
}

static void plat_close(void* ctx) {
    auto* c = static_cast<SdCardputer*>(ctx);
    drain(StuckBytes::Close);
    card_file_close(&c->file);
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
