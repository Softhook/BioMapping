// Times saves to the SD card, done as a recording does them, through
// different drivers and at two processor speeds. How to use it and what the
// numbers mean: ../README.md.
//
// Two drivers can't share the card, so every run uses one of them and ends
// in a restart. The order changes from round to round, so that a card that
// gets slower or faster as it goes doesn't favour one of them.

#include <M5Cardputer.h>
#include <SD.h>
#include <SPI.h>
#include <algorithm>
#include <driver/sdspi_host.h>
#include <driver/spi_common.h>
#include <errno.h>
#include <esp_cpu.h>
#include <esp_task_wdt.h>
#include <esp_vfs_fat.h>
#include <fcntl.h>
#include <sd_protocol_defs.h>
#include <sdmmc_cmd.h>
#include <unistd.h>

#include "block_writer.h"
#include "sdfat_file.h"
#include "timed_driver.h"

// ── What is compared ───────────────────────────────────────────────────

enum class Driver { Arduino, EspIdf, EspIdfTimed, EspIdfBlocks, SdFat };
struct Way {
    const char* name;
    Driver driver;
    int mhz;
};
static const Way WAYS[] = {
    {"Arduino", Driver::Arduino, 80},
    {"Arduino", Driver::Arduino, 240},
    {"ESP-IDF (ours)", Driver::EspIdf, 80},
    {"ESP-IDF (ours)", Driver::EspIdf, 240},
    {"ESP-IDF, timers inside", Driver::EspIdfTimed, 80},
    {"ESP-IDF, whole blocks", Driver::EspIdfBlocks, 80},
    {"ESP-IDF, whole blocks", Driver::EspIdfBlocks, 240},
#ifdef WITH_SDFAT
    {"SdFat", Driver::SdFat, 80},
    {"SdFat", Driver::SdFat, 240},
#endif
};
static const int WAY_COUNT = sizeof(WAYS) / sizeof(WAYS[0]);
static const int ROUNDS = 4;
static const uint32_t RUNS = WAY_COUNT * ROUNDS;

// A run: a header, 8 MB reserved, then 30 saves of 12 KB in whole blocks,
// about what the main firmware writes every 10 s with the widest rows.
static const int SAVES = 30;
static const uint32_t SAVE_BYTES = 12 * 1024;
static const uint32_t HEADER_BYTES = 431;  // anything that isn't whole blocks
static const uint32_t RESERVE_BYTES = 8 * 1024 * 1024;
static const uint32_t QUEUE_BYTES = 16 * 1024;  // as in the main firmware
static const uint32_t REST_MS = 150;  // between saves, for the card to settle
static const char* const MOUNT = "/sd";
static const char* const FILE_NAME = "speed_test.tmp";
static const char* const FILE_PATH = "/sd/speed_test.tmp";

// ── Kept through a restart ─────────────────────────────────────────────

static constexpr uint32_t hash(const char* text, uint32_t h = 5381) {
    return *text ? hash(text + 1, h * 33 + *text) : h;
}
// Belongs to this build: a newly flashed one starts over.
static const uint32_t THIS_BUILD = hash(__DATE__ __TIME__);

// The step it was at, so that a hang or crash can say where.
enum Step : uint32_t { Starting, StartingCard, MakingFile, Writing, Syncing, ReadingBack, Finishing };
static const char* const STEP_NAMES[] = {"starting", "starting the card", "making the file", "writing", "syncing", "reading back", "finishing"};

struct Kept {
    uint32_t build;
    uint32_t runs_done;
    uint32_t step, save;
    uint16_t write_10us[WAY_COUNT][ROUNDS * SAVES];
    uint16_t sync_10us[WAY_COUNT][ROUNDS * SAVES];
    TimedPart parts[TIMED_PARTS];
};
RTC_NOINIT_ATTR static Kept kept;

static void at(Step step, uint32_t save = 0) {
    kept.step = step;
    kept.save = save;
    esp_task_wdt_reset();
}

static int round_of(uint32_t run) { return run / WAY_COUNT; }
static int way_of(uint32_t run) { return (run + round_of(run)) % WAY_COUNT; }

// ── Reporting ──────────────────────────────────────────────────────────

// Repeats the reason until someone looks. The next restart starts over.
static void stop(const char* what) {
    int why = errno;
    kept.build = 0;
    M5.Display.printf("\nStopped:\n%s\n", what);
    for(;;) {
        Serial.printf("[SPEED] STOPPED: %s (errno %d) in run %lu\n", what, why, (unsigned long)kept.runs_done + 1);
        esp_task_wdt_reset();
        delay(3000);
    }
}

struct Result {
    double write_ms, sync_ms, slowest_ms;
    double total_ms() const { return write_ms + sync_ms; }
};

static Result result_of(int way, int from, int count) {
    uint32_t write = 0, sync = 0, slowest = 0;
    for(int i = from; i < from + count; i++) {
        uint32_t w = kept.write_10us[way][i], s = kept.sync_10us[way][i];
        write += w;
        sync += s;
        slowest = std::max(slowest, w + s);
    }
    return {write / 100.0 / count, sync / 100.0 / count, slowest / 100.0};
}

static void show_results_on_screen(void) {
    M5.Display.fillScreen(TFT_BLACK);
    M5.Display.setCursor(0, 0);
    M5.Display.setTextSize(1);
    M5.Display.println("12 KB saves: average, slowest (ms)\n");
    for(int way = 0; way < WAY_COUNT; way++) {
        Result r = result_of(way, 0, ROUNDS * SAVES);
        M5.Display.printf("%-22s %3d MHz %5.1f %5.1f\n", WAYS[way].name, WAYS[way].mhz, r.total_ms(), r.slowest_ms);
    }
    M5.Display.println("\nDone. Now flash Bio Mapping again.");
}

static void print_results(void) {
    const int saves = ROUNDS * SAVES;
    Serial.printf("[SPEED] 12 KB saves, %d each way, ms\n", saves);
    Serial.printf("[SPEED] %-32s %7s %7s %7s %7s\n", "", "write", "sync", "total", "slowest");
    for(int way = 0; way < WAY_COUNT; way++) {
        Result r = result_of(way, 0, saves);
        Serial.printf("[SPEED] %-24s %3d MHz %7.2f %7.2f %7.2f %7.2f\n", WAYS[way].name, WAYS[way].mhz, r.write_ms, r.sync_ms, r.total_ms(), r.slowest_ms);
    }
    static const char* const NAMES[TIMED_PARTS] = {"busy questions", "other small messages", "block data", "checksums"};
    Serial.println("[SPEED] Inside ESP-IDF's driver, for one save at 80 MHz:");
    for(int i = 0; i < TIMED_PARTS; i++) {
        double ms = kept.parts[i].cycles / 80000.0;
        Serial.printf("[SPEED]   %-22s %6.1f times %7.2f ms\n", NAMES[i], (double)kept.parts[i].times / saves, ms / saves);
    }
    Serial.println("[SPEED] end");
}

// ── The card and the test file ─────────────────────────────────────────

static sdspi_dev_handle_t g_timed_card;
static esp_err_t timed_command(int, sdmmc_command_t* cmd) {
    return timed_sdspi_host_do_transaction(g_timed_card, cmd);
}
static esp_err_t whole_block_command(int slot, sdmmc_command_t* cmd) {
    if(cmd->opcode == MMC_WRITE_BLOCK_MULTIPLE) return block_writer_write(cmd);
    return sdspi_host_do_transaction(slot, cmd);
}

static void start_card_esp_idf(Driver driver, int cs, int clk, int miso, int mosi) {
    sdmmc_host_t host = SDSPI_HOST_DEFAULT();  // 20 MHz
    host.command_timeout_ms = 2000;
    spi_bus_config_t bus = {};
    bus.mosi_io_num = mosi;
    bus.miso_io_num = miso;
    bus.sclk_io_num = clk;
    bus.quadwp_io_num = -1;
    bus.quadhd_io_num = -1;
    bus.max_transfer_sz = 4000;
    if(spi_bus_initialize((spi_host_device_t)host.slot, &bus, SDSPI_DEFAULT_DMA) != ESP_OK) stop("SPI bus");
    sdspi_device_config_t slot = SDSPI_DEVICE_CONFIG_DEFAULT();
    slot.gpio_cs = (gpio_num_t)cs;
    slot.host_id = (spi_host_device_t)host.slot;
    esp_vfs_fat_sdmmc_mount_config_t mount = {};
    mount.max_files = 5;
    sdmmc_card_t* card;
    if(esp_vfs_fat_sdspi_mount(MOUNT, &host, &slot, &mount, &card) != ESP_OK) stop("the card didn't start");
    // The other two take over once the card is running.
    if(driver == Driver::EspIdfTimed) {
        if(timed_sdspi_host_init_device(&slot, &g_timed_card) != ESP_OK || timed_sdspi_host_set_card_clk(g_timed_card, SDMMC_FREQ_DEFAULT) != ESP_OK) stop("the timed driver");
        card->host.do_transaction = timed_command;
    } else if(driver == Driver::EspIdfBlocks) {
        if(block_writer_init(slot.host_id, cs) != ESP_OK) stop("the block writer");
        card->host.do_transaction = whole_block_command;
    }
}

static void start_card(Driver driver) {
    int cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    int clk = M5.getPin(m5::pin_name_t::sd_spi_sclk);
    int miso = M5.getPin(m5::pin_name_t::sd_spi_miso);
    int mosi = M5.getPin(m5::pin_name_t::sd_spi_mosi);
    if(driver == Driver::Arduino) {
        SPI.begin(clk, miso, mosi, cs);
        // 25 MHz is what the main firmware asked for; it really runs at 20.
        if(!SD.begin(cs, SPI, 25000000, MOUNT)) stop("the card didn't start");
#ifdef WITH_SDFAT
    } else if(driver == Driver::SdFat) {
        SPI.begin(clk, miso, mosi, -1);
        if(!sdfat_start(cs)) stop("the card didn't start");
#endif
    } else {
        start_card_esp_idf(driver, cs, clk, miso, mosi);
    }
}

// The plain file calls, as in the main firmware.
class PlainFile {
public:
    bool create(const uint8_t* header) {
        unlink(FILE_PATH);
        fd = open(FILE_PATH, O_RDWR | O_CREAT | O_EXCL, 0666);
        uint8_t zero = 0;
        return fd >= 0 && write(header, HEADER_BYTES) && sync() &&
               lseek(fd, HEADER_BYTES + RESERVE_BYTES - 1, SEEK_SET) >= 0 && write(&zero, 1) &&
               lseek(fd, HEADER_BYTES, SEEK_SET) >= 0 && sync();
    }
    bool write(const void* data, size_t len) { return ::write(fd, data, len) == (ssize_t)len; }
    bool sync() { return fsync(fd) == 0; }
    bool finish(uint32_t len) { return ftruncate(fd, len) == 0 && sync() && lseek(fd, 0, SEEK_SET) == 0; }
    int read(void* data, size_t len) { return ::read(fd, data, len); }
    bool remove() { return close(fd) == 0 && unlink(FILE_PATH) == 0; }

private:
    int fd = -1;
};

#ifdef WITH_SDFAT
class SdFatFile {
public:
    bool create(const uint8_t* header) { return sdfat_create(FILE_NAME, RESERVE_BYTES) && write(header, HEADER_BYTES) && sync(); }
    bool write(const void* data, size_t len) { return sdfat_write(data, len); }
    bool sync() { return sdfat_sync(); }
    bool finish(uint32_t len) { return sdfat_finish(len); }
    int read(void* data, size_t len) { return sdfat_read(data, len); }
    bool remove() { return sdfat_delete(FILE_NAME); }
};
#endif

// ── One run ────────────────────────────────────────────────────────────

// What the file should hold. Different in every run, so an old file can't
// pass for the new one.
static uint8_t byte_at(uint32_t pos) {
    return (uint8_t)(pos * 31 + (pos >> 9) * 7 + kept.runs_done);
}

template<typename File> static void run(int way, int first_save) {
    static uint8_t queue[QUEUE_BYTES];  // a byte of the file sits at its place modulo this
    File file;
    at(MakingFile);
    for(uint32_t i = 0; i < HEADER_BYTES; i++) queue[i] = byte_at(i);
    if(!file.create(queue)) stop("making the file");
    uint32_t pos = HEADER_BYTES;
    TimedPart parts[TIMED_PARTS] = {};

    for(int save = 0; save < SAVES; save++) {
        uint32_t len = (pos + SAVE_BYTES) / 512 * 512 - pos;  // up to a whole block
        for(uint32_t i = 0; i < len; i++) queue[(pos + i) % QUEUE_BYTES] = byte_at(pos + i);
        delay(REST_MS);
        memset(timed_parts, 0, sizeof(timed_parts));

        at(Writing, save);
        uint32_t start = micros();
        for(uint32_t done = 0; done < len;) {
            uint32_t from = (pos + done) % QUEUE_BYTES;
            uint32_t n = std::min(len - done, QUEUE_BYTES - from);
            if(!file.write(queue + from, n)) stop("a write failed");
            done += n;
        }
        uint32_t written = micros();
        at(Syncing, save);
        if(!file.sync()) stop("a sync failed");
        uint32_t synced = micros();

        for(int i = 0; i < TIMED_PARTS; i++) {
            parts[i].times += timed_parts[i].times;
            parts[i].cycles += timed_parts[i].cycles;
        }
        kept.write_10us[way][first_save + save] = std::min<uint32_t>((written - start) / 10, 30000);
        kept.sync_10us[way][first_save + save] = std::min<uint32_t>((synced - written) / 10, 30000);
        pos += len;
    }

    at(ReadingBack);
    if(!file.finish(pos)) stop("cutting the file to its length");
    uint32_t seen = 0;
    for(int n; (n = file.read(queue, 4096)) > 0; seen += n) {
        for(int i = 0; i < n; i++) {
            if(queue[i] != byte_at(seen + i)) stop("the file read back wrong");
        }
        esp_task_wdt_reset();
    }
    if(seen != pos) stop("the file has the wrong length");
    if(!file.remove()) stop("deleting the file");

    // Not before the end: a run that was cut off is done again. All zero
    // unless this run used the driver with the timers.
    at(Finishing);
    for(int i = 0; i < TIMED_PARTS; i++) {
        kept.parts[i].times += parts[i].times;
        kept.parts[i].cycles += parts[i].cycles;
    }
    kept.runs_done++;
}

// ── Start-up: one run, then a restart ──────────────────────────────────

void setup() {
    auto cfg = M5.config();
    M5Cardputer.begin(cfg, false);
    Serial.begin(115200);
    Serial.setTxTimeoutMs(20);  // don't wait long for a computer that isn't reading
    delay(1500);                // for its serial port to come back
    M5.Display.setTextSize(2);

    esp_reset_reason_t why = esp_reset_reason();
    bool crashed = why == ESP_RST_PANIC || why == ESP_RST_TASK_WDT || why == ESP_RST_INT_WDT;
    if(kept.build == THIS_BUILD && crashed) {
        const Way& way = WAYS[way_of(kept.runs_done)];
        static char what[100];
        snprintf(what, sizeof(what), "hung or crashed with %s, %d MHz, while %s (save %lu)", way.name, way.mhz,
                 kept.step <= Finishing ? STEP_NAMES[kept.step] : "?", (unsigned long)kept.save + 1);
        stop(what);
    }
    if(kept.build != THIS_BUILD || kept.runs_done > RUNS) {
        memset(&kept, 0, sizeof(kept));
        kept.build = THIS_BUILD;
    }
    if(kept.runs_done == RUNS) {
        show_results_on_screen();
        return;
    }

    M5.Display.printf("SD speed test\nrun %lu of %lu\n", (unsigned long)kept.runs_done + 1, (unsigned long)RUNS);
    int way = way_of(kept.runs_done), first_save = round_of(kept.runs_done) * SAVES;
    esp_task_wdt_add(nullptr);
    at(Starting);
    setCpuFrequencyMhz(WAYS[way].mhz);
    at(StartingCard);
    start_card(WAYS[way].driver);
#ifdef WITH_SDFAT
    if(WAYS[way].driver == Driver::SdFat) {
        run<SdFatFile>(way, first_save);
    } else
#endif
    {
        run<PlainFile>(way, first_save);
    }

    Result r = result_of(way, first_save, SAVES);
    Serial.printf("[SPEED] run %lu of %lu: %s, %d MHz: write %.2f, sync %.2f, total %.2f, slowest %.2f ms; file read back right\n",
                  (unsigned long)kept.runs_done, (unsigned long)RUNS, WAYS[way].name, WAYS[way].mhz, r.write_ms, r.sync_ms, r.total_ms(), r.slowest_ms);
    Serial.flush();
    delay(200);
    ESP.restart();
}

// Only once all runs are done.
void loop() {
    print_results();
    delay(5000);
}
