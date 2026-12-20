#include "menu_cardputer.h"

#include <stdio.h>

#include "biomap_config.h"
#include "backlight_cardputer.h"
#include "battery_cardputer.h"
#include "biomap_format.h"
#include "cal_wizard_cardputer.h"
#include "clock_cardputer.h"
#include "cpu_cardputer.h"
#include "cues_cardputer.h"
#include "device_cardputer.h"
#include "gps_cardputer.h"
#include "gsr_audio_cardputer.h"
#include "large_ui_cardputer.h"
#include "recording_number.h"
#include "resistor_test_cardputer.h"
#include "screen_layout.h"
#include "sd_cardputer.h"
#include "session_cardputer.h"
#include "settings_cardputer.h"
#include "speaker_cardputer.h"
#include "splash_cardputer.h"
#include "ui_theme.h"
#include "wifi_files_cardputer.h"

enum class ScreenId {
    MainMenu,
    Options,
    CalSubmenu,
    CalShowCurrent,
    CalWizard,
    ResistorTest,
    WifiFiles,
    GsrAudio,
    BatteryLow,  // asks before a recording on a low battery
};

// Main menu items (Cardputer has no CC1101 radio).
enum {
    MainGpsGsr = 0,
    MainGsrOnly,
    MainLiveStream,
    MainWifiFiles,
    MainGsrAudio,
    MainOptions,
    MAIN_MENU_COUNT,
};

static const char* const MAIN_LABELS[MAIN_MENU_COUNT] = {
    "GPS + GSR",
    "GSR Only",
    "Live Stream",
    "Wi-Fi Files",
    "GSR Audio",
    "Options",
};

// Options items (all Flipper options except RF Calibration, and Large
// Interface first, where it is easy to find).
enum {
    OptLargeUi = 0,
    OptGpsProfile,
    OptSuperS,
    OptColdResetGps,
    OptAutoZoom,
    OptGsrCalibration,
    OptBacklight,
    OptScreenTimeout,
    OptSound,
    OptDiagnostics,
    OptDebugFields,
    OptBatteryLog,
    OptIntro,
    OPTIONS_COUNT,
};

static const char* const OPTIONS_LABELS[OPTIONS_COUNT] = {
    "Large Interface",
    "GPS Profile",
    "Super-S",
    "Cold Reset GPS",
    "Auto-zoom GSR",
    "GSR Calibration",
    "Backlight",
    "Screen Timeout",
    "Sound",
    "Diagnostics",
    "Debug Fields",
    "Battery Log",
    "Start-up Intro",
};

// Calibration submenu items.
enum {
    CalSubStartWizard = 0,
    CalSubReset,
    CalSubShowCurrent,
    CalSubResistorTest,
    CAL_SUB_COUNT,
};

static const char* const CAL_SUB_LABELS[CAL_SUB_COUNT] = {
    "Start Wizard",
    "Reset to Default",
    "Show Current",
    "Resistor Test",
};

static ScreenId g_screen = ScreenId::MainMenu;
static int32_t  g_main_sel = 0;
static int32_t  g_opt_sel = 0;
static int32_t  g_cal_sel = 0;
static BioMapMode g_low_mode = BioMapModeGpsGsr;  // the recording BatteryLow asks about

static void play_cue(BioMapCue cue, bool force = false) {
    cues_cardputer_play(force ? true : g_settings.sound_enabled, cue);
}

// Up or Down in a list: move the selection, wrapping round, with a click.
static void move_selection(int32_t* sel, int32_t count, bool down) {
    *sel = cycle_selection(*sel, count, down);
    play_cue(BioMapCueClick);
}

// ── Screen transitions & actions ─────────────────────────────────────────

// Shown straight away while something slow starts (the GPS, the hotspot).
// Big, like the screens either side of it, in Large Interface.
static void show_busy_banner(M5Canvas& canvas, const char* title, const char* subtitle,
                             uint16_t subtitle_col) {
    if(backlight_cardputer_dark()) return;
    ui_reset_canvas(canvas);
    if(large_ui_on()) {
        large_ui_draw_header(canvas, title);
        large_ui_centred(canvas, subtitle, subtitle_col, 80, 18);
    } else {
        ui_draw_header(canvas, title);
        canvas.setTextColor(subtitle_col);
        canvas.drawString(subtitle, 6, 60);
    }
    canvas.pushSprite(0, 0);
}

static void launch_session(BioMapMode mode, M5Canvas& canvas) {
    play_cue(BioMapCueConfirm);
    if(session_mode_needs_gps(mode)) {
        show_busy_banner(canvas, biomap_mode_name(mode), "Starting GPS...", TFT_YELLOW);
    }
    session_cardputer_begin(mode);
}

// GPS + GSR or GSR Only: on a low battery, asks first (BatteryLow), so a
// recording isn't started that the battery may not last through.
static void start_recording(BioMapMode mode, M5Canvas& canvas) {
    if(!battery_cardputer_low_for_recording()) {
        launch_session(mode, canvas);
        return;
    }
    g_low_mode = mode;
    g_screen = ScreenId::BatteryLow;
    play_cue(BioMapCueBatteryLow);
}

static void run_cold_reset_gps(M5Canvas& canvas) {
    show_busy_banner(canvas, "Cold Reset GPS", "Resetting GPS module...", TFT_YELLOW);
    bool ok = gps_cardputer_cold_reset(g_settings.nav_model, g_settings.super_s);
    play_cue(ok ? BioMapCueGpsColdStartDone : BioMapCueGpsColdStartFailed);
}

static void toggle_option_bool(bool* field, bool force_tone = false) {
    *field = !*field;
    settings_cardputer_save();
    play_cue(*field ? BioMapCueToggleOn : BioMapCueToggleOff, force_tone);
}

static void open_wifi_files(M5Canvas& canvas) {
    if(!sd_card_mount()) {
        play_cue(BioMapCueError);
        return;
    }
    show_busy_banner(canvas, "Wi-Fi Files", "Starting hotspot...", TFT_YELLOW);
    gps_cardputer_sleep();
    cpu_cardputer_set_fast();
    if(wifi_files_start(canvas)) {
        play_cue(BioMapCueConfirm);
        g_screen = ScreenId::WifiFiles;
    } else {
        cpu_cardputer_apply();
        play_cue(BioMapCueError);
    }
}

// Esc, or no device for 10 minutes.
static void close_wifi_files(void) {
    wifi_files_stop();
    cpu_cardputer_apply();
    play_cue(BioMapCueBack);
    g_screen = ScreenId::MainMenu;
}

static void open_gsr_audio(M5Canvas& canvas) {
    show_busy_banner(canvas, "GSR Audio", "Starting sensor...", TFT_CYAN);
    settings_cardputer_load_missing();
    // Before GSR Audio starts, never while it plays: each menu sound ends by
    // muting the speaker, or turning it off when Sound is off.
    play_cue(BioMapCueConfirm);
    gps_cardputer_sleep();
    cpu_cardputer_set_fast();
    if(gsr_audio_cardputer_start()) {
        g_screen = ScreenId::GsrAudio;
    } else {
        cpu_cardputer_apply();
        play_cue(BioMapCueError);
    }
}

static void close_gsr_audio(void) {
    gsr_audio_cardputer_stop();
    cpu_cardputer_apply();
    play_cue(BioMapCueBack);
    g_screen = ScreenId::MainMenu;
}

static void open_resistor_test(M5Canvas& canvas) {
    play_cue(BioMapCueConfirm);
    show_busy_banner(canvas, "Resistor Test", "Reading board details...", TFT_YELLOW);
    resistor_test_cardputer_open();
    g_screen = ScreenId::ResistorTest;
}

// ── Keys, one screen at a time ───────────────────────────────────────────

static bool main_menu_key(SessionKey key, M5Canvas& canvas) {
    switch(key) {
    case SessionKeyUp:
    case SessionKeyDown:
        move_selection(&g_main_sel, MAIN_MENU_COUNT, key == SessionKeyDown);
        return true;
    case SessionKeyOk:
        break;
    default:
        return false;
    }
    switch(g_main_sel) {
    case MainGpsGsr:
        start_recording(BioMapModeGpsGsr, canvas);
        break;
    case MainGsrOnly:
        start_recording(BioMapModeGsrOnly, canvas);
        break;
    case MainLiveStream:
        launch_session(BioMapModeLiveStream, canvas);
        break;
    case MainWifiFiles:
        open_wifi_files(canvas);
        break;
    case MainGsrAudio:
        open_gsr_audio(canvas);
        break;
    case MainOptions:
        settings_cardputer_load_missing();
        play_cue(BioMapCueConfirm);
        g_screen = ScreenId::Options;
        break;
    }
    return true;
}

static bool options_key(SessionKey key, M5Canvas& canvas) {
    switch(key) {
    case SessionKeyBack:
        play_cue(BioMapCueBack);
        g_screen = ScreenId::MainMenu;
        return true;
    case SessionKeyUp:
    case SessionKeyDown:
        move_selection(&g_opt_sel, OPTIONS_COUNT, key == SessionKeyDown);
        return true;
    default:
        break;  // OK, Left and Right change the selected option
    }
    const bool ok = (key == SessionKeyOk);
    switch(g_opt_sel) {
    case OptLargeUi: {
        bool on = !large_ui_on();
        large_ui_set(on);
        play_cue(on ? BioMapCueToggleOn : BioMapCueToggleOff);
        return true;
    }
    case OptGpsProfile:
        g_settings.nav_model = (GpsNavModel)cycle_selection(
            (int32_t)g_settings.nav_model, GpsNavModelCount, key != SessionKeyLeft);
        settings_cardputer_save();
        play_cue(BioMapCueClick);
        return true;
    case OptSuperS:
        toggle_option_bool(&g_settings.super_s);
        return true;
    case OptColdResetGps:
        if(!ok) return false;
        run_cold_reset_gps(canvas);
        return true;
    case OptAutoZoom:
        toggle_option_bool(&g_settings.zoom_enabled);
        return true;
    case OptGsrCalibration:
        if(!ok) return false;
        play_cue(BioMapCueConfirm);
        g_cal_sel = 0;
        g_screen = ScreenId::CalSubmenu;
        return true;
    case OptBacklight:
        toggle_option_bool(&g_settings.backlight_on);
        backlight_cardputer_apply();
        return true;
    case OptScreenTimeout: {
        ScreenTimeout next = (ScreenTimeout)cycle_selection(
            (int32_t)battery_cardputer_screen_timeout(), ScreenTimeoutCount,
            key != SessionKeyLeft);
        battery_cardputer_set_screen_timeout(next);
        play_cue(BioMapCueClick);
        return true;
    }
    case OptSound:
        toggle_option_bool(&g_settings.sound_enabled, true);
        if(!g_settings.sound_enabled) speaker_cardputer_power_down();
        return true;
    case OptDiagnostics:
        if(!ok) return false;
        launch_session(BioMapModeDiagnostics, canvas);
        return true;
    case OptDebugFields:
        toggle_option_bool(&g_settings.debug_fields_enabled);
        return true;
    case OptBatteryLog: {
        bool on = !battery_cardputer_logging();
        battery_cardputer_set_logging(on);
        play_cue(on ? BioMapCueToggleOn : BioMapCueToggleOff);
        return true;
    }
    case OptIntro: {
        bool on = !splash_cardputer_enabled();
        bool saved = splash_cardputer_set_enabled(on);
        play_cue(saved ? (on ? BioMapCueToggleOn : BioMapCueToggleOff) : BioMapCueError);
        return true;
    }
    }
    return false;
}

// The wizard and Resistor Test don't start on USB power: the menu says so.
static bool cal_item_blocked_by_usb(int32_t sel) {
    return (sel == CalSubStartWizard || sel == CalSubResistorTest) && battery_cardputer_on_usb();
}

static bool cal_menu_key(SessionKey key, M5Canvas& canvas) {
    switch(key) {
    case SessionKeyBack:
        play_cue(BioMapCueBack);
        g_screen = ScreenId::Options;
        return true;
    case SessionKeyUp:
    case SessionKeyDown:
        move_selection(&g_cal_sel, CAL_SUB_COUNT, key == SessionKeyDown);
        return true;
    case SessionKeyOk:
        break;
    default:
        return false;
    }
    if(cal_item_blocked_by_usb(g_cal_sel)) {
        Serial.println("[Cal] On USB power: not started");
        play_cue(BioMapCueError);  // the menu says why
        return true;
    }
    switch(g_cal_sel) {
    case CalSubStartWizard:
        play_cue(BioMapCueConfirm);
        cal_wizard_cardputer_open();
        g_screen = ScreenId::CalWizard;
        break;
    case CalSubReset:
        if(!settings_cardputer_reset_cal()) {
            play_cue(BioMapCueError);  // the header still says "Custom"
            break;
        }
        play_cue(BioMapCueReset);
        g_screen = ScreenId::Options;
        break;
    case CalSubShowCurrent:
        play_cue(BioMapCueConfirm);
        g_screen = ScreenId::CalShowCurrent;
        break;
    case CalSubResistorTest:
        open_resistor_test(canvas);
        break;
    }
    return true;
}

// ── Public interface ─────────────────────────────────────────────────────

void menu_cardputer_begin(void) {
    g_screen = ScreenId::MainMenu;
    g_main_sel = 0;
    g_opt_sel = 0;
    g_cal_sel = 0;
}

bool menu_cardputer_poll(M5Canvas& canvas) {
    if(g_session.open) return false;
    switch(g_screen) {
    case ScreenId::CalWizard:
        return cal_wizard_cardputer_poll();
    case ScreenId::ResistorTest:
        return resistor_test_cardputer_poll();
    case ScreenId::WifiFiles: {
        bool redraw = wifi_files_poll(canvas);
        if(wifi_files_wants_exit()) {
            close_wifi_files();
            return true;
        }
        return redraw;
    }
    case ScreenId::GsrAudio:
        return gsr_audio_cardputer_poll();
    default:
        return false;
    }
}

bool menu_cardputer_key(SessionKey key, M5Canvas& canvas) {
    switch(g_screen) {
    case ScreenId::MainMenu:
        return main_menu_key(key, canvas);
    case ScreenId::Options:
        return options_key(key, canvas);
    case ScreenId::CalSubmenu:
        return cal_menu_key(key, canvas);
    case ScreenId::CalShowCurrent:
        if(key != SessionKeyBack && key != SessionKeyOk) return false;
        play_cue(BioMapCueBack);
        g_screen = ScreenId::CalSubmenu;
        return true;
    case ScreenId::CalWizard:
        switch(cal_wizard_cardputer_key(key)) {
        case CalWizardKey::Ignored:
            return false;
        case CalWizardKey::Handled:
            return true;
        case CalWizardKey::Done:
            g_screen = ScreenId::Options;
            return true;
        case CalWizardKey::Cancelled:
            g_screen = ScreenId::CalSubmenu;
            return true;
        }
        return false;
    case ScreenId::ResistorTest:
        switch(resistor_test_cardputer_key(key)) {
        case ResistorTestScreenKey::Ignored:
            return false;
        case ResistorTestScreenKey::Handled:
            return true;
        case ResistorTestScreenKey::Closed:
            g_screen = ScreenId::CalSubmenu;
            return true;
        }
        return false;
    case ScreenId::WifiFiles:
        if(key != SessionKeyBack) return wifi_files_key(key);
        close_wifi_files();
        return true;
    case ScreenId::GsrAudio:
        if(key != SessionKeyBack) return gsr_audio_cardputer_key(key);
        close_gsr_audio();
        return true;
    case ScreenId::BatteryLow:
        if(key == SessionKeyOk) {
            g_screen = ScreenId::MainMenu;
            launch_session(g_low_mode, canvas);
            return true;
        }
        if(key != SessionKeyBack) return false;
        play_cue(BioMapCueBack);
        g_screen = ScreenId::MainMenu;
        return true;
    }
    return false;
}

bool menu_cardputer_quiet(void) {
    switch(g_screen) {
    case ScreenId::MainMenu:
    case ScreenId::Options:
    case ScreenId::CalSubmenu:
    case ScreenId::CalShowCurrent:
    case ScreenId::BatteryLow:
        return true;
    case ScreenId::CalWizard:
    case ScreenId::ResistorTest:
    case ScreenId::WifiFiles:
    case ScreenId::GsrAudio:
        break;
    }
    return false;
}

bool menu_cardputer_char(int ch) {
    // Only GSR Audio has keys of its own; it takes them from the keyboard
    // and from USB serial alike.
    return g_screen == ScreenId::GsrAudio && gsr_audio_cardputer_char(ch);
}

// ── Colour UI drawing ────────────────────────────────────────────────────

static void draw_list_row(M5Canvas& canvas, int row_vis, bool selected,
                          const char* label, const char* value = nullptr,
                          uint16_t value_col = TFT_LIGHTGREY) {
    namespace layout = screen_layout::menu_normal;
    const int offset = row_vis * (layout::row.h + 1);
    const int y = layout::row.y + offset;
    if(selected) {
        canvas.fillRect(layout::row.x, y, layout::row.w, layout::row.h, UI_COL_SEL_BG);
        canvas.fillRect(layout::row.x, y, 3, layout::row.h, UI_COL_SEL_EDGE);
    }
    const LayoutText& label_layout = layout::label;
    large_ui_text(canvas, label, selected ? TFT_WHITE : TFT_LIGHTGREY,
                  label_layout.x, label_layout.y + offset, label_layout.size,
                  label_layout.max_w, label_layout.align);
    if(value && value[0]) {
        const LayoutText& value_layout = layout::value;
        large_ui_text(canvas, value, value_col, value_layout.x, value_layout.y + offset,
                      value_layout.size, value_layout.max_w, value_layout.align);
    }
}

// ── Large Interface: one item at a time, in big text ─────────────────────
// Below the taller header (to y 28), with no footer: the item's name as
// big as it fits, and its value under it when it has one.

static void draw_large_item(M5Canvas& canvas, const char* label,
                            const char* value = nullptr, uint16_t value_col = TFT_LIGHTGREY) {
    namespace layout = screen_layout::menu_large;
    const bool has_value = value && value[0];
    const LayoutText& label_layout = has_value ? layout::label_with_value : layout::label;
    large_ui_text(canvas, label, TFT_WHITE, label_layout.x, label_layout.y,
                  label_layout.size, label_layout.max_w, label_layout.align);
    if(has_value) {
        const LayoutText& value_layout = layout::value;
        large_ui_text(canvas, value, value_col, value_layout.x, value_layout.y,
                      value_layout.size, value_layout.max_w, value_layout.align);
    }
}

// The main menu's header: this Cardputer's own name, the battery at the top
// right, and the time to its left once the GPS has given it. In Large
// Interface it is taller, with bigger letters, and has no time: with the
// name and the battery's word ("Charging") at that size there is often no
// room for it.
static void draw_main_header(M5Canvas& canvas) {
    if(large_ui_on()) {
        large_ui_draw_header(canvas, device_cardputer_own_name(), nullptr, TFT_LIGHTGREY, true);
        return;
    }
    ui_draw_header(canvas, device_cardputer_own_name());
    int battery_x = battery_cardputer_draw_header(canvas, 11);
    if(clock_cardputer_is_set()) {
        SessionDateTime now;
        clock_cardputer_now(&now);
        char time[8];
        snprintf(time, sizeof(time), "%02u:%02u", now.hour, now.minute);
        canvas.setTextColor(TFT_CYAN);
        canvas.drawString(time, battery_x - 8 - canvas.textWidth(time), 3);
    }
}

// Large Interface: only the item, and under the ones that need the card,
// "No SD card" when it can't be used.
static void draw_main_menu_large(M5Canvas& canvas) {
    const char* value = nullptr;
    if(!sd_card_ready() &&
       (g_main_sel == MainGpsGsr || g_main_sel == MainGsrOnly || g_main_sel == MainWifiFiles)) {
        value = "No SD card";
    }
    draw_large_item(canvas, MAIN_LABELS[g_main_sel], value, TFT_RED);
}

static void draw_main_menu(M5Canvas& canvas) {
    draw_main_header(canvas);
    if(large_ui_on()) {
        draw_main_menu_large(canvas);
        return;
    }

    const int max_vis = 4;
    int top = scroll_window_top((int)g_main_sel, MAIN_MENU_COUNT, max_vis);
    for(int i = top; i < MAIN_MENU_COUNT && (i - top) < max_vis; i++) {
        const char* badge = nullptr;
        uint16_t badge_col = UI_COL_MUTED;
        if(i == MainGpsGsr || i == MainGsrOnly) {
            badge = g_settings.cal_active ? "CAL" : "";
            badge_col = TFT_GREEN;
        } else if(i == MainLiveStream) {
            badge = "BLE";
            badge_col = TFT_CYAN;
        } else if(i == MainWifiFiles) {
            badge = "WiFi";
            badge_col = TFT_CYAN;
        } else if(i == MainGsrAudio) {
            badge = "Sound";
            badge_col = TFT_CYAN;
        } else if(i == MainOptions) {
            badge = ">";
            badge_col = TFT_CYAN;
        }
        draw_list_row(canvas, i - top, i == g_main_sel, MAIN_LABELS[i], badge, badge_col);
    }

    // Status line above the footer: the last recording's number, as at the
    // front of its file name, and the GPS/clock state. The card is only
    // mentioned when it can't be used.
    int sy = 100;
    canvas.drawFastHLine(6, sy - 2, UI_SCREEN_W - 12, TFT_DARKGREY);
    if(!sd_card_ready()) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("No SD card", 6, sy);
    } else {
        char last[24] = "No recordings yet";
        uint32_t n = recording_number_last();
        if(n > 0) snprintf(last, sizeof(last), "Last file: %04lu", (unsigned long)n);
        canvas.setTextColor(TFT_LIGHTGREY);
        canvas.drawString(last, 6, sy);
    }
    const char* gps_text = gps_cardputer_is_asleep() ? "GPS asleep"
                         : clock_cardputer_is_set()  ? "GPS clock set"
                                                     : "No GPS time";
    canvas.setTextColor(UI_COL_MUTED);
    canvas.drawString(gps_text, 136, sy);
    ui_draw_footer(canvas, "Enter: Select");
}

static void option_value(int idx, const char** out_text, uint16_t* out_col) {
    *out_text = nullptr;
    *out_col = TFT_LIGHTGREY;
    switch(idx) {
    case OptLargeUi:
        *out_text = large_ui_on() ? "ON" : "OFF";
        *out_col = large_ui_on() ? TFT_GREEN : UI_COL_MUTED;
        break;
    case OptGpsProfile:
        *out_text = biomap_nav_model_label(g_settings.nav_model);
        *out_col = TFT_CYAN;
        break;
    case OptSuperS:
        *out_text = g_settings.super_s ? "AUTO" : "OFF";
        *out_col = g_settings.super_s ? TFT_GREEN : UI_COL_MUTED;
        break;
    case OptAutoZoom:
        *out_text = g_settings.zoom_enabled ? "ON" : "OFF";
        *out_col = g_settings.zoom_enabled ? TFT_GREEN : UI_COL_MUTED;
        break;
    case OptGsrCalibration:
        *out_text = g_settings.cal_active ? "YES >" : "NO >";
        *out_col = g_settings.cal_active ? TFT_GREEN : TFT_YELLOW;
        break;
    case OptBacklight:
        *out_text = g_settings.backlight_on ? "ON" : "DIM";
        *out_col = g_settings.backlight_on ? TFT_GREEN : UI_COL_MUTED;
        break;
    case OptScreenTimeout: {
        ScreenTimeout to = battery_cardputer_screen_timeout();
        *out_text = screen_timeout_label(to);
        *out_col = (to == ScreenTimeoutOff) ? UI_COL_MUTED : TFT_GREEN;
        break;
    }
    case OptSound:
        *out_text = g_settings.sound_enabled ? "ON" : "OFF";
        *out_col = g_settings.sound_enabled ? TFT_GREEN : UI_COL_MUTED;
        break;
    case OptDebugFields:
        *out_text = g_settings.debug_fields_enabled ? "ON" : "OFF";
        *out_col = g_settings.debug_fields_enabled ? TFT_YELLOW : UI_COL_MUTED;
        break;
    case OptBatteryLog:
        *out_text = battery_cardputer_logging() ? "ON" : "OFF";
        *out_col = battery_cardputer_logging() ? TFT_YELLOW : UI_COL_MUTED;
        break;
    case OptIntro:
        *out_text = splash_cardputer_enabled() ? "ON" : "OFF";
        *out_col = splash_cardputer_enabled() ? TFT_GREEN : UI_COL_MUTED;
        break;
    case OptDiagnostics:
        *out_text = ">";
        *out_col = TFT_CYAN;
        break;
    default:
        break;
    }
}

static void draw_options(M5Canvas& canvas) {
    if(large_ui_on()) {
        large_ui_draw_header(canvas, "Options");
        const char* val = nullptr;
        uint16_t col = TFT_LIGHTGREY;
        option_value((int)g_opt_sel, &val, &col);
        draw_large_item(canvas, OPTIONS_LABELS[g_opt_sel], val, col);
        return;
    }
    char pos[16];
    snprintf(pos, sizeof(pos), "%d/%d", (int)g_opt_sel + 1, OPTIONS_COUNT);
    ui_draw_header(canvas, "Options", pos, UI_COL_MUTED);

    const int max_vis = 5;
    int top = scroll_window_top((int)g_opt_sel, OPTIONS_COUNT, max_vis);
    for(int i = top; i < OPTIONS_COUNT && (i - top) < max_vis; i++) {
        const char* val = nullptr;
        uint16_t col = TFT_LIGHTGREY;
        option_value(i, &val, &col);
        draw_list_row(canvas, i - top, i == g_opt_sel, OPTIONS_LABELS[i], val, col);
    }

    ui_draw_footer(canvas, "Enter: Toggle/Open   Esc: Back");
}

static void draw_cal_submenu(M5Canvas& canvas) {
    const char* state = g_settings.cal_active ? "Custom" : "Default";
    const uint16_t state_col = g_settings.cal_active ? TFT_GREEN : UI_COL_MUTED;
    if(large_ui_on()) {
        large_ui_draw_header(canvas, "GSR Calibration", state, state_col);
        const char* val = cal_item_blocked_by_usb(g_cal_sel) ? "Unplug USB first" : nullptr;
        draw_large_item(canvas, CAL_SUB_LABELS[g_cal_sel], val, TFT_RED);
        return;
    }
    ui_draw_header(canvas, "GSR Calibration", state, state_col);
    for(int i = 0; i < CAL_SUB_COUNT; i++) {
        draw_list_row(canvas, i, i == g_cal_sel, CAL_SUB_LABELS[i]);
    }
    if(battery_cardputer_on_usb()) {
        canvas.setTextColor(TFT_RED);
        canvas.drawString("Unplug USB to calibrate or test", 10, 99);
    }
    ui_draw_footer(canvas, "Enter: Select   Esc: Back");
}

static void draw_cal_show_current(M5Canvas& canvas) {
    bool active = g_settings.cal_active;
    ui_draw_header(canvas, "GSR Calibration",
                   active ? "Custom" : "Default",
                   active ? TFT_GREEN : TFT_YELLOW);

    char line[64];
    int y = 28;
    canvas.setTextColor(TFT_WHITE);
    if(active) {
        snprintf(line, sizeof(line), "Gain: %.4fx   R2: %.4f",
                 (double)g_settings.cal_gain, (double)g_settings.cal_r_squared);
        canvas.drawString(line, 8, y);
        y += 20;

        float worst = biomap_cal_worst_noise_std_dev(g_settings.cal_noise_std_dev);
        snprintf(line, sizeof(line), "Zero: %.1f cts   Max sigma: %.2f nS",
                 (double)g_settings.cal_zero_counts, (double)worst);
        canvas.drawString(line, 8, y);
        y += 20;

        canvas.setTextColor(TFT_LIGHTGREY);
        snprintf(line, sizeof(line), "470k: %.2f  100k: %.2f  47k: %.2f nS",
                 (double)g_settings.cal_noise_std_dev[0],
                 (double)g_settings.cal_noise_std_dev[1],
                 (double)g_settings.cal_noise_std_dev[2]);
        canvas.drawString(line, 8, y);
        y += 20;

        biomap_format_cal_age(line, sizeof(line), g_settings.cal_timestamp,
                              clock_cardputer_epoch_now());
        canvas.setTextColor(UI_COL_MUTED);
        canvas.drawString(line, 8, y);
    } else {
        canvas.setTextColor(TFT_LIGHTGREY);
        snprintf(line, sizeof(line), "Gain: %.3fx (uncalibrated)", (double)g_settings.cal_gain);
        canvas.drawString(line, 8, y);
        y += 20;
        snprintf(line, sizeof(line), "Zero: %.0f counts", (double)g_settings.cal_zero_counts);
        canvas.drawString(line, 8, y);
    }

    ui_draw_footer(canvas, "Enter / Esc: Back");
}

static void draw_battery_low(M5Canvas& canvas) {
    char line1[40];
    const char* line2 = "";
    if(large_ui_on()) {
        large_ui_draw_header(canvas, biomap_mode_name(g_low_mode), nullptr, TFT_LIGHTGREY, true);
        battery_low_text(battery_cardputer_pct(), true, line1, sizeof(line1), &line2);
        // No footer: what the keys do goes on the last line.
        large_ui_centred(canvas, "Battery low", TFT_RED, 46, 18);
        large_ui_centred(canvas, line1, TFT_WHITE, 76, 12);
        large_ui_centred(canvas, line2, TFT_WHITE, 99, 12);
        large_ui_centred(canvas, "Enter: start  Esc: back", TFT_LIGHTGREY, 124, 9);
        return;
    }
    ui_draw_header(canvas, biomap_mode_name(g_low_mode));
    battery_cardputer_draw_header(canvas, 11);
    canvas.setFont(&fonts::Font4);
    canvas.setTextColor(TFT_RED);
    canvas.drawString("Battery low", 8, 34);
    canvas.setFont(&fonts::Font2);
    canvas.setTextColor(TFT_WHITE);
    battery_low_text(battery_cardputer_pct(), false, line1, sizeof(line1), &line2);
    canvas.drawString(line1, 8, 70);
    canvas.drawString(line2, 8, 88);
    ui_draw_footer(canvas, "Enter: Start anyway  Esc: Back");
}

void menu_cardputer_draw(M5Canvas& canvas) {
    ui_reset_canvas(canvas);

    switch(g_screen) {
    case ScreenId::MainMenu:
        draw_main_menu(canvas);
        break;
    case ScreenId::Options:
        draw_options(canvas);
        break;
    case ScreenId::CalSubmenu:
        draw_cal_submenu(canvas);
        break;
    case ScreenId::CalShowCurrent:
        draw_cal_show_current(canvas);
        break;
    case ScreenId::CalWizard:
        cal_wizard_cardputer_draw(canvas);
        break;
    case ScreenId::ResistorTest:
        resistor_test_cardputer_draw(canvas);
        break;
    case ScreenId::WifiFiles:
        wifi_files_draw(canvas);
        break;
    case ScreenId::GsrAudio:
        gsr_audio_cardputer_draw(canvas);
        break;
    case ScreenId::BatteryLow:
        draw_battery_low(canvas);
        break;
    }
}
