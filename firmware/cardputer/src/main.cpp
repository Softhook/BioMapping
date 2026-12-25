// BioMapping on the M5Stack Cardputer ADV: start-up and the main loop. It
// reads the keys and the motion sensor (motion_cardputer.cpp), runs the
// menus (menu_cardputer.cpp) or the open session (session_cardputer.cpp),
// checks the battery while the menu shows (battery_cardputer.cpp), redraws
// the screen unless it is off (backlight_cardputer.cpp) and prints one
// status line a second over USB (status_log_cardputer.cpp).
// See docs/cardputer_port.md.
//
// Keys:
//   ; . , /  → Up, Down, Left, Right
//   Enter    → OK (select menu item, toggle option, start/stop recording;
//              before the GPS is ready, arm a recording: armed_start.h)
//   G0       → OK too, everywhere and under the same rules: the button on
//              the top edge, easier to find by feel
//   Esc/Del  → Back (leave submenu or end recording session)
//
// While a recording runs, Enter and Esc/Del only stop it when held for
// 2 s, and in Live Stream so does Esc/Del (hold_to_stop.h). While face
// down, the keyboard does nothing at all. When the menu has been left alone
// and its screen has gone off, the first key only turns it back on (so does
// turning it face down and back up).
//
// The same keys also work when typed into a serial monitor over USB
// (`pio device monitor`), with Enter as OK and Esc or ` as Back. Those
// act at once, recording or not, face down or not.

#include <M5Cardputer.h>
#include <driver/gpio.h>
#include <atomic>

#include "backlight_cardputer.h"
#include "battery_cardputer.h"
#include "bt_cardputer.h"
#include "clock_cardputer.h"
#include "cpu_cardputer.h"
#include "cues_cardputer.h"
#include "gps_cardputer.h"
#include "hold_to_stop.h"
#include "key_map.h"
#include "keys.h"
#include "large_ui_cardputer.h"
#include "menu_cardputer.h"
#include "motion_cardputer.h"
#include "screen_cardputer.h"
#include "session_cardputer.h"
#include "settings_cardputer.h"
#include "sleep_cardputer.h"
#include "speaker_cardputer.h"
#include "splash_cardputer.h"
#include "status_log_cardputer.h"
#include "ui_theme.h"

static M5Canvas canvas(&M5Cardputer.Display);

static uint32_t key_count = 0;     // every key press, for the typing test
static uint32_t last_log_ms = 0;
static uint32_t last_anim_ms = 0;
static HoldToStop g_hold = {};

static void draw_screen(void) {
    if(session_cardputer_running()) {
        screen_cardputer_draw_session(canvas);
        uint32_t now = millis();
        screen_cardputer_draw_hold(canvas, g_hold.holding, hold_to_stop_progress(&g_hold, now),
                                   hold_to_stop_hint_shown(&g_hold, now),
                                   g_session.core.mode == BioMapModeLiveStream);
    } else {
        menu_cardputer_draw(canvas);
    }
    canvas.pushSprite(0, 0);
}

// ── Where keys go ───────────────────────────────────────────────────────
// Keys from the keyboard and from USB serial both come through these two.
// Each returns true when the screen should be redrawn.

// One of the six buttons: to the open session, or else the menus.
static bool on_key(SessionKey key) {
    return g_session.open ? session_cardputer_key(key) : menu_cardputer_key(key, canvas);
}

// Any other typed character. A session takes none; the menus pass it to
// the screen showing (menu_cardputer_char()).
static bool on_char(int ch) {
    return !g_session.open && menu_cardputer_char(ch);
}

// ── The keyboard and USB serial ─────────────────────────────────────────

// Whether a stop key from the keyboard has to be held (hold_to_stop.h).
// The session reads `recording` only on this thread, so no lock is needed.
static bool stop_needs_hold(SessionKey key) {
    if(!session_cardputer_running()) return false;
    return hold_to_stop_needed(key, g_session.core.mode == BioMapModeLiveStream,
                               g_session.core.recording.active);
}

// Times a held stop key each loop pass, and stops the recording once it
// has been held long enough. Returns true when the screen should be redrawn
// (the bar itself is redrawn at the animation rate in loop()).
static bool hold_poll(void) {
    bool down = false;
    if((g_hold.holding || g_hold.hint) && !stop_needs_hold(g_hold.key)) {
        // Stopped some other way (the card failed, say): nothing to stop.
        hold_to_stop_cancel(&g_hold);
        return true;
    }
    if(g_hold.holding) {
        down = keys_session_key_down(g_hold.key);
    }
    switch(hold_to_stop_poll(&g_hold, down, millis())) {
    case HoldDone:
        on_key(g_hold.key);
        return true;
    case HoldLetGo:
    case HoldHintEnded:
        return true;
    case HoldIdle:
    case HoldWaiting:
        break;
    }
    return false;
}

static bool keys_poll(void) {
    bool just_pressed = keys_just_pressed();
    bool pressed = keys_is_pressed();
    // G0 is a second Enter: from here on it is just another key.
    bool g0_pressed = keys_g0_just_pressed();
    hold_to_stop_keys(&g_hold, pressed || keys_g0_pressed(),
                      motion_cardputer_side() == OrientationFaceDown);
    if(!g0_pressed && !just_pressed) return false;
    // Ignored face down, while a stop key is held, and after either until
    // every key is up (hold_to_stop.h).
    if(hold_to_stop_blocks_keys(&g_hold)) return false;
    key_count++;
    // The menu's screen had gone off: this key only turns it back on.
    if(battery_cardputer_key()) return true;
    SessionKey key = SessionKeyOk;
    if(!g0_pressed) {
        const Tca8418Keys* st = keys_state();
        if(st->pressed_tab && on_char('\t')) return true;
        if(st->pressed_char != '\0' && on_char((unsigned char)st->pressed_char)) return true;
        if(!keys_to_session(st, &key)) return false;  // count only
    }
    if(stop_needs_hold(key)) {
        hold_to_stop_press(&g_hold, key, millis());
        session_core_cue(&g_session.core, BioMapCueClick);
        return true;
    }
    return on_key(key);
}

// ── Sleep when forgotten ────────────────────────────────────────────────

// On one of the menu's quiet screens (menu_cardputer_quiet()), with no
// session open.
static bool on_quiet_menu(void) {
    return !g_session.open && menu_cardputer_quiet();
}

// Screens it may go to sleep from when left alone (sleep_cardputer.h): the
// quiet menu screens, and a session that isn't recording or sending to a
// phone. Not GSR Audio (someone may be listening), the calibration wizard
// or Resistor Test, or Wi-Fi Files (it turns itself off after 10 minutes
// with no device, back to the menu).
static bool sleep_allowed(void) {
    if(on_quiet_menu()) return true;
    if(!session_cardputer_running() || g_session.core.recording.active) return false;
    return g_session.core.mode != BioMapModeLiveStream || !bt_cardputer_is_connected();
}

// When the screen showing last became one that may sleep: the hour starts
// from then or the last key, whichever is later (battery_cardputer.h).
static uint32_t g_may_sleep_since = 0;

// Closes a session the normal way first (the GSR sensor and GPS switched
// off, Bluetooth stopped), with no sound, then sleeps.
static void go_to_sleep(uint32_t wake_after_ms) {
    if(session_cardputer_running()) {
        Serial.println("[Sleep] Closing the session first");
        session_cardputer_close_quietly();
    }
    sleep_cardputer_now(wake_after_ms);
}

// ── Keys over USB ───────────────────────────────────────────────────────

// Keys typed into a serial monitor (key_map.h). A terminal's Enter can send
// "\r\n" (pio device monitor does by default), "\r" or "\n": keys_serial_read_char()
// folds "\r\n" into one Enter across both the main loop and Wi-Fi transfers.
// Ctrl-Z (for tools/hw_test.py) sends it to sleep for 5 s where it may
// sleep, to test the sleep without an hour's wait or unplugging the USB.
static const int SLEEP_TEST_CHAR = 0x1A;

static bool serial_keys_poll(void) {
    bool redraw = false;
    int ch = 0;
    while(keys_serial_read_char(&ch)) {
        if(ch == SLEEP_TEST_CHAR) {
            if(sleep_allowed()) go_to_sleep(5000);
            else Serial.println("[Sleep] Not on this screen");
            continue;
        }
        battery_cardputer_key();  // wakes the screen; the key still acts
        if(on_char(ch)) {
            redraw = true;
            continue;
        }
        SessionKey key;
        if(key_map_char(ch, &key) && on_key(key)) redraw = true;
    }
    return redraw;
}

// ── The status line ─────────────────────────────────────────────────────

// Once a second, on the second, from the main loop and from inside a
// battery test.
static void status_tick(void) {
    if(millis() - last_log_ms < 1000) return;
    last_log_ms += 1000;
    if(millis() - last_log_ms >= 1000) last_log_ms = millis();
    status_log_cardputer_print(key_count);
}

// While a battery test holds up the main loop (1.2 s): the motion sensor
// keeps only about 0.85 s of readings, and the status line is due every
// second.
static void battery_test_idle(void) {
    motion_cardputer_poll();
    status_tick();
}

// ── Start-up ────────────────────────────────────────────────────────────

// Bringing up the GPS at power-up (and polling its backup RTC) runs on its
// own task while the start-up animation plays; the animation doesn't end
// until it is done. The task runs on this core, as the code did before,
// because the serial driver sets up its interrupt on the core that opens
// the port, and the other core carries Bluetooth and Wi-Fi. One priority
// above the animation, so its short waits keep their timing; same stack as
// setup().
static std::atomic<bool> g_gps_boot_done{false};
static bool              g_boot_utc_ok = false;
static GpsUtcTime        g_boot_utc = {};

static void gps_boot_task(void* arg) {
    (void)arg;
    g_boot_utc_ok = gps_cardputer_port_open(&g_boot_utc);
    g_gps_boot_done.store(true, std::memory_order_release);
    vTaskDelete(nullptr);
}

static bool gps_boot_done(void) {
    return g_gps_boot_done.load(std::memory_order_acquire);
}

static void draw_starting_screen(M5Canvas& canvas) {
    ui_reset_canvas(canvas);
    canvas.setTextDatum(textdatum_t::middle_center);
    canvas.setTextColor(TFT_LIGHTGREY);
    canvas.drawString("Starting GPS...", UI_SCREEN_W / 2, UI_SCREEN_H / 2);
    canvas.pushSprite(0, 0);
}

void setup() {
    sleep_cardputer_release_pins();
    auto cfg = M5.config();
    cfg.internal_spk = false;
    cfg.internal_mic = false;
    M5Cardputer.begin(cfg, false);
    // M5Unified drives pin 46 high as an output at start-up (it keeps the
    // power on for some other M5 boards) and doesn't give it back on the
    // Cardputer. On the ADV, pin 46 is the sound chip's microphone output,
    // so the two would push against each other whenever the chip drives it
    // low. Back to a plain input, with the pull-down it starts up with.
    gpio_set_direction(GPIO_NUM_46, GPIO_MODE_INPUT);
    gpio_pulldown_en(GPIO_NUM_46);
    // M5GFX already turns the ADV's panel to landscape; rotation 0 keeps it there.
    M5Cardputer.Display.setRotation(0);
    // 8-bit color (RGB332) halves the off-screen buffer from 64.8 KB to 32.4 KB,
    // freeing ~32 KB of RAM for recording buffers and future audio features.
    canvas.setColorDepth(8);
    canvas.createSprite(M5Cardputer.Display.width(), M5Cardputer.Display.height());
    cues_cardputer_begin();

    Serial.begin(115200);
    Serial.setTxTimeoutMs(0);  // don't stall when no computer is listening
    Serial.println("BioMapping Cardputer start");
    keys_begin();

    clock_cardputer_begin();
    settings_cardputer_load();
    // A restart without a power-off can leave the sound chip on.
    if(!g_settings.sound_enabled) speaker_cardputer_power_down();
    backlight_cardputer_apply();
    menu_cardputer_begin();
    large_ui_begin();
    splash_cardputer_begin();
    battery_cardputer_begin();

    // The GPS port is opened once and held until power-off; opening it brings
    // the module up at 115200, polls its battery-backed RTC, and puts it back
    // to sleep so it draws no power on the menu or while charging. Once the
    // animation finishes, the big battery view runs its clean start-up checks.
    if(xTaskCreatePinnedToCore(gps_boot_task, "gps_boot", 8192, nullptr,
                               uxTaskPriorityGet(nullptr) + 1, nullptr, xPortGetCoreID()) == pdPASS) {
        if(splash_cardputer_enabled()) {
            splash_cardputer_play(canvas, gps_boot_done, g_settings.sound_enabled);
        } else {
            draw_starting_screen(canvas);
            while(!gps_boot_done()) delay(10);
        }
    } else {
        if(!splash_cardputer_enabled()) draw_starting_screen(canvas);
        g_boot_utc_ok = gps_cardputer_port_open(&g_boot_utc);
        if(splash_cardputer_enabled()) {
            splash_cardputer_play(canvas, nullptr, g_settings.sound_enabled);
        }
    }
    if(g_boot_utc_ok) {
        clock_cardputer_set_from_gps_rtc(&g_boot_utc);
    }
    battery_cardputer_start_view(canvas);
    cpu_cardputer_apply();
    motion_cardputer_begin();

    settings_cardputer_load_missing();  // the card has had a few more seconds
    settings_cardputer_log_in_use();
    draw_screen();
    // Stray bytes sent in the first second after boot standby sat unpolled
    // during the splash and start-up battery view; restart the silent-sleep
    // watch now that loop() is about to poll it.
    gps_cardputer_idle_watch_reset();
    sleep_cardputer_log_wake();
    last_log_ms = millis();
}

// ── The main loop ───────────────────────────────────────────────────────

void loop() {
    keys_update();
    bool redraw = false;
    if(keys_poll() || serial_keys_poll()) redraw = true;
    if(hold_poll()) redraw = true;
    if(menu_cardputer_poll(canvas)) redraw = true;
    // Session catch-up slices the BMI270 FIFO across missed ticks, so it
    // must run before motion_cardputer_poll() drains the FIFO whole.
    if(session_cardputer_poll()) redraw = true;
    motion_cardputer_poll();
    if(backlight_cardputer_poll()) redraw = true;  // face up again, or woken
    // Battery tests only on the quiet menu screens, and never ahead of a
    // pending redraw or panel sleep/wake transition (battery_cardputer.h).
    bool can_test = !redraw && !backlight_cardputer_transitioning();
    if(battery_cardputer_poll(on_quiet_menu(), can_test, battery_test_idle)) redraw = true;
    // Left switched on and forgotten: sleep rather than run the battery
    // flat.
    if(!sleep_allowed()) {
        g_may_sleep_since = millis();
    } else if(battery_cardputer_sleep_due(g_may_sleep_since)) {
        go_to_sleep(0);
    }
    // The hold-to-stop bar fills at 30 FPS; the graph redraws once per 10 Hz
    // session tick (session_cardputer_poll()) so display SPI bursts stay
    // phase-locked to the 10 Hz GSR window at 80 MHz.
    if(session_cardputer_running() && g_hold.holding && millis() - last_anim_ms >= UI_ANIM_MS) {
        redraw = true;
    }
    if(redraw && !backlight_cardputer_dark()) {
        last_anim_ms = millis();
        draw_screen();
    }
    status_tick();
    delay(1);
}
