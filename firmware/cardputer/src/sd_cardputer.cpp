#include "sd_cardputer.h"

#include <M5Cardputer.h>
#include <driver/sdspi_host.h>
#include <driver/spi_common.h>
#include <errno.h>
#include <esp_heap_caps.h>
#include <esp_vfs_fat.h>
#include <string.h>
#include <sys/stat.h>

#include "card_driver.h"
#include "card_writer.h"

// ESP-IDF's own SD card driver, not Arduino's SD library, mounts the card's
// FAT file system at /sd. Files are then used through the plain calls (open,
// write, fsync, lseek, ftruncate). Arduino's driver counts a write as failed
// when the card is busy for more than 500 ms, and the first save of a
// recording has come close to that (docs/cardputer_port.md, "SD card pauses").
static const char* const MOUNT = "/sd";
static const uint32_t BLOCK_BYTES = 512;

static bool mounted = false;
static sdmmc_card_t* g_card = nullptr;  // set once the card has started

// Set up as in M5Stack's own firmware for this board (M5Cardputer-UserDemo,
// hal.cpp). The bus stays open if the card doesn't start, for the next try.
static esp_err_t start_card(void) {
    card_driver_reset();
    sdmmc_host_t host = SDSPI_HOST_DEFAULT();  // SPI2 (the screen is on SPI3), 20 MHz
    host.command_timeout_ms = CARD_DRIVER_BUSY_MS;
    host.do_transaction = card_driver_command;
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

static void unstick_card(void) {
    esp_err_t err = ESP_OK;
    switch(card_driver_unstick(g_card, &err)) {
    case CardUnstickNotStuck:
        break;
    case CardUnstickRestarted:
        Serial.println("[SD] warning: the card was stuck; started it again");
        break;
    case CardUnstickFailed:
        Serial.printf("[SD] warning: the card is stuck and didn't start again: %s\n", esp_err_to_name(err));
        break;
    }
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

// ── Recording writes in the background ─────────────────────────────────
//
// What is written when, and what happens after a failure, is decided in
// card_writer.c. Here are the memory and the task it works with.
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
static const uint32_t WRITER_STACK = 4096;
static const UBaseType_t WRITER_PRIORITY = 1;

static CardWriter g_card_writer;
static StaticSemaphore_t g_lock_mem;  // made once and never freed
static SemaphoreHandle_t g_lock = nullptr;
static uint8_t* g_queue_mem = nullptr;
// Guarded by g_lock.
static bool g_writer_stop = false;       // asks the task to end
static TaskHandle_t g_writer = nullptr;  // nullptr once the task has ended

static void plat_lock(void* ctx) {
    (void)ctx;
    xSemaphoreTake(g_lock, portMAX_DELAY);
}

static void plat_unlock(void* ctx) {
    (void)ctx;
    xSemaphoreGive(g_lock);
}

static void plat_wake(void* ctx) {
    (void)ctx;
    xTaskNotifyGive(g_writer);
}

static void plat_wait_ms(void* ctx, uint32_t ms) {
    (void)ctx;
    delay(ms);
}

static uint32_t plat_now_ms(void* ctx) {
    (void)ctx;
    return millis();
}

static void plat_unstick(void* ctx) {
    (void)ctx;
    unstick_card();
}

static void plat_log(void* ctx, SdLogLevel level, const char* line) {
    (void)ctx;
    static const char* const LEVEL[] = {"", " warning:", " error:"};
    Serial.printf("[SD]%s %s\n", LEVEL[level], line);
}

static void writer_task(void* arg) {
    (void)arg;
    for(;;) {
        plat_lock(nullptr);
        bool stop = g_writer_stop;
        plat_unlock(nullptr);
        if(stop) break;
        bool retry = card_writer_retrying(&g_card_writer);
        ulTaskNotifyTake(pdTRUE, retry ? pdMS_TO_TICKS(CARD_WRITER_RETRY_MS) : portMAX_DELAY);
        card_writer_work(&g_card_writer);
    }
    plat_lock(nullptr);
    g_writer = nullptr;
    plat_unlock(nullptr);
    vTaskDelete(nullptr);
}

static SdOpenResult open_new_once_mounted(void* ctx, const char* name) {
    if(!sd_card_mount()) return SdOpenFailed;
    return card_writer_open_new(static_cast<CardWriter*>(ctx), name);
}

int sd_cardputer_last_save(SdLogger* logger) {
    return card_writer_last_save(&g_card_writer, logger);
}

uint32_t sd_cardputer_write_peak_ms(void) {
    return g_lock ? card_writer_peak_ms(&g_card_writer) : 0;  // 0: no recording session yet
}

static void set_up_once(void) {
    if(g_lock) return;
    g_lock = xSemaphoreCreateMutexStatic(&g_lock_mem);
    CardWriterPlatform platform = {};
    platform.lock = plat_lock;
    platform.unlock = plat_unlock;
    platform.wake = plat_wake;
    platform.wait_ms = plat_wait_ms;
    platform.now_ms = plat_now_ms;
    platform.unstick = plat_unstick;
    platform.log = plat_log;
    card_writer_init(&g_card_writer, &platform, SD_BIOMAP_DIR);
}

SdLogger* sd_cardputer_alloc(void) {
    set_up_once();
    SdPlatform platform = card_writer_sd_platform(&g_card_writer);
    platform.open_new = open_new_once_mounted;
    // The logger's own buffer first: it can't do without it. After Wi-Fi
    // the free memory can be in pieces too small for the queue.
    SdLogger* logger = sd_logger_create(&platform, BLOCK_BYTES);
    g_queue_mem = static_cast<uint8_t*>(malloc(QUEUE_BYTES));
    card_writer_set_queue(&g_card_writer, g_queue_mem, QUEUE_BYTES);
    plat_lock(nullptr);
    g_writer_stop = false;
    plat_unlock(nullptr);
    TaskHandle_t task = nullptr;
    if(g_queue_mem && xTaskCreatePinnedToCore(writer_task, "sd_write", WRITER_STACK, nullptr,
                                              WRITER_PRIORITY, &task, 0) == pdPASS) {
        plat_lock(nullptr);
        g_writer = task;
        plat_unlock(nullptr);
    } else {
        Serial.printf("[SD] warning: no memory for the card-writing task (largest free piece "
                      "%u bytes); writing directly\n",
                      (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
        card_writer_set_queue(&g_card_writer, nullptr, 0);
        free(g_queue_mem);
        g_queue_mem = nullptr;
    }
    return logger;
}

void sd_cardputer_free(SdLogger* logger) {
    sd_logger_destroy(logger);  // closes the file: the queue is empty after
    // End the task, and wait until it has.
    plat_lock(nullptr);
    bool was_running = g_writer != nullptr;
    bool running = was_running;
    if(running) {
        g_writer_stop = true;
        xTaskNotifyGive(g_writer);
    }
    plat_unlock(nullptr);
    while(running) {
        vTaskDelay(1);
        plat_lock(nullptr);
        running = g_writer != nullptr;
        plat_unlock(nullptr);
    }
    if(was_running) {
        delay(2);  // lets FreeRTOS IDLE0 free the self-deleted sd_write task's TCB & 4 KB stack
    }
    card_writer_set_queue(&g_card_writer, nullptr, 0);
    free(g_queue_mem);
    g_queue_mem = nullptr;
}
