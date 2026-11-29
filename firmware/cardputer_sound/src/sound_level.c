// Sound level maths. See sound_level.h.
//
// The A-weighting filter is the standard one from IEC 61672-1: four
// corner frequencies (20.6, 107.7, 737.9 and 12194 Hz), turned into a
// digital filter by the bilinear transform. That transform squeezes the
// whole frequency range into half the sample rate, so it is only close to
// the real curve well below that: at 48000 Hz it is within 0.5 dB up to
// 6.3 kHz, 0.6 dB low at 8 kHz, 1.2 dB low at 10 kHz and 2.7 dB low at
// 12.5 kHz. The A curve is already turning down by then, so this hardly
// changes everyday sounds.

#include "sound_level.h"

#include <math.h>

static const double PI = 3.14159265358979323846;

// IEC 61672-1 corner frequencies (Hz).
static const double F1 = 20.598997;
static const double F2 = 107.65265;
static const double F3 = 737.86223;
static const double F4 = 12194.217;

// 0 dB = a full-scale pure tone, whose mean square is 1/2 of the peak
// squared: 10 * log10(2).
static const double SINE_REF_DB = 3.0102999566;

// The bilinear transform of a pole at -2*pi*f.
static double digital_pole(double f, double fs) {
    double w = 2.0 * PI * f;
    double k = 2.0 * fs;
    return (k - w) / (k + w);
}

// A stage with a double zero at z (1: at 0 Hz, -1: at half the sample
// rate) and poles p1, p2.
static SoundBiquad stage(double zero, double p1, double p2) {
    SoundBiquad b;
    b.b0 = 1.0f;
    b.b1 = (float)(-2.0 * zero);
    b.b2 = 1.0f;
    b.a1 = (float)(-(p1 + p2));
    b.a2 = (float)(p1 * p2);
    b.s1 = 0.0f;
    b.s2 = 0.0f;
    return b;
}

// Size of the stages' combined response at f Hz (gain not included).
static double stages_gain(const SoundLevel* s, double fs, double f) {
    double w = 2.0 * PI * f / fs;
    // z^-1 and z^-2 as (re, im).
    double c1 = cos(w), s1 = -sin(w);
    double c2 = cos(2 * w), s2 = -sin(2 * w);
    double g = 1.0;
    for(int i = 0; i < 3; i++) {
        const SoundBiquad* b = &s->a_stage[i];
        double nr = b->b0 + b->b1 * c1 + b->b2 * c2;
        double ni = b->b1 * s1 + b->b2 * s2;
        double dr = 1.0 + b->a1 * c1 + b->a2 * c2;
        double di = b->a1 * s1 + b->a2 * s2;
        g *= sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
    }
    return g;
}

static void reset_block(SoundLevel* s) {
    s->sum_a = 0.0;
    s->sum_z = 0.0;
    s->peak = 0;
    s->clipped = 0;
    s->count = 0;
    s->any_nonzero = false;
}

void sound_level_init(SoundLevel* s, float sample_rate) {
    double fs = sample_rate;
    s->a_stage[0] = stage(1.0, digital_pole(F1, fs), digital_pole(F1, fs));
    s->a_stage[1] = stage(1.0, digital_pole(F2, fs), digital_pole(F3, fs));
    s->a_stage[2] = stage(-1.0, digital_pole(F4, fs), digital_pole(F4, fs));
    s->a_gain = (float)(1.0 / stages_gain(s, fs, 1000.0));
    s->hp_r = (float)exp(-2.0 * PI * 10.0 / fs);
    s->hp_x1 = 0.0f;
    s->hp_y1 = 0.0f;
    reset_block(s);
}

static inline float run_stage(SoundBiquad* b, float x) {
    float y = b->b0 * x + b->s1;
    b->s1 = b->b1 * x - b->a1 * y + b->s2;
    b->s2 = b->b2 * x - b->a2 * y;
    return y;
}

void sound_level_add(SoundLevel* s, const int16_t* x, size_t n) {
    const float scale = 1.0f / 32768.0f;
    float sum_a = 0.0f, sum_z = 0.0f;
    for(size_t i = 0; i < n; i++) {
        int32_t v = x[i];
        int32_t mag = v < 0 ? -v : v;
        if(mag > s->peak) s->peak = mag;
        if(mag >= SOUND_CLIP_LEVEL) s->clipped++;
        if(v != 0) s->any_nonzero = true;

        float xf = (float)v * scale;
        float a = run_stage(&s->a_stage[0], xf);
        a = run_stage(&s->a_stage[1], a);
        a = run_stage(&s->a_stage[2], a);
        a *= s->a_gain;
        sum_a += a * a;

        float z = xf - s->hp_x1 + s->hp_r * s->hp_y1;
        s->hp_x1 = xf;
        s->hp_y1 = z;
        sum_z += z * z;

        // Hand the running sums over to the double ones now and then, so
        // a loud block doesn't swamp the quiet samples' share.
        if((i & 255) == 255) {
            s->sum_a += sum_a;
            s->sum_z += sum_z;
            sum_a = 0.0f;
            sum_z = 0.0f;
        }
    }
    s->sum_a += sum_a;
    s->sum_z += sum_z;
    s->count += (uint32_t)n;
}

static float level_db(double sum_sq, uint32_t count) {
    double ms = count ? sum_sq / count : 0.0;
    if(ms < 1e-20) ms = 1e-20;  // -200 dB: a floor for log(0)
    return (float)(10.0 * log10(ms) + SINE_REF_DB);
}

void sound_level_take(SoundLevel* s, SoundLevelBlock* out) {
    out->silent = !s->any_nonzero;
    out->la_db = level_db(s->sum_a, s->count);
    out->lz_db = level_db(s->sum_z, s->count);
    out->peak_db = s->peak > 0 ? (float)(20.0 * log10(s->peak / 32768.0)) : -200.0f;
    out->clipped = s->clipped;
    out->samples = s->count;
    reset_block(s);
}

double sound_level_a_curve_db(double f) {
    double f2 = f * f;
    double num = F4 * F4 * f2 * f2;
    double den = (f2 + F1 * F1) * sqrt((f2 + F2 * F2) * (f2 + F3 * F3)) * (f2 + F4 * F4);
    return 20.0 * log10(num / den) + 2.0;
}

double sound_level_a_filter_db(const SoundLevel* s, float sample_rate, double f) {
    return 20.0 * log10(stages_gain(s, sample_rate, f) * s->a_gain);
}
