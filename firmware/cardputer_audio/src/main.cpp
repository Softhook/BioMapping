// Audio recorder: a small test firmware for a bare Cardputer ADV.
// Press Enter to start a 10-second countdown (giving you time to turn the
// Cardputer face down). Once armed, turning the Cardputer face up (microphone
// facing upwards) automatically starts recording a WAV file to the SD card,
// and turning it face down again stops and saves the clip. See README.md.
//
// How audio is recorded without gaps:
//   - The built-in microphone runs continuously at 16000 samples a second
//     (16-bit mono PCM, 32 KB/s). M5Unified fills 100 ms buffers in turn.
//   - A dedicated mic task hands the next buffer to M5Unified first, computes
//     the live screen level, and while recording copies the raw PCM samples
//     into a 64 KB stream buffer (~2 s of slack).
//   - A dedicated writer task writes 4 KB chunks to the SD card, fsyncs every
//     2 s, and on stop seeks back to byte 0 to write the final 44-byte WAV
//     header with the exact data length.
//   - The motion sensor (BMI270) and keyboard share the internal I2C bus, so
//     both are polled only from the main loop.

#include <M5Cardputer.h>
#include <SD.h>
#include <SPI.h>
#include <dirent.h>
#include <driver/gpio.h>
#include <errno.h>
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

#include "audio_limiter.h"
#include "flip_recorder.h"
#include "wav_header.h"

#ifndef AUDIO_GIT_REV
#define AUDIO_GIT_REV "unknown"
#endif

static const char* const FIRMWARE = "audio-recorder 0.1 (" AUDIO_GIT_REV ")";

// ── Files ───────────────────────────────────────────────────────────────
static const char* const MOUNT = "/sd";
static const char* const LOG_DIR = "/sd/biomapping";
static const uint32_t SD_HZ = 25000000;

// ── Microphone ──────────────────────────────────────────────────────────
// 16000 Hz, 16-bit mono PCM: 32000 bytes/s (~1.9 MB/min), clear speech and
// comfortable for the SD card with 64 KB (~2 s) of buffer slack.
static const uint32_t RATE_HZ = 16000;
static const uint16_t CHANNELS = 1;
static const uint16_t BITS_PER_SAMPLE = 16;
static const size_t BLOCK_SAMPLES = RATE_HZ / 10;  // 100 ms = 1600 samples
static const size_t BLOCK_BYTES = BLOCK_SAMPLES * sizeof(int16_t);
static const size_t NBUF = 3;  // one being processed, two with M5Unified

// ES8311 sound chip setup for clean voice recording:
//   - Analog PGA gain +21 dB (code 7 x 3 dB: M5Unified's measured SNR sweet spot)
//   - Extra digital scale +24 dB (code 4 x 6 dB) + ADC volume +10 dB (0xD3)
//     for +22 dB over cardputer_sound's baseline (-12 dB vs the initial hot
//     setting): gives outdoor/close speech ~12 dB more headroom before the chip
//     can clip, leaves normal speech in the green around -28 to -32 dBFS, and
//     keeps quiet indoor pauses around -60 dBFS (well above the 16-bit floor)
//   - Hardware ALC OFF so background hiss isn't boosted during pauses; our
//     software emergency limiter handles sudden loud peaks cleanly
//   - Dynamic high-pass filter (0x1C = 0x64) to cut low handling thumps
//   - Pin 46 released back to an input so the ESP32 reads the microphone
static const uint8_t ES8311_ADDR = 0x18;
static const gpio_num_t MIC_DATA_PIN = GPIO_NUM_46;
static const uint8_t REG_ADC_PGA = 0x14;
static const uint8_t REG_ADC_SCALE = 0x16;
static const uint8_t REG_ADC_VOLUME = 0x17;
static const uint8_t REG_ADC_ALC = 0x18;
static const uint8_t REG_ADC_HPF = 0x1C;
static const int PGA_STEPS = 7;               // 7 x 3 dB = +21 dB (best SNR)
static const uint8_t ADC_PGA = 0x10 | PGA_STEPS;
static const int SCALE_STEPS = 4;             // 4 x 6 dB = +24 dB
static const uint8_t ADC_SCALE = SCALE_STEPS;
static const uint8_t ADC_VOLUME = 0xD3;       // +10 dB (0xBF = 0 dB, 0.5 dB/step)
static const uint8_t ADC_ALC_OFF = 0x00;      // ALC off: no noise pumping
static const uint8_t ADC_HPF_VOICE = 0x64;    // dynamic HPF, cuts sub-200 Hz rumble
static const uint32_t CODEC_I2C_HZ = 100000;

// ── State ───────────────────────────────────────────────────────────────
static M5Canvas canvas(&M5Cardputer.Display);

static bool g_mic_ok = false;
static bool g_imu_ok = false;
static bool g_sd_ok = false;
static uint8_t g_codec[5] = {0};

static int16_t g_buf[NBUF][BLOCK_SAMPLES];
static QueueHandle_t g_filled = nullptr;

// 64 KB stream buffer holds ~2 s of 16 kHz 16-bit mono audio.
static StreamBufferHandle_t g_stream = nullptr;
static const size_t STREAM_BYTES = 64 * 1024;

// Shared between mic_task, writer_task, and loop().
static std::atomic<int> g_fd{-1};
static std::atomic<bool> g_recording{false};
static std::atomic<bool> g_mic_sending{false};
static std::atomic<bool> g_close_req{false};
static std::atomic<uint32_t> g_data_bytes{0};
static std::atomic<uint32_t> g_mic_gaps{0};
static std::atomic<uint32_t> g_mic_errors{0};
static std::atomic<uint32_t> g_dropped_blocks{0};
static std::atomic<uint32_t> g_clipped_samples{0};
static std::atomic<uint32_t> g_write_errors{0};
static std::atomic<uint32_t> g_write_peak_ms{0};
static std::atomic<bool> g_limit_reached{false};
static std::atomic<int32_t> g_live_peak{0};  // 0..32768 for screen level bar
static std::atomic<bool> g_live_limited{false};
static std::atomic<bool> g_live_clipped{false};

static FlipRecorder g_flip;
static float g_az = 0.0f;
static char g_name[40] = "";
static uint32_t g_rec_start_ms = 0;
static uint32_t g_clips_saved = 0;
static bool g_start_err = false;
static bool g_size_limit_notice = false;
static bool g_serial_transfer = false;

// Screen brightness, stepped with D: bright, dim, off.
static const uint8_t BRIGHTNESS[] = {80, 16, 0};
static int g_bright = 0;

// ── Microphone ──────────────────────────────────────────────────────────

static void on_buffer_full(void*, void* data, size_t) {
    int16_t* p = static_cast<int16_t*>(data);
    if(xQueueSend(g_filled, &p, 0) != pdTRUE) g_mic_errors++;
}

static size_t g_next_buf = 0;
static void top_up(void) {
    while(M5Cardputer.Mic.isRecording() < 2) {
        if(!M5Cardputer.Mic.record(g_buf[g_next_buf], BLOCK_SAMPLES)) {
            g_mic_errors++;
            return;
        }
        g_next_buf = (g_next_buf + 1) % NBUF;
    }
}

static void mic_task(void*) {
    static AudioLimiter limiter;
    audio_limiter_init(&limiter, RATE_HZ);
    top_up();
    for(;;) {
        int16_t* p = nullptr;
        if(xQueueReceive(g_filled, &p, pdMS_TO_TICKS(1000)) != pdTRUE) {
            g_mic_gaps++;
            top_up();
            continue;
        }
        if(M5Cardputer.Mic.isRecording() == 0) g_mic_gaps++;
        top_up();

        // Count hardware-clipped input samples before the emergency limiter
        // softens peaks so we still notice if the mic itself hit full scale.
        uint32_t clipped = 0;
        for(size_t i = 0; i < BLOCK_SAMPLES; i++) {
            if(p[i] == 32767 || p[i] == -32768) clipped++;
        }

        // Emergency soft-knee peak limiter: keeps saved audio below -1.4 dBFS.
        uint32_t limited = audio_limiter_process(&limiter, p, BLOCK_SAMPLES);

        int32_t peak = 0;
        for(size_t i = 0; i < BLOCK_SAMPLES; i++) {
            int32_t a = p[i] < 0 ? -p[i] : p[i];
            if(a > peak) peak = a;
        }
        g_live_peak.store(peak);
        g_live_limited.store(limited > 0);
        g_live_clipped.store(clipped > 0);

        if(g_recording.load()) {
            g_mic_sending.store(true);
            // Re-check after setting g_mic_sending so stop_recording() never
            // races with the final stream write.
            if(g_recording.load()) {
                g_clipped_samples += clipped;
                if(xStreamBufferSpacesAvailable(g_stream) >= BLOCK_BYTES) {
                    xStreamBufferSend(g_stream, p, BLOCK_BYTES, 0);
                } else {
                    g_dropped_blocks++;
                }
            }
            g_mic_sending.store(false);
        }
    }
}

static bool codec_read(uint8_t reg, uint8_t* v) {
    return M5.In_I2C.readRegister(ES8311_ADDR, reg, v, 1, CODEC_I2C_HZ);
}

static bool mic_begin(void) {
    M5Cardputer.Speaker.end();

    const bool was_output = REG_READ(GPIO_ENABLE1_REG) & (1u << (MIC_DATA_PIN - 32));
    gpio_set_direction(MIC_DATA_PIN, GPIO_MODE_INPUT);
    gpio_pulldown_en(MIC_DATA_PIN);
    Serial.printf("[Audio] pin 46 %s\n", was_output ? "was held high as an output: released" : "was already free");

    auto cfg = M5Cardputer.Mic.config();
    cfg.sample_rate = RATE_HZ;
    // 2x oversampling (captures at 32 kHz and averages pairs down to 16 kHz)
    // trims high-frequency ADC hiss; magnification = 4 keeps unity scaling
    // since M5Unified scales by magnification / (2 * over_sampling).
    cfg.over_sampling = 2;
    cfg.magnification = 4;
    cfg.noise_filter_level = 0;
    cfg.dma_buf_len = 256;
    cfg.dma_buf_count = 8;
    M5Cardputer.Mic.config(cfg);
    M5Cardputer.Mic.setBufferReleaseCallback(nullptr, on_buffer_full);
    if(!M5Cardputer.Mic.begin()) {
        Serial.println("[Audio] microphone did not start");
        return false;
    }

    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_PGA, ADC_PGA, CODEC_I2C_HZ);
    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_SCALE, ADC_SCALE, CODEC_I2C_HZ);
    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_VOLUME, ADC_VOLUME, CODEC_I2C_HZ);
    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_ALC, ADC_ALC_OFF, CODEC_I2C_HZ);
    M5.In_I2C.writeRegister8(ES8311_ADDR, REG_ADC_HPF, ADC_HPF_VOICE, CODEC_I2C_HZ);
    const uint8_t regs[5] = {REG_ADC_PGA, REG_ADC_SCALE, REG_ADC_VOLUME, REG_ADC_ALC, REG_ADC_HPF};
    bool ok = true;
    for(int i = 0; i < 5; i++) ok &= codec_read(regs[i], &g_codec[i]);
    Serial.printf("[Audio] codec 14=%02X 16=%02X 17=%02X 18=%02X 1C=%02X\n", g_codec[0], g_codec[1], g_codec[2],
                  g_codec[3], g_codec[4]);
    if(!ok || g_codec[0] != ADC_PGA || (g_codec[1] & 0x07) != ADC_SCALE || g_codec[2] != ADC_VOLUME ||
       (g_codec[3] & 0x80) || g_codec[4] != ADC_HPF_VOICE) {
        Serial.println("[Audio] codec settings did not take");
        return false;
    }
    return true;
}

// ── SD card and WAV writer ──────────────────────────────────────────────

static bool sd_mount(void) {
    int cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    SPI.begin(M5.getPin(m5::pin_name_t::sd_spi_sclk), M5.getPin(m5::pin_name_t::sd_spi_miso),
              M5.getPin(m5::pin_name_t::sd_spi_mosi), cs);
    if(!SD.begin(cs, SPI, SD_HZ, MOUNT)) return false;
    return mkdir(LOG_DIR, 0777) == 0 || errno == EEXIST;
}

static bool write_all(int fd, const uint8_t* p, size_t len) {
    while(len > 0) {
        ssize_t n = write(fd, p, len);
        if(n <= 0) return false;
        p += n;
        len -= (size_t)n;
    }
    return true;
}

static void writer_task(void*) {
    static uint8_t chunk[4096];
    size_t fill = 0;
    bool limit_notified = false;
    uint32_t last_write = millis();
    uint32_t last_sync = millis();

    for(;;) {
        fill += xStreamBufferReceive(g_stream, chunk + fill, sizeof(chunk) - fill, pdMS_TO_TICKS(100));
        int fd = g_fd.load();
        uint32_t now = millis();
        bool closing = g_close_req.load() && !g_recording.load() && !g_mic_sending.load() &&
                       xStreamBufferIsEmpty(g_stream) == pdTRUE;
        if(fd < 0) {
            fill = 0;
            limit_notified = false;
            continue;
        }
        if(fill > 0 && (fill == sizeof(chunk) || now - last_write >= 500 || closing)) {
            uint32_t t0 = millis();
            size_t to_write = wav_data_write_bytes(g_data_bytes.load(), fill);
            if(to_write > 0 && write_all(fd, chunk, to_write)) {
                g_data_bytes += (uint32_t)to_write;
            } else {
                if(to_write > 0) g_write_errors++;
            }
            uint32_t dt = millis() - t0;
            if(dt > g_write_peak_ms.load()) g_write_peak_ms.store(dt);
            if(!limit_notified && (to_write < fill || g_data_bytes.load() >= WAV_MAX_DATA_BYTES)) {
                limit_notified = true;
                g_recording.store(false);
                g_close_req.store(true);
                g_limit_reached.store(true);
                Serial.printf("[Audio] stopped at WAV format size limit (%lu bytes)\n",
                              (unsigned long)g_data_bytes.load());
            }
            fill = 0;
            last_write = now;
        }
        if(now - last_sync >= 2000 || closing) {
            if(fsync(fd) != 0) g_write_errors++;
            last_sync = now;
        }
        if(closing) {
            uint8_t hdr[WAV_HEADER_BYTES];
            wav_header_build(hdr, RATE_HZ, CHANNELS, BITS_PER_SAMPLE, g_data_bytes.load());
            if(lseek(fd, 0, SEEK_SET) != 0 || !write_all(fd, hdr, sizeof(hdr))) {
                g_write_errors++;
            }
            if(fsync(fd) != 0) g_write_errors++;
            if(close(fd) != 0) g_write_errors++;
            g_fd.store(-1);
            g_close_req.store(false);
        }
    }
}

// Next file number: one more than the highest audio_NNNN.wav in LOG_DIR.
static unsigned next_audio_number(void) {
    unsigned top = 0;
    DIR* d = opendir(LOG_DIR);
    if(!d) return 1;
    while(struct dirent* e = readdir(d)) {
        unsigned n = 0;
        if(sscanf(e->d_name, "audio_%u", &n) == 1 && n > top) top = n;
    }
    closedir(d);
    return top + 1;
}

static bool start_recording(void) {
    int fd = -1;
    unsigned n = next_audio_number();
    for(int tries = 0; tries < 10 && fd < 0; tries++, n++) {
        snprintf(g_name, sizeof(g_name), "audio_%04u.wav", n);
        char path[80];
        snprintf(path, sizeof(path), "%s/%s", LOG_DIR, g_name);
        fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666);
        if(fd < 0 && errno != EEXIST) break;
    }
    if(fd < 0) {
        g_name[0] = '\0';
        g_start_err = true;
        return false;
    }

    // Write placeholder 44-byte WAV header before starting audio streaming.
    uint8_t hdr[WAV_HEADER_BYTES];
    wav_header_build(hdr, RATE_HZ, CHANNELS, BITS_PER_SAMPLE, 0);
    if(!write_all(fd, hdr, sizeof(hdr))) {
        close(fd);
        g_name[0] = '\0';
        g_start_err = true;
        return false;
    }

    g_start_err = false;
    g_size_limit_notice = false;
    g_data_bytes.store(0);
    g_dropped_blocks.store(0);
    g_clipped_samples.store(0);
    g_write_errors.store(0);
    g_write_peak_ms.store(0);
    g_rec_start_ms = millis();
    g_fd.store(fd);
    g_recording.store(true);
    Serial.printf("[Audio] recording %s\n", g_name);
    return true;
}

static void stop_recording(void) {
    g_recording.store(false);
    g_close_req.store(true);
    Serial.printf("[Audio] stopping %s (%lu bytes so far)\n", g_name, (unsigned long)g_data_bytes.load());
}

// ── Keyboard ────────────────────────────────────────────────────────────
// Same unstick helper as ../cardputer/src/keys.cpp.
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

static bool hardware_ready(void) {
    return g_mic_ok && g_imu_ok && g_sd_ok;
}

static void handle_action(FlipAction action) {
    if(action == FLIP_ACTION_START_RECORDING) {
        if(!start_recording()) {
            Serial.println("[Audio] could not create WAV file");
            flip_recorder_start_failed(&g_flip);
        }
    } else if(action == FLIP_ACTION_STOP_RECORDING) {
        stop_recording();
    }
}

static void handle_keys(uint32_t now) {
    if(!(M5Cardputer.Keyboard.isChange() && M5Cardputer.Keyboard.isPressed())) return;
    const auto& st = M5Cardputer.Keyboard.keysState();

    // With the screen off, any key turns it back on and does nothing else.
    if(BRIGHTNESS[g_bright] == 0) {
        set_brightness(0);
        return;
    }
    if(has_char(st, 'd', 'D')) {
        set_brightness((g_bright + 1) % 3);
        return;
    }
    bool esc = has_char(st, '`', '~');
    if((st.enter || esc) && hardware_ready()) {
        // Esc never arms from IDLE; Enter toggles arm/cancel/stop.
        if(esc && g_flip.state == FLIP_STATE_IDLE) return;
        FlipState prev = g_flip.state;
        FlipAction action = flip_recorder_press(&g_flip, now);
        if(prev == FLIP_STATE_IDLE && g_flip.state == FLIP_STATE_DELAY) {
            Serial.println("[Audio] arming: 10s delay started");
        } else if(prev != FLIP_STATE_IDLE && g_flip.state == FLIP_STATE_IDLE) {
            Serial.println("[Audio] disarmed");
        }
        handle_action(action);
    }
}

static void handle_serial_commands(void) {
    static char cmd[80];
    static size_t cmd_len = 0;

    while(Serial.available() > 0) {
        int c = Serial.read();
        if(c < 0) break;
        if(c == '\r') continue;
        if(c != '\n') {
            if(cmd_len + 1 < sizeof(cmd)) cmd[cmd_len++] = (char)c;
            continue;
        }
        cmd[cmd_len] = '\0';
        cmd_len = 0;

        if(g_flip.state != FLIP_STATE_IDLE || !g_sd_ok) {
            Serial.println("ERR busy");
            continue;
        }
        if(strcmp(cmd, "LS") == 0) {
            DIR* d = opendir(LOG_DIR);
            if(!d) {
                Serial.println("ERR opendir");
                continue;
            }
            while(struct dirent* e = readdir(d)) {
                size_t nlen = strlen(e->d_name);
                if(nlen < 5 || nlen > 63 || strcmp(e->d_name + nlen - 4, ".wav") != 0) continue;
                char path[300];
                snprintf(path, sizeof(path), "%s/%s", LOG_DIR, e->d_name);
                struct stat st;
                if(stat(path, &st) == 0) {
                    Serial.printf("FILE %s %lu\n", e->d_name, (unsigned long)st.st_size);
                }
            }
            closedir(d);
            Serial.println("END");
        } else if(strncmp(cmd, "GET ", 4) == 0) {
            const char* name = cmd + 4;
            if(!name[0] || strchr(name, '/') || strstr(name, "..")) {
                Serial.println("ERR badname");
                continue;
            }
            char path[96];
            snprintf(path, sizeof(path), "%s/%s", LOG_DIR, name);
            int fd = open(path, O_RDONLY);
            struct stat st;
            if(fd < 0 || fstat(fd, &st) != 0) {
                if(fd >= 0) close(fd);
                Serial.println("ERR open");
                continue;
            }
            g_serial_transfer = true;
            Serial.setTxTimeoutMs(5000);
            Serial.printf("DATA %lu\n", (unsigned long)st.st_size);
            static uint8_t xfer[1024];
            ssize_t n;
            while((n = read(fd, xfer, sizeof(xfer))) > 0) {
                size_t off = 0;
                while(off < (size_t)n) {
                    size_t w = Serial.write(xfer + off, (size_t)n - off);
                    if(w == 0) delay(1);
                    else off += w;
                }
            }
            close(fd);
            Serial.flush();
            Serial.println("\nDONE");
            Serial.setTxTimeoutMs(0);
            g_serial_transfer = false;
        }
    }
}

// ── Screen ──────────────────────────────────────────────────────────────

static const int LINE = 16;

static const char* orient_name(FlipOrientation o) {
    switch(o) {
    case FLIP_ORIENT_FACE_UP: return "FACE UP";
    case FLIP_ORIENT_FACE_DOWN: return "FACE DOWN";
    default: return "TILTED";
    }
}

static void draw_screen(uint32_t now) {
    if(BRIGHTNESS[g_bright] == 0) return;
    canvas.fillSprite(TFT_BLACK);
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);

    int y = 0;
    char line[64];
    const char* badge = "READY";
    uint16_t badge_col = TFT_GREEN;

    if(!g_mic_ok) {
        badge = "MIC FAILED";
        badge_col = TFT_RED;
    } else if(!g_imu_ok) {
        badge = "NO MOTION";
        badge_col = TFT_RED;
    } else if(!g_sd_ok) {
        badge = "NO SD CARD";
        badge_col = TFT_RED;
    } else if(g_flip.state == FLIP_STATE_DELAY) {
        uint32_t rem_ms = flip_recorder_delay_remaining_ms(&g_flip, now);
        uint32_t rem_s = (rem_ms + 999) / 1000;
        snprintf(line, sizeof(line), "WAIT %lus", (unsigned long)rem_s);
        badge = line;
        badge_col = TFT_YELLOW;
    } else if(g_flip.state == FLIP_STATE_ARMED) {
        badge = "ARMED";
        badge_col = TFT_CYAN;
    } else if(g_flip.state == FLIP_STATE_RECORDING) {
        uint32_t s = (now - g_rec_start_ms) / 1000;
        snprintf(line, sizeof(line), "REC %02lu:%02lu:%02lu", (unsigned long)(s / 3600),
                 (unsigned long)(s / 60 % 60), (unsigned long)(s % 60));
        badge = line;
        badge_col = TFT_RED;
    } else if(g_flip.state == FLIP_STATE_SAVING) {
        badge = "SAVING...";
        badge_col = TFT_YELLOW;
    }

    canvas.drawString("Audio recorder", 0, y);
    canvas.setTextColor(badge_col);
    canvas.drawRightString(badge, canvas.width() - 1, y);
    canvas.setTextColor(TFT_WHITE);
    y += LINE;

    // Context line: clear prompt for what to do next, or current file name.
    if(g_start_err) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("Could not create WAV file", 0, y);
        canvas.setTextColor(TFT_WHITE);
    } else if(g_flip.state == FLIP_STATE_DELAY) {
        canvas.setTextColor(TFT_YELLOW);
        canvas.drawString("Turn face down before 0...", 0, y);
        canvas.setTextColor(TFT_WHITE);
    } else if(g_flip.state == FLIP_STATE_ARMED) {
        canvas.setTextColor(TFT_CYAN);
        canvas.drawString("Turn face up to record", 0, y);
        canvas.setTextColor(TFT_WHITE);
    } else if(g_flip.state == FLIP_STATE_RECORDING) {
        snprintf(line, sizeof(line), "%s (face down: stop)", g_name);
        canvas.drawString(line, 0, y);
    } else if(g_size_limit_notice) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("WAV size limit reached", 0, y);
        canvas.setTextColor(TFT_WHITE);
    } else if(g_name[0]) {
        snprintf(line, sizeof(line), "Last: %s", g_name);
        canvas.drawString(line, 0, y);
    } else {
        canvas.drawString("Enter: arm (10s delay)", 0, y);
    }
    y += LINE + 4;

    // Big orientation readout.
    canvas.setFont(&fonts::Font4);
    uint16_t orient_col = TFT_DARKGREY;
    if(g_flip.raw_orient == FLIP_ORIENT_FACE_UP) orient_col = TFT_GREEN;
    else if(g_flip.raw_orient == FLIP_ORIENT_FACE_DOWN) orient_col = TFT_ORANGE;
    canvas.setTextColor(orient_col);
    canvas.drawString(orient_name(g_flip.raw_orient), 0, y);
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_DARKGREY);
    snprintf(line, sizeof(line), "z %+.2fg", (double)g_az);
    canvas.drawRightString(line, canvas.width() - 1, y + 6);
    canvas.setTextColor(TFT_WHITE);
    y += 28;

    // Live microphone level bar (log-like mapping from 0..32768).
    int32_t peak = g_live_peak.load();
    float frac = 0.0f;
    if(peak > 32) {
        float db = 20.0f * log10f((float)peak / 32768.0f);  // -60..0 dB
        frac = (db + 60.0f) / 60.0f;
        if(frac < 0.0f) frac = 0.0f;
        if(frac > 1.0f) frac = 1.0f;
    }
    int bar_x = 34;
    int bar_w = canvas.width() - bar_x - 2;
    int fill_w = (int)(frac * bar_w);
    canvas.drawString("Mic", 0, y);
    canvas.drawRect(bar_x, y + 2, bar_w, 12, TFT_DARKGREY);
    if(fill_w > 2) {
        uint16_t bar_col = TFT_GREEN;
        if(g_live_clipped.load()) bar_col = TFT_RED;
        else if(g_live_limited.load()) bar_col = TFT_YELLOW;
        canvas.fillRect(bar_x + 1, y + 3, fill_w - 2, 10, bar_col);
    }
    y += LINE + 2;

    // Clips saved & current recording size.
    uint32_t kb = g_data_bytes.load() / 1024;
    snprintf(line, sizeof(line), "Clips %lu   size %lu KB", (unsigned long)g_clips_saved, (unsigned long)kb);
    canvas.drawString(line, 0, y);
    y += LINE;

    // Problem counters.
    uint32_t clip = g_clipped_samples.load();
    uint32_t gaps = g_mic_gaps.load();
    uint32_t drop = g_dropped_blocks.load() + g_mic_errors.load();
    uint32_t sd = g_write_errors.load();
    snprintf(line, sizeof(line), "clip %lu gap %lu drop %lu sd %lu", (unsigned long)clip, (unsigned long)gaps,
             (unsigned long)drop, (unsigned long)sd);
    canvas.setTextColor((clip + gaps + drop + sd) ? TFT_RED : TFT_DARKGREY);
    canvas.drawString(line, 0, y);
    y += LINE;

    // Footer.
    canvas.setTextColor(TFT_DARKGREY);
    int bat = M5.Power.getBatteryLevel();
    int w = snprintf(line, sizeof(line), "D: screen  Enter: arm/stop");
    if(bat >= 0 && w > 0) snprintf(line + w, sizeof(line) - w, " %d%%", bat);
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
    Serial.setTxTimeoutMs(0);
    Serial.printf("[Audio] %s\n", FIRMWARE);

    flip_recorder_init(&g_flip);

    g_imu_ok = M5.Imu.isEnabled();
    g_sd_ok = sd_mount();
    g_stream = xStreamBufferCreate(STREAM_BYTES, 1);
    if(!g_stream || xTaskCreatePinnedToCore(writer_task, "sd_write", 4096, nullptr, 1, nullptr, 0) != pdPASS) {
        g_sd_ok = false;
    }

    g_filled = xQueueCreate(NBUF, sizeof(int16_t*));
    g_mic_ok = g_filled && mic_begin();
    if(g_mic_ok && xTaskCreatePinnedToCore(mic_task, "mic", 4096, nullptr, 3, nullptr, 0) != pdPASS) {
        g_mic_ok = false;
    }

    Serial.printf("[Audio] mic %s, imu %s, sd %s\n", g_mic_ok ? "ok" : "FAILED", g_imu_ok ? "ok" : "FAILED",
                  g_sd_ok ? "ok" : "FAILED");
    draw_screen(millis());
}

void loop() {
    static uint32_t last_imu_ms = 0;
    static uint32_t last_draw_ms = 0;
    static uint32_t last_second_ms = 0;

    M5Cardputer.update();
    keys_unstick_poll();
    uint32_t now = millis();

    if(g_limit_reached.exchange(false)) {
        flip_recorder_limit_reached(&g_flip);
        g_size_limit_notice = true;
    }

    if(g_imu_ok && now - last_imu_ms >= 50) {
        last_imu_ms = now;
        float ax = 0.0f, ay = 0.0f, az = 0.0f;
        if(M5.Imu.getAccel(&ax, &ay, &az)) {
            g_az = az;
            FlipAction action = flip_recorder_tick(&g_flip, az, now);
            handle_action(action);
        }
    }

    handle_keys(now);
    handle_serial_commands();

    if(g_flip.state == FLIP_STATE_SAVING && g_fd.load() < 0) {
        g_clips_saved++;
        flip_recorder_save_done(&g_flip);
        Serial.printf("[Audio] saved %s (%lu bytes, peak write %lu ms)\n", g_name,
                      (unsigned long)g_data_bytes.load(), (unsigned long)g_write_peak_ms.load());
    }

    if(!g_serial_transfer && now - last_second_ms >= 1000) {
        last_second_ms = now;
        Serial.printf("[Audio] state=%d orient=%s az=%+.2f peak=%ld bytes=%lu gaps=%lu drop=%lu sd=%lu\n",
                      (int)g_flip.state, orient_name(g_flip.raw_orient), (double)g_az, (long)g_live_peak.load(),
                      (unsigned long)g_data_bytes.load(), (unsigned long)g_mic_gaps.load(),
                      (unsigned long)(g_dropped_blocks.load() + g_mic_errors.load()),
                      (unsigned long)g_write_errors.load());
    }

    if(now - last_draw_ms >= 100) {
        last_draw_ms = now;
        draw_screen(now);
    }

    delay(1);
}
