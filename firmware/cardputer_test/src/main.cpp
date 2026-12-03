// Device test for the M5Stack Cardputer ADV with the Bio Mapping board.
//
// A separate firmware, not the real one. At start-up it offers two modes:
//   - the step-by-step test (device_test.cpp): every part of the Cardputer
//     and of the board in turn, each passed, failed or skipped, then a
//     results screen and a report on the SD card;
//   - live readings (live_view.cpp): GSR, bias, GPS signal and battery,
//     logged over USB every second, for long runs and the case's GPS gap test.
//
// The GSR converter is read in its own task (gsr_board.cpp), as in the main
// firmware; everything else runs on the main loop. The converter and the GPS
// are read from start-up in both modes. Keys typed into a serial monitor work
// like the keyboard (Enter, Esc, letters), so the test can also be driven
// from a computer. The G0 button works as Enter too.

#include <M5Cardputer.h>
#include <Preferences.h>
#include <ctype.h>
#include <esp_mac.h>

#include "device_info.h"
#include "device_test.h"
#include "gps_board.h"
#include "gsr_board.h"
#include "live_view.h"
#include "ui.h"

DeviceInfo dev;

static const uint8_t NORMAL_BRIGHTNESS = 128;  // as UI_BRIGHTNESS_ON in the main firmware

const char* reset_text(esp_reset_reason_t r) {
    switch(r) {
    case ESP_RST_POWERON:   return "power on";
    case ESP_RST_SW:        return "software";
    case ESP_RST_PANIC:     return "CRASH";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:       return "WATCHDOG";
    case ESP_RST_BROWNOUT:  return "BROWNOUT";
    case ESP_RST_EXT:       return "reset pin";
    case ESP_RST_DEEPSLEEP: return "sleep";
    case ESP_RST_USB:       return "USB";
    default:                return "other";
    }
}

bool reset_is_bad(esp_reset_reason_t r) {
    return r == ESP_RST_PANIC || r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT ||
           r == ESP_RST_BROWNOUT;
}

// ── Keys ────────────────────────────────────────────────────────────────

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
    Serial.println("[Keys] warning: keyboard had stopped (G11 held low); restarted it");
}

// Shift turns ; and . (the up and down arrows) into : and >.
static int plain_key(int c) {
    if(c == ':') return ';';
    if(c == '>') return '.';
    if(c == '`' || c == '~') return K_ESC;
    return tolower(c);
}

// The key pressed this pass, from the keyboard, the G0 button or the
// serial port.
static int read_key(bool* from_serial) {
    *from_serial = false;
    if(M5Cardputer.Keyboard.isChange() && M5Cardputer.Keyboard.isPressed()) {
        dev.key_presses++;
        const auto& st = M5Cardputer.Keyboard.keysState();
        if(st.enter) return K_OK;
        if(st.del) return K_DEL;
        if(!st.word.empty()) return plain_key(st.word.back());
        return K_NONE;
    }
    // G0 is a second Enter, so the test can still be started and moved on
    // when the Enter key is broken.
    if(M5Cardputer.BtnA.wasPressed()) return K_OK;
    static int prev = -1;
    while(Serial.available() > 0) {
        int ch = Serial.read();
        bool crlf_tail = ch == '\n' && prev == '\r';
        prev = ch;
        if(crlf_tail) continue;
        *from_serial = true;
        if(ch == '\r' || ch == '\n') return K_OK;
        if(ch == 0x1B) return K_ESC;
        if(ch == 0x7F || ch == 0x08) return K_DEL;
        return plain_key(ch);
    }
    return K_NONE;
}

// ── Start menu ──────────────────────────────────────────────────────────

enum Mode { ModeMenu, ModeTest, ModeLive };
static Mode mode = ModeMenu;

static void draw_menu(void) {
    canvas.fillSprite(TFT_BLACK);
    int y = 0;
    ui_line(y, TFT_CYAN);
    canvas.print("Bio Mapping device test");
    ui_line(y, TFT_WHITE);
    canvas.print(dev.name);
    y += LH / 2;
    ui_line(y, TFT_WHITE);
    canvas.print("Enter  step-by-step test");
    ui_line(y, TFT_WHITE);
    canvas.print("L      live readings");
    y += LH / 2;
    if(dev.battery_died) {
        // From the battery step of the last run (device_test.cpp).
        ui_line(y, TFT_RED);
        canvas.print("Last test: off when unplugged!");
        ui_line(y, TFT_RED);
        canvas.print("Battery flat or switched off?");
    } else {
        ui_line(y, TFT_DARKGREY);
        canvas.print("Esc goes back from either");
    }
    ui_footer(TEST_FIRMWARE);
    ui_push();
}

// ── Arduino entry points ────────────────────────────────────────────────

static uint32_t last_100ms = 0, last_second_ms = 0, last_draw_ms = 0;

void setup() {
    dev.reset_reason = esp_reset_reason();

    auto cfg = M5.config();
    M5Cardputer.begin(cfg, true);
    // M5GFX already turns the ADV's panel to landscape; rotation 0 keeps it there.
    M5Cardputer.Display.setRotation(0);
    M5Cardputer.Display.setBrightness(NORMAL_BRIGHTNESS);
    ui_begin();

    Serial.begin(115200);
    Serial.setTxTimeoutMs(0);  // don't stall the loop when no computer is listening

    // The same name the main firmware gives its Wi-Fi Files hotspot.
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    snprintf(dev.name, sizeof(dev.name), "BioMapping-%02X%02X", mac[4], mac[5]);

    Preferences prefs;
    prefs.begin(DEVTEST_NVS, false);
    dev.boot_count = prefs.getUInt("boots", 0) + 1;
    prefs.putUInt("boots", dev.boot_count);
    // Left by the battery step (device_test.cpp). Counts only when the power
    // went, not when it was flashed or reset while waiting.
    if(prefs.getBool(BATTERY_MARK, false)) {
        prefs.remove(BATTERY_MARK);
        dev.battery_died = dev.reset_reason == ESP_RST_POWERON || dev.reset_reason == ESP_RST_BROWNOUT;
    }
    prefs.end();

    gsr_begin();
    gps_begin();
    Serial.printf("[Test] %s  %s  boot %lu (%s)\n", TEST_FIRMWARE, dev.name, (unsigned long)dev.boot_count,
                  reset_text(dev.reset_reason));
    if(dev.battery_died) {
        Serial.println("[Test] last run: it turned off when USB was unplugged in the battery step "
                       "(battery flat, worn or not connected, or the power switch off)");
    }

    last_100ms = last_second_ms = millis();
    draw_menu();
}

void loop() {
    M5Cardputer.update();
    keys_unstick_poll();
    bool from_serial = false;
    int key = read_key(&from_serial);

    gps_poll();

    uint32_t now = millis();
    if(now - last_100ms >= 100) {
        last_100ms += 100;
        live_tick_100ms(gsr_tick_100ms());
    }
    if(now - last_second_ms >= 1000) {
        last_second_ms += 1000;
        gsr_second();
        gps_second();
        dev.batt_mv = M5.Power.getBatteryVoltage();
        if(mode == ModeLive) live_second();
        if(mode == ModeTest) test_second();
    }

    bool redraw = key != K_NONE || now - last_draw_ms >= 250;
    switch(mode) {
    case ModeMenu:
        if(key == K_OK) {
            mode = ModeTest;
            test_start();
        } else if(key == 'l') {
            mode = ModeLive;
            live_enter();
        } else if(redraw) {
            last_draw_ms = now;
            draw_menu();
        }
        break;
    case ModeTest:
        if(test_run(key, from_serial)) {
            mode = ModeMenu;
            draw_menu();
        }
        break;
    case ModeLive:
        if(live_key(key)) {
            mode = ModeMenu;
            draw_menu();
        } else if(redraw) {
            last_draw_ms = now;
            live_draw();
        }
        break;
    }
    delay(1);  // lets lower-priority tasks run
}
