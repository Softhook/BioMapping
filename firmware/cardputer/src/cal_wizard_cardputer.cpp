#include "cal_wizard_cardputer.h"

#include <math.h>
#include <stdio.h>

#include "biomap_config.h"
#include "biomap_format.h"
#include "cal_wizard.h"
#include "cues_cardputer.h"
#include "gps_cardputer.h"
#include "gsr_cardputer.h"
#include "settings_cardputer.h"
#include "ui_theme.h"

static CalWizardCore g_wiz = {};
static uint32_t      g_wiz_last_tick_ms = 0;
static bool          g_wiz_save_failed = false;  // Enter tries again

static void play_cue(BioMapCue cue) {
    cues_cardputer_play(g_settings.sound_enabled, cue);
}

// ── Opening, closing and the 10 Hz tick ────────────────────────────────

void cal_wizard_cardputer_open(void) {
    gps_cardputer_sleep();
    GsrSensor* gsr = gsr_cardputer_start();
    if(gsr && !gsr_sensor_available(gsr)) {
        gsr_cardputer_stop(gsr);
        gsr = nullptr;
    }
    cal_wizard_init(&g_wiz, gsr);
    g_wiz_save_failed = false;
    g_wiz_last_tick_ms = millis();
}

static void wizard_close(void) {
    if(g_wiz.gsr) {
        gsr_cardputer_stop(g_wiz.gsr);
        g_wiz.gsr = nullptr;
    }
    g_wiz.phase = CalDwellPhaseIdle;
}

bool cal_wizard_cardputer_poll(void) {
    if(!cal_wizard_measuring(&g_wiz)) return false;
    uint32_t now = millis();
    if(now - g_wiz_last_tick_ms < (1000 / TICK_HZ)) return false;
    g_wiz_last_tick_ms += (1000 / TICK_HZ);
    if(now - g_wiz_last_tick_ms >= (1000 / TICK_HZ)) g_wiz_last_tick_ms = now;

    BioMapCue done_cue = BioMapCueCount;
    bool was_bias_check = (g_wiz.phase == CalDwellPhaseBiasCheck);
    bool finished = cal_wizard_tick(&g_wiz, &done_cue);
    if(was_bias_check) {
        // The blocking ~50 ms bias check just ran: reset the 100 ms tick
        // anchor so the two post-bias flush ticks are spaced by 100 ms.
        g_wiz_last_tick_ms = millis();
    }
    if(finished) {
        char why[96];
        if(cal_wizard_fail_reason(&g_wiz, why, sizeof(why))) {
            Serial.printf("[Cal] %s\n", why);
        }
        play_cue(done_cue);
        if(g_wiz.fit_cue != BioMapCueCount) {
            play_cue(g_wiz.fit_cue);
        }
    }
    return true;
}

// ── Keys ────────────────────────────────────────────────────────────────

CalWizardKey cal_wizard_cardputer_key(SessionKey key) {
    if(key != SessionKeyOk && key != SessionKeyBack) return CalWizardKey::Ignored;
    BioMapCue cue = BioMapCueCount;
    CalKeyOutcome out = cal_wizard_key(&g_wiz, key == SessionKeyOk, &cue);
    if(out == CalKeyOutcomeNone) return CalWizardKey::Ignored;
    g_wiz_last_tick_ms = millis();
    if(out == CalKeyOutcomeSaveAndExit) {
        g_wiz_save_failed = !settings_cardputer_save_cal(g_wiz.gain, g_wiz.zero_counts,
                                                         g_wiz.r_squared, g_wiz.noise_std_dev);
        if(g_wiz_save_failed) {
            play_cue(BioMapCueError);
            return CalWizardKey::Handled;
        }
        play_cue(cue);
        wizard_close();
        return CalWizardKey::Done;
    }
    if(out == CalKeyOutcomeCancelAndExit) {
        play_cue(cue);
        wizard_close();
        return CalWizardKey::Cancelled;
    }
    play_cue(cue);
    BioMapCue err_cue = BioMapCueCount;
    if(cal_wizard_check_sensor(&g_wiz, &err_cue)) {
        play_cue(err_cue);
    }
    return CalWizardKey::Handled;
}

// ── Drawing ─────────────────────────────────────────────────────────────

static void draw_wizard_progress_bar(M5Canvas& canvas, int y, uint32_t seconds_left) {
    int elapsed = clampi((int)CAL_DWELL_SECONDS - (int)seconds_left, 0, CAL_DWELL_SECONDS);
    int w = (elapsed * 224) / CAL_DWELL_SECONDS;
    canvas.drawRect(8, y, 224, 10, TFT_DARKGREY);
    if(w > 2) canvas.fillRect(9, y + 1, w - 2, 8, TFT_CYAN);
}

static void draw_wizard_measuring(M5Canvas& canvas, const char* step_badge,
                                  const char* heading, const char* hint,
                                  const char* unit) {
    char buf[64];
    ui_draw_header(canvas, "GSR Calibration", step_badge, TFT_CYAN);
    canvas.setTextColor(TFT_CYAN);
    canvas.drawString(heading, 8, 28);
    canvas.setTextColor(TFT_LIGHTGREY);
    canvas.drawString(hint, 8, 48);
    snprintf(buf, sizeof(buf), "%lus remaining   (%.0f %s)",
             (unsigned long)g_wiz.seconds_left, (double)g_wiz.live_reading, unit);
    canvas.setTextColor(TFT_WHITE);
    canvas.drawString(buf, 8, 68);
    draw_wizard_progress_bar(canvas, 92, g_wiz.seconds_left);
    ui_draw_footer(canvas, "Esc: Cancel");
}

static void draw_wizard_fail(M5Canvas& canvas, const char* title,
                             const char* detail, const char* hint) {
    ui_draw_header(canvas, "GSR Calibration", "Failed", TFT_RED);
    canvas.setTextColor(TFT_RED);
    canvas.drawString(title, 8, 28);
    canvas.setTextColor(TFT_WHITE);
    canvas.drawString(detail, 8, 50);
    canvas.setTextColor(TFT_YELLOW);
    canvas.drawString(hint, 8, 72);
    ui_draw_footer(canvas, "Enter: Retry   Esc: Cancel");
}

void cal_wizard_cardputer_draw(M5Canvas& canvas) {
    char buf[64];
    char buf2[64];
    int step = g_wiz.step;

    switch(step) {
    case WizardStepPromptZero:
        ui_draw_header(canvas, "GSR Calibration", "Step 1/4", TFT_CYAN);
        canvas.setTextColor(TFT_WHITE);
        canvas.drawString("Step 1/4: Open-Circuit Zero", 8, 30);
        canvas.setTextColor(TFT_YELLOW);
        canvas.drawString("Disconnect everything from cuffs", 8, 52);
        canvas.setTextColor(UI_COL_MUTED);
        canvas.drawString("Measures board & ADC zero offset", 8, 74);
        ui_draw_footer(canvas, "Enter: Measure   Esc: Cancel");
        break;

    case WizardStepMeasuringZero:
        draw_wizard_measuring(canvas, "Step 1/4", "Measuring zero...",
                              "Keep nothing connected", "cts");
        break;

    case WizardStepPrompt470k:
    case WizardStepPrompt100k:
    case WizardStepPrompt47k: {
        int idx = step / 2;
        snprintf(buf, sizeof(buf), "Step %d/4", idx + 2);
        ui_draw_header(canvas, "GSR Calibration", buf, TFT_CYAN);
        snprintf(buf, sizeof(buf), "Step %d/4: %s (%s)",
                 idx + 2, biomap_cal_steps[idx].level, biomap_cal_steps[idx].resistor);
        canvas.setTextColor(TFT_WHITE);
        canvas.drawString(buf, 8, 30);
        snprintf(buf, sizeof(buf), "Connect %s 0.1%% resistor", biomap_cal_steps[idx].resistor);
        canvas.setTextColor(TFT_YELLOW);
        canvas.drawString(buf, 8, 52);
        ui_draw_footer(canvas, "Enter: Measure   Esc: Cancel");
        break;
    }

    case WizardStepMeasuring470k:
    case WizardStepMeasuring100k:
    case WizardStepMeasuring47k: {
        int idx = step / 2;
        snprintf(buf, sizeof(buf), "Step %d/4", idx + 2);
        snprintf(buf2, sizeof(buf2), "Measuring %s...", biomap_cal_steps[idx].resistor);
        draw_wizard_measuring(canvas, buf, buf2, "Keep resistor connected", "nS");
        break;
    }

    case WizardStepSuccess: {
        bool failed = g_wiz_save_failed;
        ui_draw_header(canvas, "GSR Calibration", failed ? "Not saved" : "Passed",
                       failed ? TFT_RED : TFT_GREEN);
        float worst_std = biomap_cal_worst_noise_std_dev(g_wiz.noise_std_dev);
        canvas.setTextColor(failed ? TFT_RED : TFT_GREEN);
        canvas.drawString(failed ? "Couldn't save to the SD card" : "Calibration Success!", 8, 28);
        canvas.setTextColor(TFT_WHITE);
        snprintf(buf, sizeof(buf), "Gain: %.4fx   R2: %.4f",
                 (double)g_wiz.gain, (double)g_wiz.r_squared);
        canvas.drawString(buf, 8, 50);
        snprintf(buf, sizeof(buf), "Zero: %.1f cts   Noise: %.2f nS",
                 (double)g_wiz.zero_counts, (double)worst_std);
        canvas.drawString(buf, 8, 70);
        ui_draw_footer(canvas, failed ? "Enter: Try again   Esc: Discard"
                                      : "Enter: Save   Esc: Discard",
                       TFT_GREEN);
        break;
    }

    case WizardStepZeroFailed:
        if(g_wiz.zero_noise_ns >= CAL_NOISE_ACCEPTABLE_NS) {
            snprintf(buf, sizeof(buf), "Too noisy: %.1f nS (max %.0f)",
                     (double)g_wiz.zero_noise_ns, (double)CAL_NOISE_ACCEPTABLE_NS);
            draw_wizard_fail(canvas, "Zero Check Failed!", buf, "Keep cables still.");
        } else {
            snprintf(buf, sizeof(buf), "Read %.0f counts (max %.0f)",
                     (double)g_wiz.zero_counts, (double)CAL_ZERO_MAX_COUNTS);
            draw_wizard_fail(canvas, "Zero Check Failed!", buf, "Disconnect everything.");
        }
        break;

    case WizardStepMeasureFailed:
        draw_wizard_fail(canvas, "Calibration Failed!",
                         g_wiz.sensor_ok ? "Reading out of range." : "No GSR sensor found.",
                         "Check resistor & connections.");
        break;

    case WizardStepFitFailed:
        snprintf(buf, sizeof(buf), "Gain: %.3fx   R2: %.4f",
                 (double)g_wiz.gain, (double)g_wiz.r_squared);
        draw_wizard_fail(canvas, "Calibration Fit Failed!", "Device out of range.", buf);
        break;

    case WizardStepNoiseFailed: {
        int fail_idx = cal_wizard_fail_step_index(&g_wiz);
        snprintf(buf, sizeof(buf), "%s resistor too noisy/unstable.",
                 biomap_cal_steps[fail_idx].resistor);
        snprintf(buf2, sizeof(buf2), "Sigma: %.2f nS (max %.0f nS)",
                 (double)g_wiz.noise_std_dev[fail_idx], (double)CAL_NOISE_ACCEPTABLE_NS);
        draw_wizard_fail(canvas, "Pre-flight Check Failed!", buf, buf2);
        break;
    }

    case WizardStepBiasFailed:
        if(isnan(g_wiz.bias_measured_v)) {
            draw_wizard_fail(canvas, "Bias Check Failed!",
                             "No reading. Check wiring.", "Check 3.3 V supply.");
        } else {
            snprintf(buf, sizeof(buf), "Bias %.0f mV (need %.0f-%.0f mV)",
                     (double)(g_wiz.bias_measured_v * 1000.0f),
                     (double)(GSR_BIAS_MIN_V * 1000.0f),
                     (double)(GSR_BIAS_MAX_V * 1000.0f));
            draw_wizard_fail(canvas, "Bias Check Failed!", buf, "Check 3.3 V supply.");
        }
        break;

    default:
        break;
    }
}
