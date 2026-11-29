// Sound logger: a small test firmware for a bare Cardputer ADV. It measures
// how loud it is around the Cardputer with the built-in microphone and
// saves the levels to the SD card, ten rows a second, to find out whether
// sound is worth adding to the main firmware. See README.md in this folder.
//
// Only loudness numbers are saved, never the sound itself, so no speech
// can be listened back to.
//
// How the sound gets measured without gaps:
//   - The microphone runs all the time at 48000 samples a second. M5Unified
//     fills our 100 ms buffers in turn (it holds two requests, and starts
//     the second the moment the first is full).
//   - A task of its own takes each full buffer, hands M5Unified the next
//     one first, and only then works out the levels (sound_level.c). So
//     the microphone always has a buffer to fill.
//   - The levels go to the main loop, which shows them and, while logging,
//     turns them into text for a 16 KB buffer. A second task writes that to
//     the card, so a slow card write never holds anything up.
//
// The Cardputer has no clock chip, and this logger doesn't ask for the
// time, so logs are numbered only.

#include <M5Cardputer.h>
#include <SD.h>
#include <SPI.h>
#include <dirent.h>
#include <driver/gpio.h>
#include <errno.h>
#include <esp_mac.h>
#include <fcntl.h>
#include <freertos/queue.h>
#include <freertos/stream_buffer.h>
#include <math.h>
#include <soc/gpio_reg.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>

#include "sound_level.h"

#ifndef SOUND_GIT_REV
#define SOUND_GIT_REV "unknown"
#endif

static const char* const FIRMWARE = "sound-logger 0.1 (" SOUND_GIT_REV ")";

// ── Files ───────────────────────────────────────────────────────────────
// Saved next to the main firmware's recordings, so its Wi-Fi Files page
// and USB drive mode can fetch them: /sd/biomapping/sound_0001.csv
static const char* const MOUNT = "/sd";
static const char* const LOG_DIR = "/sd/biomapping";
static const uint32_t SD_HZ = 25000000;

// ── Microphone ──────────────────────────────────────────────────────────
// 48000 samples a second: at 16000 the A-weighting falls 5 dB short at
// 6 kHz (sound_level.h). The ADV's speaker already runs its sound chip at
// 48000.
static const uint32_t RATE_HZ = 48000;
static const size_t BLOCK = RATE_HZ / 10;  // 100 ms
static const size_t NBUF = 3;  // one being measured, two with M5Unified

// The ADV's sound chip (ES8311) on the internal wire bus. M5Unified sets it
// up for the microphone in Mic.begin() with the analog gain at its lowest
// (0 dB). A quiet room would then sit close to the chip's own noise, so the
// gain is raised to +21 dB, the setting M5Unified uses for the same chip on
// another M5 device ("SNR plateaus by this level"). Register numbers are
// from the ES8311 datasheet.
static const uint8_t ES8311_ADDR = 0x18;
static const gpio_num_t MIC_DATA_PIN = GPIO_NUM_46;  // sound chip ASDOUT -> ESP32
static const uint8_t REG_ADC_PGA = 0x14;   // bit 4: microphone input; bits 3:0: gain, 3 dB a step
static const uint8_t REG_ADC_SCALE = 0x16;   // bits 2:0: extra digital gain, 6 dB a step
static const uint8_t REG_ADC_VOLUME = 0x17;  // 0xBF = 0 dB
static const uint8_t REG_ADC_ALC = 0x18;     // bit 7: automatic level control (0 = off)
static const uint8_t REG_ADC_HPF = 0x1C;
static const int PGA_STEPS = 7;              // 7 x 3 dB = +21 dB
static const uint8_t ADC_PGA = 0x10 | PGA_STEPS;
// Automatic level control would turn quiet sounds up and loud ones down,
// which is exactly what a level meter must not do. Off is the chip's
// power-on setting; written anyway so the log can say so for certain.
static const uint8_t ADC_ALC_OFF = 0x00;
// Extra digital gain of +12 dB. Without it a quiet room moves the samples
// by only 1 or 2 steps, too coarse to measure; with it the loudest sound
// that fits is still about 105 dB SPL. M5Unified leaves this register
// alone, and the chip keeps whatever an earlier program wrote for as long as
// it has power (USB keeps it powered even with the switch off), so it is
// always set here.
static const int SCALE_STEPS = 2;  // 2 x 6 dB = +12 dB
static const uint8_t ADC_SCALE = SCALE_STEPS;
static const uint32_t CODEC_I2C_HZ = 100000;

// The screen shows rough real-world dB (dB SPL); the log keeps dB below full
// scale. From the datasheets: the microphone gives -38 dBV at 94 dB SPL
// (1 Pa), the chip adds +21 dB analog and +12 dB digital gain, and it clips
// at about 2 V rms (+6 dBV). So a full-scale tone is
// 94 + 38 - 21 - 12 + 6 = 105 dB SPL. Good to a few dB; README check 3 tests
// it against a phone sound meter.
static const float SPL_AT_FULL_SCALE = 94.0f + 38.0f - PGA_STEPS * 3 - SCALE_STEPS * 6 + 6.0f;
// One sample at the limit is the tip of a full-scale tone, 3 dB above its level.
static const float PEAK_SPL_AT_FULL_SCALE = SPL_AT_FULL_SCALE + 3.0f;

// ── State ───────────────────────────────────────────────────────────────
static M5Canvas canvas(&M5Cardputer.Display);

static bool g_mic_ok = false;  // started, and the gain read back as written
static bool g_sd_ok = false;
static uint8_t g_codec[5] = {0};  // REG 0x14, 0x16, 0x17, 0x18, 0x1C as read back

// Microphone buffers, and the full ones waiting to be measured.
static int16_t g_buf[NBUF][BLOCK];
static QueueHandle_t g_filled = nullptr;

// One measured block, from the sound task to the main loop.
struct BlockResult {
    uint32_t seq;  // block number since start-up
    uint32_t at_ms;  // device clock when it was measured
    SoundLevelBlock level;
};
static QueueHandle_t g_results = nullptr;

// Counted by the sound task.
static std::atomic<uint32_t> g_mic_gaps{0};    // times the microphone had no buffer (sound missed)
static std::atomic<uint32_t> g_mic_errors{0};  // buffers M5Unified refused, or full ones we couldn't take
static std::atomic<uint32_t> g_lost_blocks{0};  // measured blocks the main loop had no room for
// The raw samples' lowest and highest values in the last block, for the
// serial status line (to see what the microphone really sends).
static std::atomic<int32_t> g_raw_min{0}, g_raw_max{0};

static StreamBufferHandle_t g_stream = nullptr;
static const size_t STREAM_BYTES = 16 * 1024;

// Shared with the writer task.
static std::atomic<int> g_fd{-1};
static std::atomic<bool> g_close_req{false};
static std::atomic<uint32_t> g_write_errors{0};
static std::atomic<uint32_t> g_write_peak_ms{0};

enum State { StateReady, StateRecording, StateSaving };
static State g_state = StateReady;
static char g_name[40] = "";
static uint32_t g_rec_start_ms = 0;
static bool g_end_lost = false;  // the last log's "# End" line didn't fit

// Counts for the current log (shown on screen and in the "# End" line).
static uint32_t g_rows = 0;
static uint32_t g_dropped_rows = 0;  // rows the text buffer had no room for
static uint32_t g_first_seq = 0;     // block number of the log's first row
static bool g_have_first = false;
static uint32_t g_log_clipped = 0;   // clipped samples in this log
static uint32_t g_start_gaps = 0, g_start_errors = 0, g_start_lost = 0;

// Screen read-outs: the last second (10 blocks), averaged by energy.
static const int SHOW_BLOCKS = 10;
static double g_ring_a[SHOW_BLOCKS] = {0}, g_ring_z[SHOW_BLOCKS] = {0};
static float g_ring_peak[SHOW_BLOCKS] = {0};
static uint32_t g_ring_clip[SHOW_BLOCKS] = {0};
static int g_ring_pos = 0, g_ring_fill = 0;
static bool g_last_silent = true;
static uint32_t g_blocks_count = 0, g_blocks_shown = 0;  // blocks a second

// Screen brightness, stepped with D: bright, dim, off.
static const uint8_t BRIGHTNESS[] = {80, 16, 0};
static int g_bright = 0;

// ── Microphone ──────────────────────────────────────────────────────────

// Called by M5Unified's microphone task when a buffer is full. Kept short:
// it only passes the buffer on.
static void on_buffer_full(void*, void* data, size_t) {
    int16_t* p = static_cast<int16_t*>(data);
    if(xQueueSend(g_filled, &p, 0) != pdTRUE) g_mic_errors++;
}

// Keeps M5Unified holding two buffers. Buffers go round in turn, so the
// one being measured is never handed back while in use: at most two are
// with M5Unified, and the third is ours.
static size_t g_next_buf = 0;
static void top_up(void) {
    while(M5Cardputer.Mic.isRecording() < 2) {
        if(!M5Cardputer.Mic.record(g_buf[g_next_buf], BLOCK)) {
            g_mic_errors++;
            return;
        }
        g_next_buf = (g_next_buf + 1) % NBUF;
    }
}

static void sound_task(void*) {
    static SoundLevel meter;
    sound_level_init(&meter, (float)RATE_HZ);
    uint32_t seq = 0;
    top_up();
    for(;;) {
        int16_t* p = nullptr;
        if(xQueueReceive(g_filled, &p, pdMS_TO_TICKS(1000)) != pdTRUE) {
            // Nothing for a second: the microphone has stopped. Start it again.
            g_mic_gaps++;
            top_up();
            continue;
        }
        // Next buffer first, so the microphone never waits on the maths.
        // With nothing left queued, the microphone has already missed sound.
        if(M5Cardputer.Mic.isRecording() == 0) g_mic_gaps++;
        top_up();

        int16_t lo = p[0], hi = p[0];
        for(size_t i = 1; i < BLOCK; i++) {
            if(p[i] < lo) lo = p[i];
            if(p[i] > hi) hi = p[i];
        }
        g_raw_min.store(lo);
        g_raw_max.store(hi);

        BlockResult r;
        sound_level_add(&meter, p, BLOCK);
        sound_level_take(&meter, &r.level);
        r.seq = seq++;
        r.at_ms = millis();
        if(xQueueSend(g_results, &r, 0) != pdTRUE) g_lost_blocks++;
    }
}

static bool codec_read(uint8_t reg, uint8_t* v) {
    return M5.In_I2C.readRegister(ES8311_ADDR, reg, v, 1, CODEC_I2C_HZ);
}

static bool mic_begin(void) {
    M5Cardputer.Speaker.end();  // the speaker and microphone share the sound chip

    // M5Unified sets pin 46 as an output and drives it high at start-up (it
    // keeps the power on for some other M5 boards), and doesn't give it back
    // on the Cardputer. Here pin 46 carries the microphone's samples from the
    // sound chip. The sound driver only switches the pin's input on, so the
    // ESP32 would read its own high output: every sample -1, a flat line.
    const bool was_output = REG_READ(GPIO_ENABLE1_REG) & (1u << (MIC_DATA_PIN - 32));
    gpio_set_direction(MIC_DATA_PIN, GPIO_MODE_INPUT);
    gpio_pulldown_en(MIC_DATA_PIN);  // what it starts up with
    Serial.printf("[Sound] pin 46 %s\n", was_output ? "was held high as an output: released" : "was already free");

    auto cfg = M5Cardputer.Mic.config();
    cfg.sample_rate = RATE_HZ;
    // M5Unified scales each sample by magnification / (2 x over_sampling):
    // 2 and 1 leave the samples as the chip sends them.
    cfg.over_sampling = 1;
    cfg.magnification = 2;
    cfg.noise_filter_level = 0;  // its smoothing would cut high sounds
    cfg.dma_buf_len = 256;       // 8 x 256 samples: about 43 ms of slack
    cfg.dma_buf_count = 8;
    M5Cardputer.Mic.config(cfg);
    M5Cardputer.Mic.setBufferReleaseCallback(nullptr, on_buffer_full);
    if(!M5Cardputer.Mic.begin()) {
        Serial.println("[Sound] microphone did not start");
        return false;
    }

    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_PGA, ADC_PGA, CODEC_I2C_HZ);
    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_SCALE, ADC_SCALE, CODEC_I2C_HZ);
    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_ALC, ADC_ALC_OFF, CODEC_I2C_HZ);
    const uint8_t regs[5] = {REG_ADC_PGA, REG_ADC_SCALE, REG_ADC_VOLUME, REG_ADC_ALC, REG_ADC_HPF};
    bool ok = true;
    for(int i = 0; i < 5; i++) ok &= codec_read(regs[i], &g_codec[i]);
    Serial.printf("[Sound] codec 14=%02X 16=%02X 17=%02X 18=%02X 1C=%02X\n", g_codec[0], g_codec[1], g_codec[2],
                  g_codec[3], g_codec[4]);
    if(!ok || g_codec[0] != ADC_PGA || (g_codec[1] & 0x07) != ADC_SCALE || (g_codec[3] & 0x80)) {
        Serial.println("[Sound] codec settings did not take");
        return false;
    }
    return true;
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

// The next log number: one more than the highest sound_NNNN file there.
static unsigned next_log_number(void) {
    unsigned top = 0;
    DIR* d = opendir(LOG_DIR);
    if(!d) return 1;
    while(struct dirent* e = readdir(d)) {
        unsigned n = 0;
        if(sscanf(e->d_name, "sound_%u", &n) == 1 && n > top) top = n;
    }
    closedir(d);
    return top + 1;
}

static bool start_recording(void) {
    // O_EXCL never overwrites an existing file; a clash moves to the next
    // number.
    int fd = -1;
    unsigned n = next_log_number();
    for(int tries = 0; tries < 10 && fd < 0; tries++, n++) {
        snprintf(g_name, sizeof(g_name), "sound_%04u.csv", n);
        char path[80];
        snprintf(path, sizeof(path), "%s/%s", LOG_DIR, g_name);
        fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666);
        if(fd < 0 && errno != EEXIST) break;
    }
    if(fd < 0) {
        g_name[0] = '\0';
        return false;
    }

    g_rows = 0;
    g_dropped_rows = 0;
    g_have_first = false;
    g_log_clipped = 0;
    g_end_lost = false;
    g_start_gaps = g_mic_gaps.load();
    g_start_errors = g_mic_errors.load();
    g_start_lost = g_lost_blocks.load();
    g_write_errors.store(0);
    g_write_peak_ms.store(0);
    // The text buffer is already empty: the last log only finished once the
    // writer had taken all of it, and nothing is sent between logs.
    g_rec_start_ms = millis();
    g_fd.store(fd);

    char mac[24];
    mac_text(mac, sizeof(mac));
    char head[1600];
    snprintf(head, sizeof(head),
             "# Sound level test log\n"
             "# Firmware:%s\n"
             "# HardwareAddress:%s\n"
             "# StartTime:none (this logger has no clock)\n"
             "# Microphone:built-in, ES8311 sound chip, %lu samples a second, analog gain +%d dB, digital gain +%d dB, "
             "automatic level control off; codec 14=%02X 16=%02X 17=%02X 18=%02X 1C=%02X\n"
             "# Levels:dB relative to full scale (0 = the loudest pure tone the microphone can take "
             "without clipping); not calibrated. The screen adds %.0f to la_db and lz_db (%.0f to peak_db) "
             "for rough real-world dB (dB SPL), worked out from the datasheets\n"
             "# Only levels are saved, never the sound itself\n"
             "# block = 100 ms block number from 0, by the microphone's clock (%lu samples each)\n"
             "# ms = device clock (ms since the log started) when the block was measured, just after it ended\n"
             "# la_db = A-weighted level over the block (how loud it sounds to people)\n"
             "# lz_db = unweighted level over the block, above 10 Hz (low rumble, wind and handling count fully)\n"
             "# peak_db = loudest single sample in the block\n"
             "# clipped = samples at the limit in the block (more than 0: too loud for the microphone)\n"
             "# Empty fields: the microphone sent only zeros (it warms up for about a second after start-up)\n"
             "block,ms,la_db,lz_db,peak_db,clipped\n",
             FIRMWARE, mac, (unsigned long)RATE_HZ, PGA_STEPS * 3, SCALE_STEPS * 6, g_codec[0], g_codec[1], g_codec[2], g_codec[3],
             g_codec[4], (double)SPL_AT_FULL_SCALE, (double)PEAK_SPL_AT_FULL_SCALE, (unsigned long)BLOCK);
    if(!send_text(head)) g_write_errors++;
    g_state = StateRecording;
    Serial.printf("[Sound] recording %s\n", g_name);
    return true;
}

static void stop_recording(void) {
    char tail[320];
    snprintf(tail, sizeof(tail),
             "# End:rows=%lu,duration_ms=%lu,dropped_rows=%lu,lost_blocks=%lu,mic_gaps=%lu,mic_errors=%lu,"
             "clipped=%lu,write_errors=%lu,write_peak_ms=%lu\n",
             (unsigned long)g_rows, (unsigned long)(millis() - g_rec_start_ms), (unsigned long)g_dropped_rows,
             (unsigned long)(g_lost_blocks.load() - g_start_lost), (unsigned long)(g_mic_gaps.load() - g_start_gaps),
             (unsigned long)(g_mic_errors.load() - g_start_errors), (unsigned long)g_log_clipped,
             (unsigned long)g_write_errors.load(), (unsigned long)g_write_peak_ms.load());
    if(!send_text(tail)) {
        g_end_lost = true;
        Serial.println("[Sound] warning: the card was stuck; the # End line was not written");
    }
    g_close_req.store(true);
    g_state = StateSaving;
    Serial.printf("[Sound] stopping: %s", tail);
}

// One measured block: into the screen read-outs and, while logging, a row.
static void take_block(const BlockResult& r) {
    const SoundLevelBlock& b = r.level;
    g_blocks_count++;
    g_last_silent = b.silent;
    g_ring_a[g_ring_pos] = b.silent ? 0.0 : pow(10.0, b.la_db / 10.0);
    g_ring_z[g_ring_pos] = b.silent ? 0.0 : pow(10.0, b.lz_db / 10.0);
    g_ring_peak[g_ring_pos] = b.silent ? -200.0f : b.peak_db;
    g_ring_clip[g_ring_pos] = b.clipped;
    g_ring_pos = (g_ring_pos + 1) % SHOW_BLOCKS;
    if(g_ring_fill < SHOW_BLOCKS) g_ring_fill++;

    if(g_state != StateRecording) return;
    // A block can wait in the queue while Enter is pressed; one measured
    // before the log started isn't part of it (its ms would come out negative).
    if((int32_t)(r.at_ms - g_rec_start_ms) < 0) return;
    if(!g_have_first) {
        g_first_seq = r.seq;
        g_have_first = true;
    }
    g_log_clipped += b.clipped;
    char row[64];
    int w;
    unsigned long block = (unsigned long)(r.seq - g_first_seq);
    unsigned long ms = (unsigned long)(r.at_ms - g_rec_start_ms);
    if(b.silent) {
        w = snprintf(row, sizeof(row), "%lu,%lu,,,,%lu\n", block, ms, (unsigned long)b.clipped);
    } else {
        w = snprintf(row, sizeof(row), "%lu,%lu,%.1f,%.1f,%.1f,%lu\n", block, ms, b.la_db, b.lz_db, b.peak_db,
                     (unsigned long)b.clipped);
    }
    if(w > 0 && (size_t)w < sizeof(row) && xStreamBufferSpacesAvailable(g_stream) >= (size_t)w) {
        xStreamBufferSend(g_stream, row, w, 0);
    } else {
        g_dropped_rows++;
    }
    g_rows++;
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
    if(has_char(st, 'd', 'D')) {
        set_brightness((g_bright + 1) % 3);
        return;
    }
    if(st.enter && g_mic_ok && g_sd_ok) {
        if(g_state == StateReady) {
            if(!start_recording()) Serial.println("[Sound] could not create a file");
        } else if(g_state == StateRecording) {
            stop_recording();
        }
    }
}

// ── Screen ──────────────────────────────────────────────────────────────

static const int LINE = 16;

static float ring_db(const double* ring) {
    double sum = 0.0;
    int n = 0;
    for(int i = 0; i < g_ring_fill; i++) {
        if(ring[i] > 0.0) {
            sum += ring[i];
            n++;
        }
    }
    return n ? (float)(10.0 * log10(sum / n)) : -200.0f;
}

// A level as rough real-world dB, or "--" before there is one.
static const char* spl_text(char* out, size_t n, float db_full_scale, float spl_at_full_scale) {
    if(db_full_scale <= -199.0f) snprintf(out, n, "--");
    else snprintf(out, n, "%.0f", db_full_scale + spl_at_full_scale);
    return out;
}

static void draw_screen(void) {
    if(BRIGHTNESS[g_bright] == 0) return;  // screen off: don't spend time drawing
    canvas.fillSprite(TFT_BLACK);
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);

    int y = 0;
    char line[64];
    const char* state = "READY";
    uint16_t state_col = TFT_GREEN;
    if(!g_mic_ok) {
        state = "MIC SETUP FAILED";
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
    canvas.drawString("Sound level", 0, y);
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
    y += LINE + 2;

    // The last second, averaged by energy.
    float la = ring_db(g_ring_a);
    float lz = ring_db(g_ring_z);
    float peak = -200.0f;
    uint32_t clip = 0;
    for(int i = 0; i < g_ring_fill; i++) {
        if(g_ring_peak[i] > peak) peak = g_ring_peak[i];
        clip += g_ring_clip[i];
    }
    canvas.setFont(&fonts::Font4);
    if(g_mic_ok && g_last_silent) {
        canvas.setTextColor(TFT_DARKGREY);
        canvas.drawString("warming up", 0, y);
    } else {
        char a[8];
        snprintf(line, sizeof(line), "A %s dB", spl_text(a, sizeof(a), la, SPL_AT_FULL_SCALE));
        canvas.drawString(line, 0, y);
    }
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_DARKGREY);
    canvas.drawRightString("last 1 s", canvas.width() - 1, y + 8);
    canvas.setTextColor(TFT_WHITE);
    y += 28;

    char z[8], p[8];
    snprintf(line, sizeof(line), "Z %s dB   peak %s dB", spl_text(z, sizeof(z), lz, SPL_AT_FULL_SCALE),
             spl_text(p, sizeof(p), peak, PEAK_SPL_AT_FULL_SCALE));
    canvas.drawString(line, 0, y);
    y += LINE;
    snprintf(line, sizeof(line), "%lu blocks/s   rows %lu", (unsigned long)g_blocks_shown, (unsigned long)g_rows);
    canvas.drawString(line, 0, y);
    y += LINE;

    uint32_t gaps = g_mic_gaps.load(), errs = g_mic_errors.load(), lost = g_lost_blocks.load();
    uint32_t sd = g_write_errors.load();
    snprintf(line, sizeof(line), "clip %lu gap %lu mic %lu lost %lu sd %lu", (unsigned long)clip,
             (unsigned long)gaps, (unsigned long)errs, (unsigned long)(lost + g_dropped_rows), (unsigned long)sd);
    canvas.setTextColor(clip + gaps + errs + lost + g_dropped_rows + sd ? TFT_RED : TFT_DARKGREY);
    canvas.drawString(line, 0, y);
    y += LINE;

    canvas.setTextColor(TFT_DARKGREY);
    int bat = M5.Power.getBatteryLevel();
    int w = snprintf(line, sizeof(line), "D: screen");
    if(bat >= 0 && w > 0) snprintf(line + w, sizeof(line) - w, "  bat %d%%", bat);
    canvas.drawString(line, 0, y);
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
    Serial.printf("[Sound] %s\n", FIRMWARE);

    g_sd_ok = sd_mount();
    g_stream = xStreamBufferCreate(STREAM_BYTES, 1);
    if(!g_stream || xTaskCreatePinnedToCore(writer_task, "sd_write", 4096, nullptr, 1, nullptr, 0) != pdPASS) {
        g_sd_ok = false;
    }

    g_filled = xQueueCreate(NBUF, sizeof(int16_t*));
    g_results = xQueueCreate(20, sizeof(BlockResult));  // 2 s of slack for the main loop
    g_mic_ok = g_filled && g_results && mic_begin();
    if(g_mic_ok && xTaskCreatePinnedToCore(sound_task, "sound", 4096, nullptr, 3, nullptr, 0) != pdPASS) {
        g_mic_ok = false;
    }
    Serial.printf("[Sound] mic %s, sd %s\n", g_mic_ok ? "ok" : "FAILED", g_sd_ok ? "ok" : "FAILED");
    draw_screen();
}

void loop() {
    static uint32_t last_draw_ms = 0;
    static uint32_t last_second_ms = 0;

    M5Cardputer.update();
    keys_unstick_poll();
    uint32_t now = millis();

    BlockResult r;
    while(g_results && xQueueReceive(g_results, &r, 0) == pdTRUE) take_block(r);

    handle_keys();
    if(g_state == StateSaving && g_fd.load() < 0) {
        g_state = StateReady;
        Serial.printf("[Sound] saved %s\n", g_name);
    }

    if(now - last_second_ms >= 1000) {
        last_second_ms = now;
        g_blocks_shown = g_blocks_count;
        g_blocks_count = 0;
        Serial.printf("[Sound] A %.1f Z %.1f dB, raw %ld..%ld, %lu blocks/s rows %lu gaps %lu mic %lu lost %lu "
                      "dropped %lu sd %lu peak %lu ms\n",
                      ring_db(g_ring_a), ring_db(g_ring_z), (long)g_raw_min.load(), (long)g_raw_max.load(),
                      (unsigned long)g_blocks_shown, (unsigned long)g_rows,
                      (unsigned long)g_mic_gaps.load(), (unsigned long)g_mic_errors.load(),
                      (unsigned long)g_lost_blocks.load(), (unsigned long)g_dropped_rows,
                      (unsigned long)g_write_errors.load(), (unsigned long)g_write_peak_ms.load());
    }
    if(now - last_draw_ms >= 250) {
        last_draw_ms = now;
        draw_screen();
    }
    delay(1);
}
