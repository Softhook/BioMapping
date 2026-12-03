#include "device_test.h"

#include <BLEDevice.h>
#include <BLEScan.h>
#include <M5Cardputer.h>
#include <SD.h>
#include <SPI.h>
#include <WiFi.h>
#include <math.h>
#include <stdarg.h>

#include <atomic>

#include "device_info.h"
#include "gps_board.h"
#include "gsr_board.h"
#include "ui.h"

// ── Results ─────────────────────────────────────────────────────────────

enum Result : uint8_t { RES_NONE, RES_PASS, RES_FAIL, RES_SKIP };

static const char* const RESULT_TEXT[] = {"-", "pass", "FAIL", "skipped"};
static const uint16_t RESULT_COLOUR[] = {TFT_DARKGREY, TFT_GREEN, TFT_RED, TFT_YELLOW};

static const size_t DETAIL_LEN = 72;

// ── Shared by the steps ─────────────────────────────────────────────────

static char     g_detail[DETAIL_LEN];  // the details of the result being made
static int      g_phase = 0;           // how far the current step has got
static uint32_t g_phase_ms = 0;        // when that phase began
static bool     g_new_second = false;  // a second has ended since the last pass
static bool     g_from_serial = false; // the current key came from the serial port

static void set_phase(int p) {
    g_phase = p;
    g_phase_ms = millis();
}

static uint32_t phase_ms(void) {
    return millis() - g_phase_ms;
}

// Ends a step: the result and its details.
static Result finish(Result r, const char* fmt, ...) __attribute__((format(printf, 2, 3)));
static Result finish(Result r, const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(g_detail, sizeof(g_detail), fmt, ap);
    va_end(ap);
    return r;
}

// Clears the screen and prints the step's title; returns the first free line.
static int begin_screen(void);

// The screen's normal brightness, as in the main firmware (UI_BRIGHTNESS_ON).
static const uint8_t NORMAL_BRIGHTNESS = 128;

// ── 1. Screen colours ───────────────────────────────────────────────────

static const uint16_t COLOURS[] = {TFT_RED, TFT_GREEN, TFT_BLUE, TFT_WHITE, TFT_BLACK};
static const int      N_COLOURS = sizeof(COLOURS) / sizeof(COLOURS[0]);
static const uint32_t COLOUR_MS = 1200;

static Result colours_start(void) {
    set_phase(0);
    return RES_NONE;
}

static Result colours_run(int key, bool draw) {
    if(g_phase == 0) {
        if(draw) {
            int y = begin_screen();
            ui_wrap(y, "The screen will turn red, green, blue, white and black in turn. Look for lines, spots or patches.",
                    TFT_WHITE);
            ui_footer("Enter start  Esc skip");
            ui_push();
        }
        if(key == K_OK) set_phase(1);
        return RES_NONE;
    }
    if(g_phase == 1) {
        uint32_t i = phase_ms() / COLOUR_MS;
        if(i >= (uint32_t)N_COLOURS) {
            set_phase(2);
        } else if(draw) {
            canvas.fillSprite(COLOURS[i]);
            ui_push();
        }
        return RES_NONE;
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Did every colour fill the whole screen evenly, with no lines, spots or dark patches?", TFT_WHITE);
        ui_footer("Y yes  N no  R again");
        ui_push();
    }
    if(key == 'y') return finish(RES_PASS, "all five colours even");
    if(key == 'n') return finish(RES_FAIL, "lines, spots or patches seen");
    if(key == 'r') set_phase(1);
    return RES_NONE;
}

// ── 2. Backlight ────────────────────────────────────────────────────────

static const uint8_t  LEVELS[] = {255, 128, 48, 12};
static const int      N_LEVELS = sizeof(LEVELS);
static const uint32_t LEVEL_MS = 1000;

static Result backlight_start(void) {
    set_phase(0);
    return RES_NONE;
}

static Result backlight_run(int key, bool draw) {
    if(g_phase == 0) {
        if(draw) {
            int y = begin_screen();
            ui_wrap(y, "The screen will turn white and get dimmer in four steps.", TFT_WHITE);
            ui_footer("Enter start  Esc skip");
            ui_push();
        }
        if(key == K_OK) set_phase(1);
        return RES_NONE;
    }
    if(g_phase == 1) {
        uint32_t i = phase_ms() / LEVEL_MS;
        if(i >= (uint32_t)N_LEVELS) {
            M5Cardputer.Display.setBrightness(NORMAL_BRIGHTNESS);
            set_phase(2);
        } else if(draw) {
            M5Cardputer.Display.setBrightness(LEVELS[i]);
            canvas.fillSprite(TFT_WHITE);
            canvas.setTextColor(TFT_BLACK, TFT_WHITE);
            canvas.setCursor(2, 2);
            canvas.printf("Brightness %u", LEVELS[i]);
            ui_push();
        }
        return RES_NONE;
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Did the screen get dimmer at each step?", TFT_WHITE);
        ui_footer("Y yes  N no  R again");
        ui_push();
    }
    if(key == 'y') return finish(RES_PASS, "dims in steps");
    if(key == 'n') return finish(RES_FAIL, "didn't dim properly");
    if(key == 'r') set_phase(1);
    return RES_NONE;
}

static void backlight_stop(void) {
    M5Cardputer.Display.setBrightness(NORMAL_BRIGHTNESS);
}

// ── 3. Keyboard ─────────────────────────────────────────────────────────
// Every key must be pressed once. The grid follows the keyboard's own layout
// (M5Cardputer's _key_value_map: 4 rows of 14).

static const int      KB_ROWS = 4, KB_COLS = 14;
static const uint32_t KB_GIVE_UP_MS = 2000;  // hold Enter or G0 this long to give up
static const int      KB_ENTER_ROW = 2, KB_ENTER_COL = 13;

static bool     kb_seen[KB_ROWS][KB_COLS];
static int      kb_left = 0;
static uint32_t kb_enter_since = 0;  // when Enter went down, 0 = not held
static uint32_t kb_all_ms = 0;       // when the last key was found

static const char* kb_label(int row, int col) {
    static char buf[2];
    char c = _key_value_map[row][col].value_first;
    switch((uint8_t)c) {
    case KEY_BACKSPACE:  return "dl";
    case KEY_TAB:        return "tb";
    case KEY_FN:         return "fn";
    case KEY_LEFT_SHIFT: return "sh";
    case KEY_ENTER:      return "ok";
    case KEY_LEFT_CTRL:  return "ct";
    case KEY_OPT:        return "op";
    case KEY_LEFT_ALT:   return "al";
    case ' ':            return "sp";
    default:
        buf[0] = c;
        buf[1] = 0;
        return buf;
    }
}

static Result keyboard_start(void) {
    memset(kb_seen, 0, sizeof(kb_seen));
    kb_left = KB_ROWS * KB_COLS;
    kb_enter_since = 0;
    kb_all_ms = 0;
    return RES_NONE;
}

static Result keyboard_run(int key, bool draw) {
    // Esc from the serial port skips; the ` key (Esc) is one of the keys to test.
    if(key == K_ESC && g_from_serial) return finish(RES_SKIP, "skipped");

    bool enter_down = false;
    for(const Point2D_t& p : M5Cardputer.Keyboard.keyList()) {
        if(p.x < 0 || p.x >= KB_COLS || p.y < 0 || p.y >= KB_ROWS) continue;
        if(!kb_seen[p.y][p.x]) {
            kb_seen[p.y][p.x] = true;
            kb_left--;
        }
        if(p.y == KB_ENTER_ROW && p.x == KB_ENTER_COL) enter_down = true;
    }
    uint32_t now = millis();
    if(!enter_down) kb_enter_since = 0;
    else if(!kb_enter_since) kb_enter_since = now;
    // G0 too, in case Enter is the broken key.
    bool g0_down = M5Cardputer.BtnA.isPressed();
    bool giving_up = (kb_enter_since && now - kb_enter_since > KB_GIVE_UP_MS) ||
                     M5Cardputer.BtnA.pressedFor(KB_GIVE_UP_MS);

    if(kb_left == 0 && !kb_all_ms) kb_all_ms = now;
    if(kb_all_ms && now - kb_all_ms > 600) return finish(RES_PASS, "all %d keys work", KB_ROWS * KB_COLS);

    if(kb_left > 0 && giving_up) {
        // List the keys not seen.
        char list[48] = "";
        size_t len = 0;
        for(int r = 0; r < KB_ROWS; r++) {
            for(int c = 0; c < KB_COLS; c++) {
                if(kb_seen[r][c] || len + 4 >= sizeof(list)) continue;
                len += snprintf(list + len, sizeof(list) - len, "%s ", kb_label(r, c));
            }
        }
        return finish(RES_FAIL, "%d keys not seen: %s", kb_left, list);
    }

    if(draw) {
        canvas.fillSprite(TFT_BLACK);
        int y = 0;
        ui_line(y, TFT_CYAN);
        if(kb_left) canvas.printf("Press every key: %d left", kb_left);
        else canvas.print("All keys found");

        const int KW = 17, KH = 22, X0 = 1, Y0 = LH + 3;
        canvas.setFont(&fonts::Font0);
        canvas.setTextDatum(middle_center);
        for(int r = 0; r < KB_ROWS; r++) {
            for(int c = 0; c < KB_COLS; c++) {
                int x = X0 + c * KW, ky = Y0 + r * KH;
                if(kb_seen[r][c]) {
                    canvas.fillRect(x, ky, KW - 1, KH - 1, TFT_DARKGREEN);
                    canvas.setTextColor(TFT_WHITE, TFT_DARKGREEN);
                } else {
                    canvas.drawRect(x, ky, KW - 1, KH - 1, TFT_DARKGREY);
                    canvas.setTextColor(TFT_WHITE, TFT_BLACK);
                }
                canvas.drawString(kb_label(r, c), x + KW / 2, ky + KH / 2);
            }
        }
        canvas.setTextDatum(top_left);
        canvas.setFont(&fonts::Font2);
        ui_footer(kb_enter_since || g0_down ? "Keep holding to give up" : "Broken key? Hold Enter or G0 2 s");
        ui_push();
    }
    return RES_NONE;
}

// ── 4. G0 button ────────────────────────────────────────────────────────

static Result g0_start(void) {
    return RES_NONE;
}

static Result g0_run(int key, bool draw) {
    (void)key;
    if(M5Cardputer.BtnA.wasPressed()) return finish(RES_PASS, "works");
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Press the G0 button.", TFT_WHITE);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// ── Three rising notes, for the speaker and headphone steps ────────────

static const float    TUNE_HZ[] = {523.25f, 659.25f, 783.99f};
static const int      TUNE_NOTES = sizeof(TUNE_HZ) / sizeof(TUNE_HZ[0]);
static const uint32_t NOTE_MS = 180, NOTE_GAP_MS = 60;
static const uint8_t  SPEAKER_VOLUME = 128;
// M5Unified squares the volume, so 40 is 20 dB below the speaker's 128:
// plenty in headphones, and not a shock if they are on already.
static const uint8_t  HEADPHONE_VOLUME = 40;

static int      tune_note = -1;  // next note to play, -1 = not playing
static uint32_t tune_next_ms = 0;

static void tune_start(uint8_t volume) {
    M5Cardputer.Speaker.begin();
    M5Cardputer.Speaker.setVolume(volume);
    tune_note = 0;
    tune_next_ms = millis();
}

static void tune_poll(void) {
    if(tune_note < 0 || (int32_t)(millis() - tune_next_ms) < 0) return;
    if(tune_note >= TUNE_NOTES) {
        tune_note = -1;
        return;
    }
    M5Cardputer.Speaker.tone(TUNE_HZ[tune_note], NOTE_MS);
    tune_next_ms += NOTE_MS + NOTE_GAP_MS;
    tune_note++;
}

static void tune_stop(void) {
    tune_note = -1;
    M5Cardputer.Speaker.stop();
}

// ── 5. Speaker ──────────────────────────────────────────────────────────

static Result speaker_start(void) {
    tune_start(SPEAKER_VOLUME);
    return RES_NONE;
}

static Result speaker_run(int key, bool draw) {
    tune_poll();
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Listen: three rising notes from the speaker. Did you hear them?", TFT_WHITE);
        ui_footer("Y yes  N no  R again  Esc skip");
        ui_push();
    }
    if(key == 'y') return finish(RES_PASS, "notes heard");
    if(key == 'n') return finish(RES_FAIL, "no sound heard");
    if(key == 'r') tune_start(SPEAKER_VOLUME);
    return RES_NONE;
}

// ── 6. Headphones ───────────────────────────────────────────────────────
// The Cardputer ADV turns its speaker off when a plug is in the headphone
// socket (M5Stack's Cardputer-Adv page). So the speaker going quiet shows
// the socket sees the plug, and the notes in the headphones show the sound
// gets through it.

static Result headphones_start(void) {
    set_phase(0);
    return RES_NONE;
}

static Result headphones_run(int key, bool draw) {
    tune_poll();
    if(g_phase == 0) {
        if(draw) {
            int y = begin_screen();
            ui_wrap(y, "Plug headphones in and hold them near your ears, not on them yet. No headphones? Esc skips.",
                    TFT_WHITE);
            ui_footer("Enter play  Esc skip");
            ui_push();
        }
        if(key == K_OK) {
            tune_start(HEADPHONE_VOLUME);
            set_phase(1);
        }
        return RES_NONE;
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Did the notes play in the headphones, with the speaker silent?", TFT_WHITE);
        ui_footer("Y yes  N no  R again  Esc skip");
        ui_push();
    }
    if(key == 'y') return finish(RES_PASS, "notes in the headphones, speaker silent");
    if(key == 'n') return finish(RES_FAIL, "no sound in the headphones, or the speaker kept playing");
    if(key == 'r') tune_start(HEADPHONE_VOLUME);
    return RES_NONE;
}

// ── 7. Microphone ───────────────────────────────────────────────────────
// The settings are the sound logger's (../cardputer_sound/src/main.cpp,
// which explains them): +21 dB analog and +12 dB digital gain, automatic
// level control off, samples passed on as the chip sends them. Levels are
// in dB below the loudest sound the chip can take (full scale = 0).

static const uint32_t   MIC_RATE = 16000;
static const size_t     MIC_BLOCK = MIC_RATE / 10;  // 100 ms
static const gpio_num_t MIC_DATA_PIN = GPIO_NUM_46;
static const uint8_t    ES8311_ADDR = 0x18;
static const uint8_t    REG_ADC_PGA = 0x14, REG_ADC_SCALE = 0x16, REG_ADC_ALC = 0x18;
static const uint8_t    ADC_PGA = 0x10 | 7;  // microphone input, 7 × 3 dB
static const uint8_t    ADC_SCALE = 2;       // 2 × 6 dB
static const uint8_t    ADC_ALC_OFF = 0x00;
static const uint32_t   CODEC_I2C_HZ = 100000;

static const uint32_t MIC_WARMUP_MS = 1000;  // it sends only zeros at first
static const uint32_t MIC_QUIET_MS = 2000;
static const uint32_t MIC_LOUD_TIMEOUT_MS = 15000;
// A clap or a loud "hello" must beat the quiet level by MIC_LOUDER_DB and
// reach MIC_LOUD_DB. A quiet room sits near -80 dB with these settings, a
// clap close by near -20.
static const float    MIC_LOUDER_DB = 20.0f;
static const float    MIC_LOUD_DB = -50.0f;

static int16_t mic_buf[MIC_BLOCK];
static bool    mic_running = false;
static bool    mic_waiting = false;  // a block has been asked for
static float   mic_db = -120.0f;     // the last block's level
static int16_t mic_lo = 0, mic_hi = 0;
static bool    mic_block_new = false;
// The quiet level. Blocks of one flat value (the chip sending only zeros,
// or the -1 of a stuck data pin) count separately and not in the level.
static double  mic_quiet_power = 0.0;
static int     mic_quiet_blocks = 0;
static int     mic_flat_blocks = 0;
static float   mic_quiet_db = 0.0f, mic_loudest_db = -120.0f;

static bool codec_write(uint8_t reg, uint8_t v) {
    return M5.In_I2C.writeRegister8(ES8311_ADDR, reg, v, CODEC_I2C_HZ);
}

static bool codec_read(uint8_t reg, uint8_t* v) {
    return M5.In_I2C.readRegister(ES8311_ADDR, reg, v, 1, CODEC_I2C_HZ);
}

// Returns NULL when the microphone is running, otherwise what went wrong.
static const char* mic_begin(void) {
    M5Cardputer.Speaker.end();  // the speaker and microphone share the sound chip

    // M5Unified drives pin 46 high as an output at start-up and doesn't give
    // it back on the Cardputer; it carries the microphone's samples, so the
    // ESP32 would read its own high output (every sample -1). Release it.
    gpio_set_direction(MIC_DATA_PIN, GPIO_MODE_INPUT);
    gpio_pulldown_en(MIC_DATA_PIN);

    auto cfg = M5Cardputer.Mic.config();
    cfg.sample_rate = MIC_RATE;
    cfg.over_sampling = 1;
    cfg.magnification = 2;
    cfg.noise_filter_level = 0;
    M5Cardputer.Mic.config(cfg);
    if(!M5Cardputer.Mic.begin()) return "microphone didn't start";
    mic_running = true;

    codec_write(REG_ADC_PGA, ADC_PGA);
    codec_write(REG_ADC_SCALE, ADC_SCALE);
    codec_write(REG_ADC_ALC, ADC_ALC_OFF);
    uint8_t pga = 0, scale = 0, alc = 0;
    bool ok = codec_read(REG_ADC_PGA, &pga) && codec_read(REG_ADC_SCALE, &scale) && codec_read(REG_ADC_ALC, &alc);
    if(!ok) return "sound chip doesn't answer";
    if(pga != ADC_PGA || (scale & 0x07) != ADC_SCALE || (alc & 0x80)) return "sound chip didn't take its settings";
    return nullptr;
}

static void mic_poll(void) {
    if(!mic_running || M5Cardputer.Mic.isRecording()) return;
    if(mic_waiting) {
        // Level of the block, with any steady offset taken out.
        int64_t sum = 0;
        int16_t lo = mic_buf[0], hi = mic_buf[0];
        for(size_t i = 0; i < MIC_BLOCK; i++) {
            sum += mic_buf[i];
            if(mic_buf[i] < lo) lo = mic_buf[i];
            if(mic_buf[i] > hi) hi = mic_buf[i];
        }
        double mean = (double)sum / MIC_BLOCK, power = 0.0;
        for(size_t i = 0; i < MIC_BLOCK; i++) {
            double d = mic_buf[i] - mean;
            power += d * d;
        }
        power /= MIC_BLOCK;
        double rms = sqrt(power);
        mic_db = 20.0f * log10f((float)fmax(rms, 0.5) / 32768.0f);
        mic_lo = lo;
        mic_hi = hi;
        mic_block_new = true;
    }
    mic_waiting = M5Cardputer.Mic.record(mic_buf, MIC_BLOCK, MIC_RATE);
}

static void mic_stop(void) {
    if(mic_running) {
        M5Cardputer.Mic.end();
        mic_running = false;
    }
    mic_waiting = false;
    M5Cardputer.Speaker.begin();
}

static Result microphone_start(void) {
    mic_block_new = false;
    mic_quiet_power = 0.0;
    mic_quiet_blocks = 0;
    mic_flat_blocks = 0;
    mic_loudest_db = -120.0f;
    set_phase(0);
    return RES_NONE;
}

static void draw_level_bar(int y) {
    // -90 dB at the left edge, 0 (full scale) at the right.
    const int W = canvas.width() - 4;
    int w = (int)((mic_db + 90.0f) / 90.0f * W);
    if(w < 0) w = 0;
    if(w > W) w = W;
    canvas.drawRect(2, y, W, 12, TFT_DARKGREY);
    bool loud = g_phase == 3 && mic_db >= mic_quiet_db + MIC_LOUDER_DB && mic_db >= MIC_LOUD_DB;
    canvas.fillRect(2, y, w, 12, loud ? TFT_GREEN : TFT_CYAN);
}

static Result microphone_run(int key, bool draw) {
    (void)key;
    if(g_phase == 0) {
        const char* err = mic_begin();
        if(err) return finish(RES_FAIL, "%s", err);
        set_phase(1);
        return RES_NONE;
    }
    mic_poll();
    bool block = mic_block_new;
    mic_block_new = false;

    if(g_phase == 1 && phase_ms() >= MIC_WARMUP_MS) set_phase(2);
    if(g_phase == 2) {
        if(block && mic_lo == mic_hi) {
            mic_flat_blocks++;
        } else if(block) {
            mic_quiet_power += pow(10.0, mic_db / 10.0);
            mic_quiet_blocks++;
        }
        if(phase_ms() >= MIC_QUIET_MS) {
            if(mic_quiet_blocks == 0 && mic_flat_blocks > 0) {
                return finish(RES_FAIL, "flat line: every sample is %d", mic_lo);
            }
            if(mic_quiet_blocks == 0) return finish(RES_FAIL, "no sound arrived from the microphone");
            mic_quiet_db = 10.0f * log10f((float)(mic_quiet_power / mic_quiet_blocks));
            set_phase(3);
        }
    }
    if(g_phase == 3) {
        if(block && mic_db > mic_loudest_db) mic_loudest_db = mic_db;
        if(mic_loudest_db >= mic_quiet_db + MIC_LOUDER_DB && mic_loudest_db >= MIC_LOUD_DB) {
            return finish(RES_PASS, "quiet %.0f dB, loud %.0f dB", mic_quiet_db, mic_loudest_db);
        }
        if(phase_ms() >= MIC_LOUD_TIMEOUT_MS) {
            return finish(RES_FAIL, "no loud sound: quiet %.0f dB, loudest %.0f dB", mic_quiet_db, mic_loudest_db);
        }
    }

    if(draw) {
        int y = begin_screen();
        if(g_phase < 3) {
            ui_wrap(y, "Stay quiet for a moment...", TFT_YELLOW);
        } else {
            ui_wrap(y, "Now clap twice, or say \"hello\" loudly, near the Cardputer.", TFT_WHITE);
        }
        ui_line(y, TFT_DARKGREY);
        canvas.printf("Level %.0f dB", mic_db);
        if(g_phase == 3) canvas.printf("  (quiet %.0f)", mic_quiet_db);
        draw_level_bar(y + 2);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// ── 8. Motion sensor ────────────────────────────────────────────────────
// Lying still it should feel 1 g of gravity and turn at about 0 °/s. Turned
// over, gravity should point the other way; shaken, both parts must react.

static const uint32_t IMU_EVERY_MS = 10;
static const float    STILL_DPS = 4.0f;      // turning slower than this counts as still
static const float    STILL_G_CHANGE = 0.05f;
static const uint32_t STILL_MS = 2000;
static const uint32_t TURNED_STILL_MS = 1000;
static const uint32_t SETTLE_TIMEOUT_MS = 30000;
static const uint32_t SHAKE_TIMEOUT_MS = 20000;
static const float    SHAKE_DPS = 200.0f;
static const float    SHAKE_G = 1.8f;

struct ImuState {
    uint32_t last_ms = 0;
    uint32_t still_since = 0;  // 0 = moving
    float    sum[3] = {0, 0, 0};
    float    gyro_sum = 0.0f;
    int      n = 0;
    float    prev_mag = 0.0f;
    float    down[3] = {0, 0, 0};  // gravity's direction lying still, length 1
    float    rest_g = 0.0f, rest_dps = 0.0f;
    float    peak_dps = 0.0f, peak_g = 0.0f;
    float    gyro_now = 0.0f, g_now = 0.0f;
};
static ImuState imu;

static Result motion_start(void) {
    imu = ImuState();
    set_phase(0);
    return RES_NONE;
}

// Takes one reading; returns false between readings.
static bool imu_sample(float a[3], float* gyro_mag) {
    uint32_t now = millis();
    if(now - imu.last_ms < IMU_EVERY_MS) return false;
    imu.last_ms = now;
    float g[3];
    M5.Imu.getAccel(&a[0], &a[1], &a[2]);
    M5.Imu.getGyro(&g[0], &g[1], &g[2]);
    *gyro_mag = sqrtf(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]);
    return true;
}

// Keeps a running mean of the reading while the Cardputer stays still.
static void still_track(const float a[3], float gyro_mag) {
    float mag = sqrtf(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    bool moving = gyro_mag > STILL_DPS || fabsf(mag - imu.prev_mag) > STILL_G_CHANGE;
    imu.prev_mag = mag;
    if(moving) {
        imu.still_since = 0;
        imu.n = 0;
        imu.sum[0] = imu.sum[1] = imu.sum[2] = imu.gyro_sum = 0.0f;
        return;
    }
    if(!imu.still_since) imu.still_since = millis();
    for(int i = 0; i < 3; i++) imu.sum[i] += a[i];
    imu.gyro_sum += gyro_mag;
    imu.n++;
}

static uint32_t still_ms(void) {
    return imu.still_since ? millis() - imu.still_since : 0;
}

static Result motion_run(int key, bool draw) {
    (void)key;
    if(!M5.Imu.isEnabled()) return finish(RES_FAIL, "motion sensor not found");

    float a[3], gyro_mag;
    if(imu_sample(a, &gyro_mag)) {
        imu.gyro_now = gyro_mag;
        imu.g_now = sqrtf(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
        if(g_phase < 2) still_track(a, gyro_mag);
        if(g_phase == 2) {
            if(gyro_mag > imu.peak_dps) imu.peak_dps = gyro_mag;
            if(imu.g_now > imu.peak_g) imu.peak_g = imu.g_now;
        }
    }

    if(g_phase == 0) {
        if(still_ms() >= STILL_MS && imu.n > 0) {
            float m[3] = {imu.sum[0] / imu.n, imu.sum[1] / imu.n, imu.sum[2] / imu.n};
            float mag = sqrtf(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
            imu.rest_g = mag;
            imu.rest_dps = imu.gyro_sum / imu.n;
            if(mag < 0.9f || mag > 1.1f) {
                return finish(RES_FAIL, "reads %.2f g lying still (should be about 1)", mag);
            }
            for(int i = 0; i < 3; i++) imu.down[i] = m[i] / mag;
            set_phase(1);
        } else if(phase_ms() > SETTLE_TIMEOUT_MS) {
            return finish(RES_FAIL, "never still: turning at %.0f deg/s, %.2f g", imu.gyro_now, imu.g_now);
        }
    } else if(g_phase == 1) {
        if(still_ms() >= TURNED_STILL_MS && imu.n > 0) {
            float m[3] = {imu.sum[0] / imu.n, imu.sum[1] / imu.n, imu.sum[2] / imu.n};
            float mag = sqrtf(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
            float dot = (m[0] * imu.down[0] + m[1] * imu.down[1] + m[2] * imu.down[2]) / (mag > 0 ? mag : 1);
            if(dot < -0.8f) set_phase(2);
        }
        if(g_phase == 1 && phase_ms() > SETTLE_TIMEOUT_MS) return finish(RES_FAIL, "didn't see it turn over");
    } else {
        if(imu.peak_dps > SHAKE_DPS && imu.peak_g > SHAKE_G) {
            return finish(RES_PASS, "%.2f g and %.1f deg/s lying still; turn and shake seen", imu.rest_g,
                          imu.rest_dps);
        }
        if(phase_ms() > SHAKE_TIMEOUT_MS) {
            return finish(RES_FAIL, "shake: turning peak %.0f deg/s, push peak %.1f g", imu.peak_dps, imu.peak_g);
        }
    }

    if(draw) {
        int y = begin_screen();
        if(g_phase == 0) ui_wrap(y, "Lay the Cardputer flat on a table and don't touch it.", TFT_WHITE);
        else if(g_phase == 1) ui_wrap(y, "Now turn it over and lay it flat again.", TFT_WHITE);
        else ui_wrap(y, "Now pick it up and give it a good shake.", TFT_WHITE);
        ui_line(y, TFT_DARKGREY);
        canvas.printf("%.2f g  turning %.0f deg/s", imu.g_now, imu.gyro_now);
        if(g_phase < 2 && imu.still_since) {
            ui_line(y, TFT_DARKGREY);
            canvas.print("still...");
        }
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// ── 9. SD card ──────────────────────────────────────────────────────────

static const uint32_t SD_HZ = 25000000;
static const char* const SD_TEST_FILE = "/devtest.tmp";
static const size_t   SD_CHUNK = 4096;
static const int      SD_CHUNKS = 64;  // 256 KB
static const char* const REPORT_DIR = "/biomapping";

static uint8_t sd_buf[SD_CHUNK];
static bool    sd_mounted = false;

static bool sd_mount(void) {
    if(sd_mounted) return true;
    int cs = M5.getPin(m5::pin_name_t::sd_spi_ss);
    SPI.begin(M5.getPin(m5::pin_name_t::sd_spi_sclk), M5.getPin(m5::pin_name_t::sd_spi_miso),
              M5.getPin(m5::pin_name_t::sd_spi_mosi), cs);
    sd_mounted = SD.begin(cs, SPI, SD_HZ);
    return sd_mounted;
}

static void sd_fill(int chunk) {
    for(size_t i = 0; i < SD_CHUNK; i++) sd_buf[i] = (uint8_t)(i * 7 + chunk * 13);
}

static Result sd_test(void) {
    if(!sd_mount()) return finish(RES_FAIL, "no card found");
    double gb = SD.cardSize() / 1073741824.0;
    double free_gb = (SD.totalBytes() - SD.usedBytes()) / 1073741824.0;

    File f = SD.open(SD_TEST_FILE, FILE_WRITE);
    if(!f) return finish(RES_FAIL, "can't make a file");
    uint32_t t0 = millis();
    for(int c = 0; c < SD_CHUNKS; c++) {
        sd_fill(c);
        if(f.write(sd_buf, SD_CHUNK) != SD_CHUNK) {
            f.close();
            SD.remove(SD_TEST_FILE);
            return finish(RES_FAIL, "write failed (card full?)");
        }
    }
    f.close();
    uint32_t write_ms = millis() - t0;

    f = SD.open(SD_TEST_FILE, FILE_READ);
    if(!f) return finish(RES_FAIL, "can't open the file again");
    static uint8_t got[SD_CHUNK];
    bool same = true;
    t0 = millis();
    for(int c = 0; c < SD_CHUNKS && same; c++) {
        if(f.read(got, SD_CHUNK) != SD_CHUNK) {
            same = false;
            break;
        }
        sd_fill(c);
        same = memcmp(got, sd_buf, SD_CHUNK) == 0;
    }
    uint32_t read_ms = millis() - t0;
    f.close();
    SD.remove(SD_TEST_FILE);
    if(!same) return finish(RES_FAIL, "what was read back differs from what was written");

    const double kb = SD_CHUNK * SD_CHUNKS / 1024.0;
    return finish(RES_PASS, "%.0f GB card, %.1f GB free; writes %.0f KB/s, reads %.0f KB/s", gb, free_gb,
                  kb * 1000.0 / (write_ms ? write_ms : 1), kb * 1000.0 / (read_ms ? read_ms : 1));
}

static Result sd_start(void) {
    set_phase(0);
    return RES_NONE;
}

static Result sd_run(int key, bool draw) {
    (void)key;
    // Draw "testing" first: the test holds up the loop for a second or two.
    if(g_phase == 1) return sd_test();
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Writing and reading a test file...", TFT_WHITE);
        ui_push();
        set_phase(1);
    }
    return RES_NONE;
}

// ── 10. Battery ─────────────────────────────────────────────────────────

static Result battery_start(void) {
    return RES_NONE;
}

static Result battery_run(int key, bool draw) {
    (void)key;
    (void)draw;
    int32_t sum = 0;
    for(int i = 0; i < 5; i++) sum += M5.Power.getBatteryVoltage();
    float v = sum / 5 / 1000.0f;
    int level = M5.Power.getBatteryLevel();
    if(v < 3.3f || v > 4.4f) return finish(RES_FAIL, "reads %.2f V (should be 3.3-4.4)", v);
    return finish(RES_PASS, "%.2f V, about %d%% full", v, level);
}

// ── 11. Wi-Fi ───────────────────────────────────────────────────────────
// A scan for nearby networks: the radio has to receive to find any.

static const uint32_t WIFI_TIMEOUT_MS = 20000;

static Result wifi_start(void) {
    WiFi.mode(WIFI_STA);
    WiFi.disconnect();
    WiFi.scanNetworks(true);  // in the background
    set_phase(0);
    return RES_NONE;
}

static Result wifi_run(int key, bool draw) {
    (void)key;
    int n = WiFi.scanComplete();
    if(n == WIFI_SCAN_FAILED) return finish(RES_FAIL, "scan failed");
    if(n >= 0) {
        if(n == 0) return finish(RES_FAIL, "no networks heard (try near a Wi-Fi router)");
        int best = -200;
        for(int i = 0; i < n; i++) {
            if(WiFi.RSSI(i) > best) best = WiFi.RSSI(i);
        }
        return finish(RES_PASS, "%d networks, strongest %d dBm", n, best);
    }
    if(phase_ms() > WIFI_TIMEOUT_MS) return finish(RES_FAIL, "scan didn't finish");
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Looking for Wi-Fi networks...", TFT_WHITE);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

static void wifi_stop(void) {
    WiFi.scanDelete();
    WiFi.mode(WIFI_OFF);
}

// ── 12. Bluetooth ───────────────────────────────────────────────────────
// A short scan for nearby Bluetooth devices (phones, watches, earbuds...).

static const uint32_t BLE_SCAN_S = 4;
static const uint32_t BLE_TIMEOUT_MS = 10000;

static std::atomic<bool> ble_done{false};
static std::atomic<int>  ble_count{0};
static std::atomic<int>  ble_best{-200};

static void on_scan_done(BLEScanResults results) {
    int n = results.getCount();
    int best = -200;
    for(int i = 0; i < n; i++) {
        int rssi = results.getDevice(i).getRSSI();
        if(rssi > best) best = rssi;
    }
    ble_count = n;
    ble_best = best;
    ble_done = true;
}

static Result bluetooth_start(void) {
    if(!BLEDevice::getInitialized()) BLEDevice::init("BioMap test");
    BLEScan* scan = BLEDevice::getScan();
    scan->setActiveScan(false);  // listen only
    scan->setInterval(100);
    scan->setWindow(99);
    scan->clearResults();
    ble_done = false;
    set_phase(0);
    if(!scan->start(BLE_SCAN_S, on_scan_done, false)) {
        return finish(RES_FAIL, "scan didn't start");
    }
    return RES_NONE;
}

static Result bluetooth_run(int key, bool draw) {
    (void)key;
    if(ble_done) {
        if(ble_count == 0) return finish(RES_FAIL, "no devices heard (a phone with Bluetooth on is enough)");
        return finish(RES_PASS, "%d devices, strongest %d dBm", ble_count.load(), ble_best.load());
    }
    if(phase_ms() > BLE_TIMEOUT_MS) return finish(RES_FAIL, "scan didn't finish");
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Listening for Bluetooth devices nearby...", TFT_WHITE);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

static void bluetooth_stop(void) {
    BLEScan* scan = BLEDevice::getScan();
    scan->stop();
    scan->clearResults();
}

// ── Is the Bio Mapping board there at all? ──────────────────────────────
// The test also runs on a bare Cardputer. With no board, the GSR converter
// and the GPS are both silent, and their steps are skipped rather than
// failed. If only one of the two answers, the board is there and the silent
// one fails. (A board whose cable is unplugged looks the same as no board.)
//
// The GPS is tried at both speeds from start-up, so by BOARD_DECIDE_MS a
// connected GPS has had two tries at each.
static const uint32_t BOARD_DECIDE_MS = 12000;
static const char* const NO_BOARD = "no Bio Mapping board found (GSR converter and GPS both silent)";

// 1 = found, 0 = not found, -1 = too soon after start-up to say.
static int board_found(void) {
    if(gsr_board().present || gps_status().ever_locked) return 1;
    return millis() < BOARD_DECIDE_MS ? -1 : 0;
}

// ── 13. GSR converter ───────────────────────────────────────────────────

static const uint32_t ADC_WATCH_S = 3;
static const uint32_t ADC_MIN_READS = 700;  // about 860 a second when all is well
static uint32_t       g_seconds = 0;        // whole seconds since the step began

static Result adc_start(void) {
    gsr_reset_counters();
    g_seconds = 0;
    return RES_NONE;
}

static Result adc_run(int key, bool draw) {
    (void)key;
    const GsrBoard& g = gsr_board();
    if(g_new_second) g_seconds++;
    if(g_seconds > ADC_WATCH_S) {
        if(!g.bus_open) return finish(RES_FAIL, "couldn't open G5/G3 as an I2C bus");
        if(!g.present) {
            int board = board_found();
            if(board == 0) return finish(RES_SKIP, "%s", NO_BOARD);
            if(board == 1) return finish(RES_FAIL, "converter not found, but the GPS answers: check the cable");
            // Too soon to tell: keep waiting.
        }
    }
    if(g_seconds > ADC_WATCH_S && g.present) {
        if(isnan(g.bias_mv)) return finish(RES_FAIL, "bias not measured");
        if(g.bias_mv < GSR_BIAS_MIN_MV || g.bias_mv > GSR_BIAS_MAX_MV) {
            return finish(RES_FAIL, "bias %.0f mV (should be about 500): check the board's 3.3 V", g.bias_mv);
        }
        if(g.errors) return finish(RES_FAIL, "%lu failed reads in %lu s", (unsigned long)g.errors,
                                   (unsigned long)ADC_WATCH_S);
        if(g.reads_per_s < ADC_MIN_READS) {
            return finish(RES_FAIL, "only %lu readings a second", (unsigned long)g.reads_per_s);
        }
        return finish(RES_PASS, "bias %.0f mV (supply %.2f V), %lu readings a second", g.bias_mv,
                      g.bias_mv * 6.6f / 1000.0f, (unsigned long)g.reads_per_s);
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Checking the GSR converter on the Bio Mapping board...", TFT_WHITE);
        ui_line(y, TFT_DARKGREY);
        if(!g.present) canvas.print("not found yet");
        else if(isnan(g.bias_mv)) canvas.printf("%lu/s", (unsigned long)g.reads_per_s);
        else canvas.printf("bias %.0f mV  %lu/s", g.bias_mv, (unsigned long)g.reads_per_s);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// The GSR steps after this one need the converter.
static Result need_converter(void) {
    if(gsr_board().present) return RES_NONE;
    return finish(RES_SKIP, "%s", board_found() == 0 ? NO_BOARD : "no GSR converter");
}

// ── 14. GSR with nothing plugged in ─────────────────────────────────────

static const int      AVG_SECONDS = 3;
static const uint32_t OPEN_SETTLE_MS = 1000;

static Result open_start(void) {
    set_phase(0);
    return need_converter();
}

static Result open_run(int key, bool draw) {
    if(g_phase == 0) {
        if(key == K_OK) set_phase(1);
        if(draw) {
            int y = begin_screen();
            ui_wrap(y, "Unplug the finger cuffs, so nothing is in the cuff socket.", TFT_WHITE);
            ui_footer("Enter ready  Esc skip");
            ui_push();
        }
        return RES_NONE;
    }
    if(g_phase == 1 && phase_ms() >= OPEN_SETTLE_MS) {
        gsr_average_start(AVG_SECONDS);
        set_phase(2);
    }
    float counts;
    int state = g_phase == 2 ? gsr_average_state(&counts) : 0;
    if(state == -1) return finish(RES_FAIL, "no readings");
    if(state == 1) {
        if(fabsf(counts) > GSR_ZERO_MAX_COUNTS) {
            return finish(RES_FAIL, "reads %+.0f counts (%.0f nS): something is connected or leaking", counts,
                          gsr_offset_ns(counts));
        }
        // Kept as the zero for the next steps and the live screen.
        gsr_set_zero(counts);
        return finish(RES_PASS, "reads %+.0f counts (%.0f nS) with nothing plugged in", counts, gsr_offset_ns(counts));
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Measuring: don't touch the socket.", TFT_YELLOW);
        ui_line(y, TFT_DARKGREY);
        if(g_phase == 2) canvas.printf("%d s", gsr_average_seconds_left());
        ui_push();
    }
    return RES_NONE;
}

// ── 15. GSR with a fixed resistor ───────────────────────────────────────
// The reading has no calibration applied (only the zero), so it is allowed
// a few percent: the printed board's parts alone keep it closer than this,
// as long as the resistor itself is a 1 % one.
//
// The values allowed sit well inside what the main firmware takes as a
// reading (100 to 75,000 nS: 13.3 kohm to 10 Mohm, GSR_VALID_MIN_NS and
// GSR_VALID_MAX_NS in core/gsr_sensor.h), so a reading a few percent off is
// never taken for open circuit or a short.

static const float    RES_MIN_KOHM = 15.0f, RES_MAX_KOHM = 4700.0f;
static const float    RES_TOLERANCE_PCT = 5.0f;
static const uint32_t RES_SETTLE_MS = 2000;

static char  res_typed[8] = "";
static float res_kohm = 0.0f;
static bool  res_out_of_range = false;  // Enter was pressed on a value outside the range

static Result resistor_start(void) {
    res_typed[0] = 0;
    res_out_of_range = false;
    set_phase(0);
    return need_converter();
}

static Result resistor_run(int key, bool draw) {
    if(g_phase == 0) {
        size_t len = strlen(res_typed);
        if(((key >= '0' && key <= '9') || key == '.') && len < sizeof(res_typed) - 1) {
            res_typed[len] = (char)key;
            res_typed[len + 1] = 0;
            res_out_of_range = false;
        } else if(key == K_DEL && len > 0) {
            res_typed[len - 1] = 0;
            res_out_of_range = false;
        } else if(key == K_OK && len > 0) {
            res_kohm = atof(res_typed);
            res_out_of_range = res_kohm < RES_MIN_KOHM || res_kohm > RES_MAX_KOHM;
            if(!res_out_of_range) set_phase(1);
        }
        if(draw) {
            int y = begin_screen();
            ui_wrap(y, "Put a 1% resistor, 15k to 4.7M, in the cuff socket. Type its value in kohm (220 for 220k), Enter. None? Esc.",
                    TFT_WHITE);
            ui_line(y, TFT_CYAN);
            canvas.printf("> %s kohm", res_typed);
            if(res_out_of_range) {
                ui_line(y, TFT_YELLOW);
                canvas.printf("Use %.0f to %.0f kohm", RES_MIN_KOHM, RES_MAX_KOHM);
            }
            ui_footer("Enter go  Esc skip");
            ui_push();
        }
        return RES_NONE;
    }
    if(g_phase == 1) {
        if(phase_ms() >= RES_SETTLE_MS) {
            gsr_average_start(AVG_SECONDS);
            set_phase(2);
        }
    } else {
        float counts;
        int state = gsr_average_state(&counts);
        if(state == -1) return finish(RES_FAIL, "no readings");
        if(state == 1) {
            float ns = gsr_counts_to_ns(counts);
            float expect = 1e6f / res_kohm;
            float err = (ns - expect) / expect * 100.0f;
            Result r = fabsf(err) <= RES_TOLERANCE_PCT ? RES_PASS : RES_FAIL;
            if(r == RES_FAIL && ns < GSR_VALID_MIN_NS) {
                return finish(RES_FAIL, "%g kohm reads as nothing plugged in", res_kohm);
            }
            return finish(r, "%g kohm reads %.0f nS (should be %.0f): %+.1f%%", res_kohm, ns, expect, err);
        }
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Measuring: hands off.", TFT_YELLOW);
        ui_line(y, TFT_DARKGREY);
        canvas.printf("%g kohm  now %.0f nS", res_kohm, gsr_board().ns);
        ui_push();
    }
    return RES_NONE;
}

// ── 16. GSR on fingers ──────────────────────────────────────────────────

static const float    SKIN_MIN_NS = 300.0f;  // dry fingers still read about 1,000
static const uint32_t SKIN_SECONDS = 2;
static const uint32_t SKIN_TIMEOUT_MS = 40000;
static uint32_t       skin_run_s = 0;  // seconds in a row above SKIN_MIN_NS

static Result fingers_start(void) {
    skin_run_s = 0;
    set_phase(0);
    return need_converter();
}

static Result fingers_run(int key, bool draw) {
    (void)key;
    const GsrBoard& g = gsr_board();
    if(g_new_second) skin_run_s = g.ns >= SKIN_MIN_NS ? skin_run_s + 1 : 0;
    if(skin_run_s >= SKIN_SECONDS) return finish(RES_PASS, "%.0f nS on fingers", g.ns);
    if(phase_ms() > SKIN_TIMEOUT_MS) {
        return finish(RES_FAIL, "only %.0f nS: do the cuffs touch the skin?", g.ns);
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Plug the finger cuffs back in and put them on two fingers.", TFT_WHITE);
        ui_line(y, TFT_DARKGREY);
        if(g.ns < GSR_VALID_MIN_NS) canvas.print("nothing yet");
        else canvas.printf("%.0f nS", g.ns);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// ── 17. GPS data ────────────────────────────────────────────────────────
// The GPS has been listening since start-up, so this is usually instant.

// Since start-up: two tries at each speed. The step itself waits at least
// GPS_DATA_MIN_WAIT_MS, so a GPS that has only just woken can answer.
static const uint32_t GPS_DATA_TIMEOUT_MS = 12000;
static const uint32_t GPS_DATA_MIN_WAIT_MS = 2000;

static Result gps_data_start(void) {
    set_phase(0);
    if(!gps_status().locked && board_found() == 0) return finish(RES_SKIP, "%s", NO_BOARD);
    return RES_NONE;
}

static Result gps_data_run(int key, bool draw) {
    (void)key;
    const GpsStatus& p = gps_status();
    if(p.locked && p.good_per_s > 0) {
        return finish(RES_PASS, "data at %lu baud, %lu sentences a second", (unsigned long)p.baud,
                      (unsigned long)p.good_per_s);
    }
    if(millis() > GPS_DATA_TIMEOUT_MS && phase_ms() > GPS_DATA_MIN_WAIT_MS) {
        if(p.bytes_per_s == 0) return finish(RES_FAIL, "no data from the GPS: check the cable");
        return finish(RES_FAIL, "data arrives but can't be read (%lu bytes a second)", (unsigned long)p.bytes_per_s);
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Waiting for data from the GPS...", TFT_WHITE);
        ui_line(y, TFT_DARKGREY);
        canvas.printf("%lu baud  %lu bytes/s", (unsigned long)p.baud, (unsigned long)p.bytes_per_s);
        ui_footer("Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// ── 18. GPS satellites ──────────────────────────────────────────────────

static Result gps_sats_start(void) {
    if(!gps_status().locked) return finish(RES_SKIP, "%s", board_found() == 0 ? NO_BOARD : "no GPS data");
    return RES_NONE;
}

static Result gps_sats_run(int key, bool draw) {
    const GpsStatus& p = gps_status();
    if(p.fix > 0) {
        return finish(RES_PASS, "fix after %lu s: %d satellites used, best signal %d dB-Hz", (unsigned long)p.ttff_s,
                      p.used, p.best_cno);
    }
    if(key == K_OK) {
        if(p.heard == 0) return finish(RES_SKIP, "no satellites heard: try outdoors");
        return finish(RES_SKIP, "no fix yet: %d satellites heard, best signal %d dB-Hz", p.heard, p.best_cno);
    }
    if(draw) {
        int y = begin_screen();
        ui_wrap(y, "Waiting for a fix. Outdoors, or by a window, GPS side up.", TFT_WHITE);
        ui_line(y, TFT_WHITE);
        canvas.printf("Satellites heard %d, seen %d", p.heard, p.in_view);
        ui_line(y, TFT_WHITE);
        if(p.heard) canvas.printf("Best signal %d dB-Hz", p.best_cno);
        else canvas.print("No signal yet");
        ui_line(y, TFT_DARKGREY);
        uint32_t up = millis() / 1000;
        canvas.printf("%lu:%02lu since start-up", (unsigned long)(up / 60), (unsigned long)(up % 60));
        ui_footer("Enter stop waiting  Esc skip");
        ui_push();
    }
    return RES_NONE;
}

// ── The steps in order ──────────────────────────────────────────────────

struct Step {
    const char* name;
    // Returns RES_NONE to go on, or a result to end the step straight away
    // (a part it needs is missing, say).
    Result (*start)(void);
    // One pass: returns RES_NONE while the step goes on. draw: time to
    // redraw the screen (every 100 ms, and after a key).
    Result (*run)(int key, bool draw);
    // Puts things back (sound, radio, brightness) however the step ended.
    void (*stop)(void);
    bool esc_skips;
};

static const Step STEPS[] = {
    {"Screen colours", colours_start, colours_run, nullptr, true},
    {"Backlight", backlight_start, backlight_run, backlight_stop, true},
    {"Keyboard", keyboard_start, keyboard_run, nullptr, false},
    {"G0 button", g0_start, g0_run, nullptr, true},
    {"Speaker", speaker_start, speaker_run, tune_stop, true},
    {"Headphones", headphones_start, headphones_run, tune_stop, true},
    {"Microphone", microphone_start, microphone_run, mic_stop, true},
    {"Motion sensor", motion_start, motion_run, nullptr, true},
    {"SD card", sd_start, sd_run, nullptr, true},
    {"Battery", battery_start, battery_run, nullptr, true},
    {"Wi-Fi", wifi_start, wifi_run, wifi_stop, true},
    {"Bluetooth", bluetooth_start, bluetooth_run, bluetooth_stop, true},
    {"GSR converter", adc_start, adc_run, nullptr, true},
    {"GSR open circuit", open_start, open_run, nullptr, true},
    {"GSR resistor", resistor_start, resistor_run, nullptr, true},
    {"GSR fingers", fingers_start, fingers_run, nullptr, true},
    {"GPS data", gps_data_start, gps_data_run, nullptr, true},
    {"GPS satellites", gps_sats_start, gps_sats_run, nullptr, true},
};
static const int N_STEPS = sizeof(STEPS) / sizeof(STEPS[0]);

// ── Running the steps ───────────────────────────────────────────────────

enum Stage { StageStep, StageShowResult, StageResults, StageDetails };

static Stage    g_stage = StageStep;
static int      g_cur = 0;
static bool     g_single = false;  // redoing one step from the results screen
static uint32_t g_last_draw_ms = 0;
static uint32_t g_shown_ms = 0;    // when the step's result went up

static Result g_result[N_STEPS];
static char   g_details[N_STEPS][DETAIL_LEN];

static int  g_sel = 0, g_top = 0;  // results screen: selected line, first line shown
static char g_save_msg[40] = "";
static char g_report_name[24] = "";  // "test_0003.csv" once saved

static int begin_screen(void) {
    canvas.fillSprite(TFT_BLACK);
    int y = 0;
    ui_line(y, TFT_CYAN);
    canvas.printf("%d/%d  %s", g_cur + 1, N_STEPS, STEPS[g_cur].name);
    return y;
}

static void end_step(Result r);

static void start_step(int i) {
    g_cur = i;
    g_stage = StageStep;
    g_detail[0] = 0;
    g_last_draw_ms = 0;
    set_phase(0);
    Result r = STEPS[i].start();
    if(r != RES_NONE) end_step(r);
}

static void end_step(Result r) {
    if(STEPS[g_cur].stop) STEPS[g_cur].stop();
    g_result[g_cur] = r;
    snprintf(g_details[g_cur], DETAIL_LEN, "%s", g_detail);
    Serial.printf("[Test] %s | %s | %s\n", RESULT_TEXT[r], STEPS[g_cur].name, g_detail);
    g_stage = StageShowResult;
    g_shown_ms = millis();
}

static void csv_field(Print& out, const char* s) {
    // Details never need quoting except for commas, which become semicolons.
    for(; *s; s++) out.write((uint8_t)(*s == ',' ? ';' : *s));
}

// The whole report, the same on the card and over USB.
static void print_report(Print& out) {
    out.printf("# Bio Mapping device test\n");
    out.printf("# Firmware,%s\n", TEST_FIRMWARE);
    out.printf("# Device,%s\n", dev.name);
    // The Cardputer has no clock of its own, so the date comes from the GPS.
    const GpsStatus& p = gps_status();
    if(!p.date_time[0]) {
        out.printf("# GPS time,unknown\n");
    } else {
        out.printf("# GPS time,%s UTC", p.date_time);
        uint32_t age_s = (millis() - p.date_time_ms) / 1000;
        if(age_s > 10) out.printf(" (heard %lu s before this was saved)", (unsigned long)age_s);
        out.printf("\n");
    }
    out.printf("step,result,details\n");
    for(int i = 0; i < N_STEPS; i++) {
        csv_field(out, STEPS[i].name);
        out.printf(",%s,", g_result[i] == RES_NONE ? "not done" : RESULT_TEXT[g_result[i]]);
        csv_field(out, g_details[i]);
        out.print("\n");
    }
}

// Saves the results to /biomapping/test_NNNN.csv on the card (the same
// file again when one step is redone). Leaves a message for the screen.
static void save_report(void) {
    if(!sd_mount()) {
        snprintf(g_save_msg, sizeof(g_save_msg), "Not saved: no SD card");
        return;
    }
    SD.mkdir(REPORT_DIR);
    if(!g_report_name[0]) {
        unsigned highest = 0;
        File dir = SD.open(REPORT_DIR);
        if(dir) {
            for(File e = dir.openNextFile(); e; e = dir.openNextFile()) {
                unsigned n = 0;
                if(sscanf(e.name(), "test_%u.csv", &n) == 1 && n > highest) highest = n;
            }
            dir.close();
        }
        snprintf(g_report_name, sizeof(g_report_name), "test_%04u.csv", highest + 1);
    }
    char path[48];
    snprintf(path, sizeof(path), "%s/%s", REPORT_DIR, g_report_name);
    File f = SD.open(path, FILE_WRITE);
    if(!f) {
        snprintf(g_save_msg, sizeof(g_save_msg), "Not saved: can't write file");
        return;
    }
    print_report(f);
    f.close();
    snprintf(g_save_msg, sizeof(g_save_msg), "Saved as %s", g_report_name);
}

static void show_results(void) {
    save_report();
    print_report(Serial);
    Serial.printf("[Test] %s\n", g_save_msg);
    g_stage = StageResults;
    g_last_draw_ms = 0;
}

void test_start(void) {
    for(int i = 0; i < N_STEPS; i++) {
        g_result[i] = RES_NONE;
        g_details[i][0] = 0;
    }
    g_single = false;
    g_report_name[0] = 0;
    g_sel = g_top = 0;
    Serial.printf("[Test] start | %s | %s\n", dev.name, TEST_FIRMWARE);
    start_step(0);
}

void test_second(void) {
    g_new_second = true;
}

static void draw_shown_result(void) {
    Result r = g_result[g_cur];
    canvas.fillSprite(TFT_BLACK);
    int y = 0;
    ui_line(y, TFT_CYAN);
    canvas.printf("%d/%d  %s", g_cur + 1, N_STEPS, STEPS[g_cur].name);
    y += 4;
    canvas.setTextSize(2);
    canvas.setTextColor(RESULT_COLOUR[r], TFT_BLACK);
    canvas.setCursor(2, y);
    canvas.print(r == RES_PASS ? "PASS" : RESULT_TEXT[r]);
    canvas.setTextSize(1);
    y += 2 * LH + 4;
    ui_wrap(y, g_details[g_cur], TFT_WHITE);
    if(r == RES_FAIL) ui_footer("Enter carry on  R try again");
    ui_push();
}

// True when the board steps were skipped because no board answered.
static bool board_missing(void) {
    for(int i = 0; i < N_STEPS; i++) {
        if(g_result[i] == RES_SKIP && strcmp(g_details[i], NO_BOARD) == 0) return true;
    }
    return false;
}

static void draw_results(void) {
    int pass = 0, fail = 0, skip = 0;
    for(int i = 0; i < N_STEPS; i++) {
        pass += g_result[i] == RES_PASS;
        fail += g_result[i] == RES_FAIL;
        skip += g_result[i] == RES_SKIP;
    }
    const int ROWS = 5;
    if(g_sel < g_top) g_top = g_sel;
    if(g_sel >= g_top + ROWS) g_top = g_sel - ROWS + 1;

    canvas.fillSprite(TFT_BLACK);
    int y = 0;
    // Green only when every step passed: a skipped step wasn't tested.
    ui_line(y, fail ? TFT_RED : skip ? TFT_YELLOW : TFT_GREEN);
    if(board_missing()) canvas.printf("No board  %d pass  %d fail  %d skip", pass, fail, skip);
    else canvas.printf("%d pass  %d fail  %d skipped", pass, fail, skip);
    for(int i = g_top; i < g_top + ROWS && i < N_STEPS; i++) {
        Result r = g_result[i];
        if(i == g_sel) canvas.fillRect(0, y, canvas.width(), LH, TFT_NAVY);
        canvas.setTextColor(RESULT_COLOUR[r], i == g_sel ? TFT_NAVY : TFT_BLACK);
        canvas.setCursor(2, y);
        canvas.print(r == RES_NONE ? "-" : RESULT_TEXT[r]);
        canvas.setTextColor(TFT_WHITE, i == g_sel ? TFT_NAVY : TFT_BLACK);
        canvas.setCursor(62, y);
        canvas.print(STEPS[i].name);
        y += LH;
    }
    // The selected step's details, or the save message until the selection moves.
    ui_line(y, TFT_CYAN);
    canvas.print(g_save_msg[0] ? g_save_msg : g_details[g_sel]);
    ui_footer("; . move  Enter open  Esc menu");
    ui_push();
}

// One step's result in full, from the results screen.
static void draw_details(void) {
    Result r = g_result[g_sel];
    canvas.fillSprite(TFT_BLACK);
    int y = 0;
    ui_line(y, TFT_CYAN);
    canvas.print(STEPS[g_sel].name);
    ui_line(y, RESULT_COLOUR[r]);
    canvas.print(r == RES_NONE ? "not done" : RESULT_TEXT[r]);
    ui_wrap(y, g_details[g_sel], TFT_WHITE);
    ui_footer("R redo this step  Esc back");
    ui_push();
}

bool test_run(int key, bool from_serial) {
    g_from_serial = from_serial;
    uint32_t now = millis();
    bool draw = key != K_NONE || now - g_last_draw_ms >= 100;
    if(draw) g_last_draw_ms = now;

    switch(g_stage) {
    case StageStep: {
        Result r;
        if(key == K_ESC && STEPS[g_cur].esc_skips) {
            r = finish(RES_SKIP, "skipped");
        } else {
            r = STEPS[g_cur].run(key, draw);
        }
        if(r != RES_NONE) end_step(r);
        break;
    }
    case StageShowResult: {
        Result r = g_result[g_cur];
        if(draw) draw_shown_result();
        // A failure waits for a key, so it can be read; the rest move on.
        bool next = r == RES_FAIL ? key == K_OK : (key != K_NONE || now - g_shown_ms > 1500);
        if(r == RES_FAIL && key == 'r') {
            start_step(g_cur);
        } else if(next) {
            if(!g_single && g_cur + 1 < N_STEPS) start_step(g_cur + 1);
            else show_results();
        }
        break;
    }
    case StageResults:
        if(key == ';' && g_sel > 0) {
            g_sel--;
            g_save_msg[0] = 0;
        } else if(key == '.' && g_sel < N_STEPS - 1) {
            g_sel++;
            g_save_msg[0] = 0;
        } else if(key == K_OK) {
            g_stage = StageDetails;
            draw_details();
            break;
        } else if(key == K_ESC) {
            return true;
        }
        if(draw) draw_results();
        break;
    case StageDetails:
        if(key == 'r') {
            g_single = true;
            start_step(g_sel);
        } else if(key == K_ESC || key == K_OK) {
            g_stage = StageResults;
            draw_results();
        } else if(draw) {
            draw_details();
        }
        break;
    }
    g_new_second = false;
    return false;
}
