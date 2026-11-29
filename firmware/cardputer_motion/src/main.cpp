// Motion logger: a small test firmware for a bare Cardputer ADV. It saves the
// built-in motion sensor (BMI270: accelerometer + gyroscope) to the SD card
// at 200 readings a second, to find out which motion fields the main
// firmware should log. See README.md in this folder.
//
// How the readings get to the card without gaps:
//   - The sensor keeps its readings in its own memory (its FIFO, about
//     2.5 s at 200 a second). The main loop empties it every 10 ms, so a
//     slow screen draw or a busy bus loses nothing.
//   - The main loop turns the readings into text and hands it to a 48 KB
//     buffer. A task of its own writes that buffer to the card, so a slow
//     card write (the main firmware has seen almost 1 s) never holds up the
//     sensor. At about 9 KB a second, the buffer holds about 5 s.
//   - Everything on the internal wire bus (sensor and keyboard) runs on the
//     main loop, so the two never use the bus at the same time.
//
// The Cardputer has no clock chip, so the time is typed in at start-up
// (it is lost at every power-off). Skipping that gives "nodate" logs.

#include <M5Cardputer.h>
#include <SD.h>
#include <SPI.h>
#include <dirent.h>
#include <errno.h>
#include <esp_mac.h>
#include <fcntl.h>
#include <freertos/stream_buffer.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#include <atomic>

#ifndef MOTION_GIT_REV
#define MOTION_GIT_REV "unknown"
#endif

static const char* const FIRMWARE = "motion-logger 0.2 (" MOTION_GIT_REV ")";

// UK time, as in the main firmware (CLOCK_UK_TZ in ../cardputer/src/clock_local.h):
// GMT, and BST from the last Sunday of March to the last Sunday of October.
static const char* const UK_TZ = "GMT0BST,M3.5.0/1,M10.5.0/2";

// ── Files ───────────────────────────────────────────────────────────────
// Saved next to the main firmware's recordings, so its Wi-Fi Files page
// and USB drive mode can fetch them:
//   /sd/biomapping/motion_0001_2026-11-29_14-32-05.csv  (clock set)
//   /sd/biomapping/motion_0002_nodate.csv               (clock not set)
static const char* const MOUNT = "/sd";
static const char* const LOG_DIR = "/sd/biomapping";
static const uint32_t SD_HZ = 25000000;

// ── Sensor settings ─────────────────────────────────────────────────────
// 200 readings a second, so the test can show whether 100 is enough.
// Accelerometer ±16 g and gyroscope ±2000 °/s, so knocks and drops are not
// cut off; the finest steps are still 0.5 mg and 0.06 °/s.
// Register layouts are from Bosch's BMI270 driver (bmi2_defs.h).
static const int RATE_HZ = 200;
static const uint8_t ODR_200HZ = 0x09;
// Bit 7: high-performance filter; bits 6:4 = 2: normal bandwidth (average
// of 4).
static const uint8_t ACC_CONF = 0x80 | 0x20 | ODR_200HZ;
// Bit 7: high-performance filter; bit 6: low-noise mode; bits 5:4 = 2:
// normal bandwidth.
static const uint8_t GYR_CONF = 0x80 | 0x40 | 0x20 | ODR_200HZ;
static const uint8_t ACC_RANGE_16G = 0x03;
static const uint8_t GYR_RANGE_2000 = 0x00;
static const float ACC_MG_PER_COUNT = 1000.0f / 2048.0f;
static const float GYR_DPS_PER_COUNT = 2000.0f / 32768.0f;

enum : uint8_t {
    REG_CHIP_ID = 0x00,
    REG_INT_STATUS_1 = 0x1D,     // bit 0: FIFO full (cleared when read)
    REG_INTERNAL_STATUS = 0x21,  // bits 3:0 = 1: set-up file loaded, sensor running
    REG_FIFO_LENGTH_0 = 0x24,
    REG_FIFO_DATA = 0x26,
    REG_ACC_CONF = 0x40,
    REG_ACC_RANGE = 0x41,
    REG_GYR_CONF = 0x42,
    REG_GYR_RANGE = 0x43,
    REG_FIFO_DOWNS = 0x45,
    REG_FIFO_CONFIG_0 = 0x48,
    REG_FIFO_CONFIG_1 = 0x49,
    REG_PWR_CTRL = 0x7D,
    REG_CMD = 0x7E,
};
static const uint8_t BMI270_CHIP_ID = 0x24;
static const uint8_t INIT_OK = 0x01;
static const uint8_t PWR_TEMP_ACC_GYR = 0x0E;
static const uint8_t FIFO_FILTERED = 0x88;        // filtered data, no down-sampling
static const uint8_t FIFO_OVERWRITE_OLDEST = 0x00;
static const uint8_t FIFO_ACC_GYR_HEADERLESS = 0xC0;
static const uint8_t CMD_FIFO_FLUSH = 0xB0;
static const uint32_t I2C_HZ = 400000;

// Without headers, each FIFO frame is gyroscope x, y, z then accelerometer
// x, y, z, as little-endian 16-bit numbers. When one of them has no new
// reading for that slot, its 6 bytes are a dummy: 0x02 (gyroscope) or 0x01
// (accelerometer), then 0x7F, 0x00, 0x80. Bosch's driver skips these; read
// as numbers they would be about +16 g or +2000 °/s.
static const size_t FRAME_BYTES = 12;
static const size_t FIFO_BYTES = 6144;
static const size_t FRAMES_PER_READ = 20;

// ── State ───────────────────────────────────────────────────────────────
static M5Canvas canvas(&M5Cardputer.Display);

static uint8_t g_addr = 0;         // sensor's bus address; 0 = not found
static bool g_sensor_ok = false;   // started and settings read back as written
static bool g_sd_ok = false;

static StreamBufferHandle_t g_stream = nullptr;
static const size_t STREAM_BYTES = 48 * 1024;

// Shared with the writer task.
static std::atomic<int> g_fd{-1};
static std::atomic<bool> g_close_req{false};
static std::atomic<uint32_t> g_write_errors{0};
static std::atomic<uint32_t> g_write_peak_ms{0};

enum State { StateSetClock, StateReady, StateRecording, StateSaving };
static State g_state = StateSetClock;
static char g_name[64] = "";
static uint32_t g_rec_start_ms = 0;
static bool g_end_lost = false;    // the last log's "# End" line didn't fit

// Clock, typed in by hand.
static bool g_clock_set = false;
static char g_digits[15] = "";     // YYYYMMDDHHMMSS as typed, digits only
static const char* g_clock_msg = "";

// Counts for the current log (shown on screen and in the "# End" line).
static uint32_t g_samples = 0;          // readings taken from the sensor
static uint32_t g_dropped_samples = 0;  // readings the text buffer had no room for
static uint32_t g_fifo_full = 0;        // times the sensor's memory was full (readings lost)
static uint32_t g_dummy_acc = 0;        // slots with no accelerometer reading
static uint32_t g_dummy_gyr = 0;        // slots with no gyroscope reading
static uint32_t g_i2c_errors = 0;

// Screen read-outs: sums since the last redraw, and readings per second.
static double g_sum[6] = {0};
static uint32_t g_sum_n[2] = {0};  // [0] accelerometer, [1] gyroscope
static float g_show[6] = {0};
static uint32_t g_rate_count = 0;
static uint32_t g_rate_shown = 0;

// Screen brightness, stepped with D: bright, dim, off.
static const uint8_t BRIGHTNESS[] = {80, 16, 0};
static int g_bright = 0;

// ── Sensor ──────────────────────────────────────────────────────────────

static bool reg_read(uint8_t reg, uint8_t* buf, size_t len) {
    return M5.In_I2C.readRegister(g_addr, reg, buf, len, I2C_HZ);
}

static bool reg_write(uint8_t reg, uint8_t val) {
    return M5.In_I2C.writeRegister8(g_addr, reg, val, I2C_HZ);
}

// M5Unified has already started the sensor inside M5Cardputer.begin(),
// loading Bosch's set-up file into it, but it doesn't act on a failed load.
// This checks that, then sets our rate, ranges and FIFO.
static void sensor_begin(void) {
    for(uint8_t addr : {0x68, 0x69}) {
        if(M5.In_I2C.readRegister8(addr, REG_CHIP_ID, I2C_HZ) == BMI270_CHIP_ID) {
            g_addr = addr;
            break;
        }
    }
    if(!g_addr) return;

    uint8_t status = 0;
    if(!reg_read(REG_INTERNAL_STATUS, &status, 1) || (status & 0x0F) != INIT_OK) {
        Serial.printf("[Motion] sensor not started (internal status 0x%02X)\n", status);
        return;
    }

    const uint8_t want[][2] = {
        {REG_PWR_CTRL, PWR_TEMP_ACC_GYR},
        {REG_ACC_CONF, ACC_CONF},
        {REG_ACC_RANGE, ACC_RANGE_16G},
        {REG_GYR_CONF, GYR_CONF},
        {REG_GYR_RANGE, GYR_RANGE_2000},
        {REG_FIFO_DOWNS, FIFO_FILTERED},
        {REG_FIFO_CONFIG_0, FIFO_OVERWRITE_OLDEST},
        {REG_FIFO_CONFIG_1, FIFO_ACC_GYR_HEADERLESS},
    };
    for(const auto& w : want) {
        reg_write(w[0], w[1]);
        delay(2);
    }
    g_sensor_ok = true;
    for(const auto& w : want) {
        uint8_t got = 0;
        // GYR_RANGE bit 3 is a separate setting (OIS range); compare the
        // range bits only.
        uint8_t mask = (w[0] == REG_GYR_RANGE) ? 0x07 : 0xFF;
        if(!reg_read(w[0], &got, 1) || (got & mask) != (w[1] & mask)) {
            g_sensor_ok = false;
            Serial.printf("[Motion] reg 0x%02X: wrote 0x%02X, read 0x%02X\n", w[0], w[1], got);
        }
    }
    reg_write(REG_CMD, CMD_FIFO_FLUSH);
    delay(2);
}

static int16_t le16(const uint8_t* p) {
    return (int16_t)(p[0] | (p[1] << 8));
}

static bool is_dummy(const uint8_t* p, uint8_t kind) {
    return p[0] == kind && p[1] == 0x7F && p[2] == 0x00 && p[3] == 0x80;
}

// One row's three values (with their leading commas), or three empty fields
// for a dummy.
static int fmt_three(char* out, size_t len, bool dummy, const float* v, const char* fmt) {
    if(dummy) return snprintf(out, len, ",,,");
    return snprintf(out, len, fmt, v[0], v[1], v[2]);
}

// Empties the sensor's FIFO. While recording, each slot becomes one row,
// and the rows from one read go to the text buffer together (or are
// dropped together if it is full, so no half row ever reaches the card).
static void sensor_drain(void) {
    // One read from INT_STATUS_1 (0x1D) to FIFO_LENGTH_1 (0x25): the full
    // flag and the length together. The registers between are only read.
    uint8_t st[9];
    if(!reg_read(REG_INT_STATUS_1, st, sizeof(st))) {
        g_i2c_errors++;
        return;
    }
    size_t len = st[7] | ((size_t)(st[8] & 0x3F) << 8);
    // The flag is the sensor's own; the length test backs it up.
    if((st[0] & 0x01) || len + 2 * FRAME_BYTES > FIFO_BYTES) g_fifo_full++;

    size_t frames = len / FRAME_BYTES;
    const bool rec = (g_state == StateRecording);
    const uint32_t ms = millis() - g_rec_start_ms;

    while(frames > 0) {
        size_t n = frames < FRAMES_PER_READ ? frames : FRAMES_PER_READ;
        uint8_t buf[FRAMES_PER_READ * FRAME_BYTES];
        if(!reg_read(REG_FIFO_DATA, buf, n * FRAME_BYTES)) {
            g_i2c_errors++;
            return;
        }
        frames -= n;

        char text[FRAMES_PER_READ * 72];
        size_t used = 0;
        for(size_t i = 0; i < n; i++) {
            const uint8_t* f = buf + i * FRAME_BYTES;
            bool gyr_dummy = is_dummy(f, 0x02);
            bool acc_dummy = is_dummy(f + 6, 0x01);
            float a[3], g[3];
            for(int k = 0; k < 3; k++) {
                a[k] = le16(f + 6 + 2 * k) * ACC_MG_PER_COUNT;
                g[k] = le16(f + 2 * k) * GYR_DPS_PER_COUNT;
            }
            if(acc_dummy) {
                g_dummy_acc++;
            } else {
                for(int k = 0; k < 3; k++) g_sum[k] += a[k];
                g_sum_n[0]++;
            }
            if(gyr_dummy) {
                g_dummy_gyr++;
            } else {
                for(int k = 0; k < 3; k++) g_sum[3 + k] += g[k];
                g_sum_n[1]++;
            }
            g_rate_count++;
            if(!rec) continue;

            char row[80];
            int w = snprintf(row, sizeof(row), "%lu,%lu", (unsigned long)g_samples, (unsigned long)ms);
            w += fmt_three(row + w, sizeof(row) - w, acc_dummy, a, ",%.0f,%.0f,%.0f");
            w += fmt_three(row + w, sizeof(row) - w, gyr_dummy, g, ",%.2f,%.2f,%.2f");
            if(w > 0 && (size_t)w + 1 < sizeof(row) && used + w + 1 <= sizeof(text)) {
                memcpy(text + used, row, w);
                used += w;
                text[used++] = '\n';
            }
            g_samples++;
        }
        if(rec && used > 0) {
            if(xStreamBufferSpacesAvailable(g_stream) >= used) {
                xStreamBufferSend(g_stream, text, used, 0);
            } else {
                g_dropped_samples += n;
            }
        }
    }
}

// ── Clock ───────────────────────────────────────────────────────────────

// The build date as digits (YYYYMMDD), to start the clock entry with.
static void build_date_digits(char* out) {
    static const char* const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
    const char* d = __DATE__;  // "Nov 29 2026"
    int month = 1;
    for(int m = 0; m < 12; m++) {
        if(strncmp(MONTHS + 3 * m, d, 3) == 0) month = m + 1;
    }
    int day = atoi(d + 4);
    snprintf(out, 9, "%.4s%02d%02d", d + 7, month, day);
}

static int digits_field(int from, int count) {
    int v = 0;
    for(int i = from; i < from + count; i++) v = v * 10 + (g_digits[i] - '0');
    return v;
}

// Sets the clock from the typed digits (UK local time), at the moment Enter
// is pressed. Needs at least YYYYMMDDHHMM; the seconds default to 00.
static bool clock_set_from_digits(void) {
    size_t n = strlen(g_digits);
    if(n != 12 && n != 14) {
        g_clock_msg = "Type at least the hours and minutes";
        return false;
    }
    struct tm t = {};
    t.tm_year = digits_field(0, 4) - 1900;
    t.tm_mon = digits_field(4, 2) - 1;
    t.tm_mday = digits_field(6, 2);
    t.tm_hour = digits_field(8, 2);
    t.tm_min = digits_field(10, 2);
    t.tm_sec = n == 14 ? digits_field(12, 2) : 0;
    t.tm_isdst = -1;  // let the time-zone rule decide GMT or BST
    struct tm want = t;
    time_t utc = mktime(&t);
    // mktime() moves fields that are out of range (31 April becomes 1 May):
    // a change means the typed date or time doesn't exist.
    if(utc == (time_t)-1 || t.tm_year != want.tm_year || t.tm_mon != want.tm_mon ||
       t.tm_mday != want.tm_mday || t.tm_min != want.tm_min || t.tm_sec != want.tm_sec ||
       t.tm_year < 2025 - 1900) {
        g_clock_msg = "That date or time doesn't exist";
        return false;
    }
    struct timeval tv = {utc, 0};
    settimeofday(&tv, nullptr);
    g_clock_set = true;
    Serial.printf("[Motion] clock set by hand: %s", ctime(&utc));
    return true;
}

// "2026-11-29_14-32-05" for file names, or "2026-11-29T14:32:05+00:00"
// (ISO 8601 with the UK offset) for the header.
static void clock_text(char* out, size_t len, bool for_name) {
    time_t now = time(nullptr);
    struct tm lt;
    localtime_r(&now, &lt);
    if(for_name) {
        strftime(out, len, "%Y-%m-%d_%H-%M-%S", &lt);
    } else {
        size_t w = strftime(out, len, "%Y-%m-%dT%H:%M:%S", &lt);
        snprintf(out + w, len - w, "%s", lt.tm_isdst > 0 ? "+01:00" : "+00:00");
    }
}

// ── SD card ─────────────────────────────────────────────────────────────

static bool sd_mount(void) {
    int cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    SPI.begin(M5.getPin(m5::pin_name_t::sd_spi_sclk), M5.getPin(m5::pin_name_t::sd_spi_miso),
              M5.getPin(m5::pin_name_t::sd_spi_mosi), cs);
    if(!SD.begin(cs, SPI, SD_HZ, MOUNT)) return false;
    return mkdir(LOG_DIR, 0777) == 0 || errno == EEXIST;
}

static bool write_all(int fd, const char* p, size_t len) {
    while(len > 0) {
        ssize_t n = write(fd, p, len);
        if(n <= 0) return false;
        p += n;
        len -= (size_t)n;
    }
    return true;
}

// Takes text from the buffer and writes it to the card in pieces of up to
// 4 KB, at least once a second, and saves the file (fsync) every 2 s, so a
// flat battery loses at most a few seconds. On a close request it writes
// what is left, saves and closes.
static void writer_task(void*) {
    static char chunk[4096];
    size_t fill = 0;
    uint32_t last_write = millis();
    uint32_t last_sync = millis();
    for(;;) {
        fill += xStreamBufferReceive(g_stream, chunk + fill, sizeof(chunk) - fill, pdMS_TO_TICKS(100));
        int fd = g_fd.load();
        uint32_t now = millis();
        bool closing = g_close_req.load() && xStreamBufferIsEmpty(g_stream) == pdTRUE;
        if(fd < 0) {
            fill = 0;
            continue;
        }
        if(fill > 0 && (fill == sizeof(chunk) || now - last_write >= 1000 || closing)) {
            uint32_t t0 = millis();
            if(!write_all(fd, chunk, fill)) g_write_errors++;
            uint32_t dt = millis() - t0;
            if(dt > g_write_peak_ms.load()) g_write_peak_ms.store(dt);
            fill = 0;
            last_write = now;
        }
        if(now - last_sync >= 2000 || closing) {
            if(fsync(fd) != 0) g_write_errors++;
            last_sync = now;
        }
        if(closing) {
            if(close(fd) != 0) g_write_errors++;
            g_fd.store(-1);
            g_close_req.store(false);
        }
    }
}

// Sends a header or "# End" line whole, waiting up to 10 s for room.
// False if it couldn't (the card has been stuck for that long).
static bool send_text(const char* text) {
    size_t len = strlen(text);
    return xStreamBufferSend(g_stream, text, len, pdMS_TO_TICKS(10000)) == len;
}

static void mac_text(char* out, size_t len) {
    uint8_t m[6] = {0};
    esp_read_mac(m, ESP_MAC_WIFI_STA);
    snprintf(out, len, "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
}

// The next log number: one more than the highest motion_NNNN file there.
static unsigned next_log_number(void) {
    unsigned top = 0;
    DIR* d = opendir(LOG_DIR);
    if(!d) return 1;
    while(struct dirent* e = readdir(d)) {
        unsigned n = 0;
        if(sscanf(e->d_name, "motion_%u", &n) == 1 && n > top) top = n;
    }
    closedir(d);
    return top + 1;
}

static bool start_recording(void) {
    char when[32];
    if(g_clock_set) {
        clock_text(when, sizeof(when), true);
    } else {
        snprintf(when, sizeof(when), "nodate");
    }
    // O_EXCL never overwrites an existing file; a clash moves to the next
    // number.
    int fd = -1;
    unsigned n = next_log_number();
    for(int tries = 0; tries < 10 && fd < 0; tries++, n++) {
        snprintf(g_name, sizeof(g_name), "motion_%04u_%s.csv", n, when);
        char path[96];
        snprintf(path, sizeof(path), "%s/%s", LOG_DIR, g_name);
        fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666);
        if(fd < 0 && errno != EEXIST) break;
    }
    if(fd < 0) {
        g_name[0] = '\0';
        return false;
    }

    g_samples = 0;
    g_dropped_samples = 0;
    g_fifo_full = 0;
    g_dummy_acc = 0;
    g_dummy_gyr = 0;
    g_i2c_errors = 0;
    g_end_lost = false;
    g_write_errors.store(0);
    g_write_peak_ms.store(0);
    // The text buffer is already empty: the last log only finished once the
    // writer had taken all of it, and nothing is sent between logs.

    // Start with an empty sensor memory, so sample 0 is the first reading
    // after the key press.
    reg_write(REG_CMD, CMD_FIFO_FLUSH);
    g_rec_start_ms = millis();
    char start[40];
    if(g_clock_set) {
        clock_text(start, sizeof(start), false);
    } else {
        snprintf(start, sizeof(start), "none (clock not set)");
    }
    g_fd.store(fd);

    char mac[24];
    mac_text(mac, sizeof(mac));
    char head[1024];
    snprintf(head, sizeof(head),
             "# Motion test log\n"
             "# Firmware:%s\n"
             "# HardwareAddress:%s\n"
             "# StartTime:%s\n"
             "# Clock:typed in by hand at start-up; the Cardputer's clock drifts a few seconds a day\n"
             "# Sensor:BMI270 at 0x%02X, %d Hz, accel +-16 g, gyro +-2000 dps (low-noise), normal bandwidth\n"
             "# sample = reading number from 0; about sample / %d s after StartTime, by the sensor's own clock\n"
             "# ms = device clock (ms since start) when the reading was taken off the sensor; readings taken together share it\n"
             "# ax/ay/az = acceleration in mg (1000 = the pull of gravity); gx/gy/gz = turning in degrees per second; the sensor's own axes\n"
             "# Empty fields: the sensor had no new reading of that kind for that slot\n"
             "sample,ms,ax_mg,ay_mg,az_mg,gx_dps,gy_dps,gz_dps\n",
             FIRMWARE, mac, start, g_addr, RATE_HZ, RATE_HZ);
    if(!send_text(head)) g_write_errors++;
    g_state = StateRecording;
    Serial.printf("[Motion] recording %s\n", g_name);
    return true;
}

static void stop_recording(void) {
    char tail[320];
    snprintf(tail, sizeof(tail),
             "# End:samples=%lu,duration_ms=%lu,dropped_samples=%lu,fifo_full=%lu,no_accel=%lu,no_gyro=%lu,"
             "i2c_errors=%lu,write_errors=%lu,write_peak_ms=%lu\n",
             (unsigned long)g_samples, (unsigned long)(millis() - g_rec_start_ms),
             (unsigned long)g_dropped_samples, (unsigned long)g_fifo_full, (unsigned long)g_dummy_acc,
             (unsigned long)g_dummy_gyr, (unsigned long)g_i2c_errors, (unsigned long)g_write_errors.load(),
             (unsigned long)g_write_peak_ms.load());
    if(!send_text(tail)) {
        g_end_lost = true;
        Serial.println("[Motion] warning: the card was stuck; the # End line was not written");
    }
    g_close_req.store(true);
    g_state = StateSaving;
    Serial.printf("[Motion] stopping: %s", tail);
}

// ── Keyboard ────────────────────────────────────────────────────────────
// Copy of keys_unstick_poll() in ../cardputer/src/keys.cpp, which explains
// why: the ADV's keyboard chip can be left with its "events waiting" line
// held low, and then no key is read until it is restarted.
static void keys_unstick_poll(void) {
    static const int KEY_INT_PIN = 11;
    static uint32_t low_passes = 0;
    static uint32_t low_since_ms = 0;
    if(M5.getBoard() != m5::board_t::board_M5CardputerADV) return;
    if(digitalRead(KEY_INT_PIN) != LOW) {
        low_passes = 0;
        return;
    }
    if(low_passes++ == 0) low_since_ms = millis();
    if(low_passes < 20 || millis() - low_since_ms < 100) return;
    low_passes = 0;
    detachInterrupt(digitalPinToInterrupt(KEY_INT_PIN));
    M5Cardputer.Keyboard.begin();
    M5Cardputer.Keyboard.updateKeyList();
    M5Cardputer.Keyboard.updateKeysState();
}

static void set_brightness(int level) {
    g_bright = level;
    M5Cardputer.Display.setBrightness(BRIGHTNESS[level]);
}

static void start_clock_entry(void) {
    build_date_digits(g_digits);
    g_clock_msg = "";
    g_state = StateSetClock;
}

static bool has_char(const Keyboard_Class::KeysState& st, char a, char b) {
    for(char c : st.word) {
        if(c == a || c == b) return true;
    }
    return false;
}

static void handle_keys(void) {
    if(!(M5Cardputer.Keyboard.isChange() && M5Cardputer.Keyboard.isPressed())) return;
    const auto& st = M5Cardputer.Keyboard.keysState();

    // With the screen off, a key only turns it back on, so a press in the
    // dark can't stop a log by mistake.
    if(BRIGHTNESS[g_bright] == 0) {
        set_brightness(0);
        return;
    }

    if(g_state == StateSetClock) {
        size_t n = strlen(g_digits);
        if(has_char(st, '`', '~')) {
            g_state = StateReady;  // skip: logs are "nodate"
        } else if(st.enter) {
            if(clock_set_from_digits()) g_state = StateReady;
        } else if(st.del) {
            if(n > 0) g_digits[n - 1] = '\0';
            g_clock_msg = "";
        } else {
            for(char c : st.word) {
                if(c >= '0' && c <= '9' && n < 14) {
                    g_digits[n++] = c;
                    g_digits[n] = '\0';
                }
            }
            g_clock_msg = "";
        }
        return;
    }

    if(has_char(st, 'd', 'D')) {
        set_brightness((g_bright + 1) % 3);
        return;
    }
    if(st.enter && g_sensor_ok && g_sd_ok) {
        if(g_state == StateReady) {
            if(!start_recording()) Serial.println("[Motion] could not create a file");
        } else if(g_state == StateRecording) {
            stop_recording();
        }
        return;
    }
    if(g_state == StateReady && has_char(st, 't', 'T')) start_clock_entry();
}

// ── Screen ──────────────────────────────────────────────────────────────

static const int LINE = 16;

static void draw_clock_entry(void) {
    // Show the digits typed so far in place, with '_' for the rest.
    static const char* const MASK = "____-__-__ __:__:__";
    char shown[20];
    strcpy(shown, MASK);
    size_t n = strlen(g_digits);
    for(size_t i = 0, d = 0; shown[i] && d < n; i++) {
        if(shown[i] == '_') shown[i] = g_digits[d++];
    }
    int y = 0;
    canvas.drawString("Set the clock (UK time)", 0, y);
    y += LINE + 4;
    canvas.setTextColor(TFT_YELLOW);
    canvas.drawString(shown, 0, y);
    canvas.setTextColor(TFT_WHITE);
    y += LINE + 4;
    canvas.drawString("Type the time, then press Enter", 0, y);
    y += LINE;
    canvas.drawString("when your phone shows it.", 0, y);
    y += LINE;
    canvas.setTextColor(TFT_DARKGREY);
    canvas.drawString("Del: back   Esc: skip (no date)", 0, y);
    y += LINE;
    canvas.setTextColor(TFT_RED);
    canvas.drawString(g_clock_msg, 0, y);
}

static void draw_status(void) {
    for(int s = 0; s < 2; s++) {
        if(g_sum_n[s] == 0) continue;
        for(int k = 3 * s; k < 3 * s + 3; k++) {
            g_show[k] = (float)(g_sum[k] / g_sum_n[s]);
            g_sum[k] = 0;
        }
        g_sum_n[s] = 0;
    }
    float mag = sqrtf(g_show[0] * g_show[0] + g_show[1] * g_show[1] + g_show[2] * g_show[2]);
    // Angle of the pull of gravity from the sensor's +z axis: 0 or 180 when
    // the Cardputer lies flat, 90 on its edge.
    float tilt = mag > 100.0f ? acosf(fmaxf(-1.0f, fminf(1.0f, g_show[2] / mag))) * 57.29578f : 0.0f;

    int y = 0;
    char line[64];
    const char* state = "READY";
    uint16_t state_col = TFT_GREEN;
    if(!g_sensor_ok) {
        state = g_addr ? "SENSOR SETUP FAILED" : "NO SENSOR";
        state_col = TFT_RED;
    } else if(!g_sd_ok) {
        state = "NO SD CARD";
        state_col = TFT_RED;
    } else if(g_state == StateRecording) {
        uint32_t s = (millis() - g_rec_start_ms) / 1000;
        snprintf(line, sizeof(line), "REC %02lu:%02lu:%02lu", (unsigned long)(s / 3600),
                 (unsigned long)(s / 60 % 60), (unsigned long)(s % 60));
        state = line;
        state_col = TFT_RED;
    } else if(g_state == StateSaving) {
        state = "SAVING...";
        state_col = TFT_YELLOW;
    }
    if(g_clock_set) {
        char now[24];
        time_t t = time(nullptr);
        struct tm lt;
        localtime_r(&t, &lt);
        strftime(now, sizeof(now), "%H:%M:%S", &lt);
        canvas.drawString(now, 0, y);
    } else {
        canvas.setTextColor(TFT_DARKGREY);
        canvas.drawString("no clock", 0, y);
        canvas.setTextColor(TFT_WHITE);
    }
    canvas.setTextColor(state_col);
    canvas.drawRightString(state, canvas.width() - 1, y);
    canvas.setTextColor(TFT_WHITE);
    y += LINE;

    if(g_end_lost && g_state == StateReady) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("Last log: # End line missing", 0, y);
        canvas.setTextColor(TFT_WHITE);
    } else {
        canvas.drawString(g_name[0] ? g_name : "Enter: start / stop", 0, y);
    }
    y += LINE;

    snprintf(line, sizeof(line), "|a| %.3f g   tilt %3.0f deg", mag / 1000.0f, tilt);
    canvas.drawString(line, 0, y);
    y += LINE;
    snprintf(line, sizeof(line), "a  %6.0f %6.0f %6.0f mg", g_show[0], g_show[1], g_show[2]);
    canvas.drawString(line, 0, y);
    y += LINE;
    snprintf(line, sizeof(line), "g  %6.1f %6.1f %6.1f dps", g_show[3], g_show[4], g_show[5]);
    canvas.drawString(line, 0, y);
    y += LINE;
    snprintf(line, sizeof(line), "%lu/s   rows %lu", (unsigned long)g_rate_shown, (unsigned long)g_samples);
    canvas.drawString(line, 0, y);
    y += LINE;

    uint32_t problems = g_dropped_samples + g_fifo_full + g_i2c_errors + g_write_errors.load();
    snprintf(line, sizeof(line), "lost %lu full %lu bus %lu sd %lu", (unsigned long)g_dropped_samples,
             (unsigned long)g_fifo_full, (unsigned long)g_i2c_errors, (unsigned long)g_write_errors.load());
    canvas.setTextColor(problems ? TFT_RED : TFT_DARKGREY);
    canvas.drawString(line, 0, y);
    y += LINE;

    canvas.setTextColor(TFT_DARKGREY);
    int bat = M5.Power.getBatteryLevel();
    int w = snprintf(line, sizeof(line), "D: screen  T: clock");
    if(bat >= 0 && w > 0) snprintf(line + w, sizeof(line) - w, "  bat %d%%", bat);
    canvas.drawString(line, 0, y);
}

static void draw_screen(void) {
    if(BRIGHTNESS[g_bright] == 0) return;  // screen off: don't spend time drawing
    canvas.fillSprite(TFT_BLACK);
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);
    if(g_state == StateSetClock) {
        draw_clock_entry();
    } else {
        draw_status();
    }
    canvas.pushSprite(0, 0);
}

// ── Start-up and main loop ──────────────────────────────────────────────

void setup() {
    auto cfg = M5.config();
    M5Cardputer.begin(cfg, true);
    M5Cardputer.Display.setRotation(0);
    set_brightness(0);
    canvas.createSprite(M5Cardputer.Display.width(), M5Cardputer.Display.height());

    Serial.begin(115200);
    Serial.setTxTimeoutMs(0);  // don't stall when no computer is listening
    Serial.printf("[Motion] %s\n", FIRMWARE);

    setenv("TZ", UK_TZ, 1);
    tzset();

    sensor_begin();
    g_sd_ok = sd_mount();
    g_stream = xStreamBufferCreate(STREAM_BYTES, 1);
    if(!g_stream || xTaskCreatePinnedToCore(writer_task, "sd_write", 4096, nullptr, 1, nullptr, 0) != pdPASS) {
        g_sd_ok = false;
    }
    Serial.printf("[Motion] sensor 0x%02X %s, sd %s\n", g_addr, g_sensor_ok ? "ok" : "FAILED",
                  g_sd_ok ? "ok" : "FAILED");
    start_clock_entry();
    draw_screen();
}

void loop() {
    static uint32_t last_drain_ms = 0;
    static uint32_t last_draw_ms = 0;
    static uint32_t last_second_ms = 0;

    M5Cardputer.update();
    keys_unstick_poll();
    uint32_t now = millis();

    if(g_sensor_ok && now - last_drain_ms >= 10) {
        last_drain_ms = now;
        sensor_drain();
    }

    handle_keys();
    if(g_state == StateSaving && g_fd.load() < 0) {
        g_state = StateReady;
        Serial.printf("[Motion] saved %s\n", g_name);
    }

    if(now - last_second_ms >= 1000) {
        last_second_ms = now;
        g_rate_shown = g_rate_count;
        g_rate_count = 0;
        Serial.printf("[Motion] %lu/s rows %lu lost %lu full %lu no_acc %lu no_gyr %lu bus %lu sd %lu peak %lu ms\n",
                      (unsigned long)g_rate_shown, (unsigned long)g_samples, (unsigned long)g_dropped_samples,
                      (unsigned long)g_fifo_full, (unsigned long)g_dummy_acc, (unsigned long)g_dummy_gyr,
                      (unsigned long)g_i2c_errors, (unsigned long)g_write_errors.load(),
                      (unsigned long)g_write_peak_ms.load());
    }
    if(now - last_draw_ms >= 250) {
        last_draw_ms = now;
        draw_screen();
    }
    delay(1);
}
