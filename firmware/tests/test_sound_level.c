// test_sound_level.c — Host-side test for cardputer_sound/src/sound_level.c,
// the sound logger's loudness maths. Feeds it made-up tones of known
// loudness and checks the numbers that come out:
//   - the A-weighting filter follows the standard curve (IEC 61672-1)
//     within 0.5 dB up to 6.3 kHz and 0.6 dB at 8 kHz, and is exactly
//     0 dB at 1 kHz;
//   - a tone's measured level is what it should be, loud or very quiet,
//     low or high (this also checks the filter keeps enough precision);
//   - a steady offset doesn't count as sound, all-zero blocks are marked
//     silent, and peak and clipping are counted.
//
// Build: ./run_tests.sh (or see that script for the raw gcc invocation).

#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "cardputer_sound/src/sound_level.h"

static const float FS = 48000.0f;
static const double PI = 3.14159265358979323846;

static int g_fails = 0;

static void check_near(const char* what, double got, double want, double tol) {
    bool ok = fabs(got - want) <= tol;
    printf("  %-44s got %8.3f  want %8.3f +- %.2f  %s\n", what, got, want, tol, ok ? "ok" : "FAIL");
    if(!ok) g_fails++;
}

// Runs `seconds` of a tone (amplitude in sample counts, plus a steady
// offset) through a fresh meter, throws away the first second so the
// filters settle, and measures the rest as one block.
static SoundLevelBlock tone(double hz, double amplitude, double offset, double seconds) {
    static SoundLevel s;
    sound_level_init(&s, FS);
    int16_t buf[480];
    size_t total = (size_t)(seconds * FS);
    size_t settle = (size_t)FS;
    SoundLevelBlock out;
    for(size_t i = 0; i < total; i += 480) {
        if(i == settle) sound_level_take(&s, &out);  // drop the settling second
        for(size_t k = 0; k < 480; k++) {
            double v = offset + amplitude * sin(2.0 * PI * hz * (double)(i + k) / FS);
            if(v > 32767.0) v = 32767.0;
            if(v < -32768.0) v = -32768.0;
            buf[k] = (int16_t)lrint(v);
        }
        sound_level_add(&s, buf, 480);
    }
    sound_level_take(&s, &out);
    return out;
}

static double db_of_amplitude(double amplitude) {
    return 20.0 * log10(amplitude / 32768.0);
}

int main(void) {
    printf("== A-weighting filter vs the standard curve ==\n");
    static SoundLevel s;
    sound_level_init(&s, FS);
    check_near("1 kHz is exactly 0 dB", sound_level_a_filter_db(&s, FS, 1000.0), 0.0, 0.01);
    const double freqs[] = {10, 20, 31.5, 63, 125, 250, 500, 2000, 4000, 6300, 8000};
    for(size_t i = 0; i < sizeof(freqs) / sizeof(freqs[0]); i++) {
        char what[64];
        snprintf(what, sizeof(what), "filter at %.1f Hz", freqs[i]);
        check_near(what, sound_level_a_filter_db(&s, FS, freqs[i]), sound_level_a_curve_db(freqs[i]),
                   freqs[i] > 7000.0 ? 0.6 : 0.5);
    }
    // Known values of the curve itself (IEC 61672-1 table), so a typo in a
    // corner frequency can't pass by matching itself.
    check_near("curve at 100 Hz (table: -19.1)", sound_level_a_curve_db(100.0), -19.1, 0.05);
    check_near("curve at 4 kHz (table: +1.0)", sound_level_a_curve_db(4000.0), 1.0, 0.05);

    printf("== Tones of known loudness ==\n");
    // Half full scale = -6.02 dB.
    SoundLevelBlock b = tone(1000.0, 16384.0, 0.0, 2.0);
    check_near("1 kHz half scale: A level", b.la_db, -6.02, 0.05);
    check_near("1 kHz half scale: unweighted", b.lz_db, -6.02, 0.05);
    check_near("1 kHz half scale: peak", b.peak_db, db_of_amplitude(16384.0), 0.01);
    assert(!b.silent && b.clipped == 0);

    const double low_high[] = {20.0, 31.5, 100.0, 4000.0, 8000.0, 12500.0};
    for(size_t i = 0; i < sizeof(low_high) / sizeof(low_high[0]); i++) {
        double hz = low_high[i];
        b = tone(hz, 16384.0, 0.0, 3.0);
        char what[64];
        snprintf(what, sizeof(what), "%.1f Hz half scale: A level", hz);
        check_near(what, b.la_db, -6.02 + sound_level_a_filter_db(&s, FS, hz), 0.1);
        snprintf(what, sizeof(what), "%.1f Hz half scale: unweighted", hz);
        // The cut below 10 Hz takes a little off low tones (1 dB at 20 Hz).
        double cut_db = 20.0 * log10(hz / sqrt(hz * hz + 100.0));
        check_near(what, b.lz_db, -6.02 + cut_db, 0.05);
    }

    // Very quiet: 10 counts, about -70 dB. Checks the filters don't lose it.
    b = tone(1000.0, 10.0, 0.0, 2.0);
    check_near("1 kHz at 10 counts: A level", b.la_db, db_of_amplitude(10.0), 0.3);
    // Quiet tone on top of a big steady offset.
    b = tone(1000.0, 10.0, 3000.0, 2.0);
    check_near("same tone on a 3000-count offset: A level", b.la_db, db_of_amplitude(10.0), 0.3);
    check_near("same tone on a 3000-count offset: unweighted", b.lz_db, db_of_amplitude(10.0), 0.3);

    printf("== Silence, offset, peak and clipping ==\n");
    b = tone(1000.0, 0.0, 0.0, 2.0);
    assert(b.silent);
    printf("  all zeros: marked silent  ok\n");
    b = tone(1000.0, 0.0, 500.0, 3.0);
    assert(!b.silent);
    // A steady offset is not sound: it leaves only rounding noise.
    printf("  steady 500-count offset: A %.1f dB, unweighted %.1f dB\n", b.la_db, b.lz_db);
    if(b.la_db > -110.0 || b.lz_db > -110.0) {
        printf("  steady offset counted as sound  FAIL\n");
        g_fails++;
    }
    b = tone(1000.0, 40000.0, 0.0, 2.0);  // past full scale: cut off
    assert(b.clipped > 0);
    check_near("clipped tone: peak", b.peak_db, 0.0, 0.01);
    printf("  clipped tone: %u of %u samples counted as clipped  ok\n", (unsigned)b.clipped, (unsigned)b.samples);

    // Blocks carry on: two 100 ms blocks of a steady tone read the same.
    sound_level_init(&s, FS);
    int16_t buf[4800];
    SoundLevelBlock first, second;
    for(int rep = 0; rep < 12; rep++) {
        for(int k = 0; k < 4800; k++) {
            buf[k] = (int16_t)lrint(8000.0 * sin(2.0 * PI * 1000.0 * (rep * 4800 + k) / FS));
        }
        sound_level_add(&s, buf, 4800);
        sound_level_take(&s, rep == 10 ? &first : &second);
    }
    check_near("100 ms blocks: one after another agree", second.la_db, first.la_db, 0.01);
    assert(second.samples == 4800);

    // The clipped count belongs to its own block: a loud moment must not
    // mark the quiet blocks after it.
    for(int k = 0; k < 4800; k++) buf[k] = (k / 24) % 2 ? 32767 : -32768;
    sound_level_add(&s, buf, 4800);
    sound_level_take(&s, &first);
    for(int k = 0; k < 4800; k++) buf[k] = (int16_t)lrint(1000.0 * sin(2.0 * PI * 1000.0 * k / FS));
    sound_level_add(&s, buf, 4800);
    sound_level_take(&s, &second);
    assert(first.clipped > 0 && second.clipped == 0);
    printf("  clipped count starts again with each block  ok\n");

    if(g_fails) {
        printf("test_sound_level: %d FAILED\n", g_fails);
        return 1;
    }
    printf("test_sound_level: all passed\n");
    return 0;
}
