#include "motion_sums.h"

#include <math.h>
#include <stdbool.h>
#include <string.h>

// The marker's first four bytes, as Bosch's BMI270 driver checks them
// (bmi2.c, check_dummy_frame()): 0x01 for the accelerometer or 0x02 for
// the gyroscope, then 0x7F, 0x00, 0x80.
static bool is_marker(const uint8_t* p, uint8_t kind) {
    return p[0] == kind && p[1] == 0x7F && p[2] == 0x00 && p[3] == 0x80;
}

static int16_t le16(const uint8_t* p) {
    return (int16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

void motion_sums_add_frame(MotionSums* s, const uint8_t frame[MOTION_FRAME_BYTES]) {
    const uint8_t* gyr = frame;
    const uint8_t* acc = frame + 6;
    if(!is_marker(gyr, 0x02)) {
        for(int k = 0; k < 3; k++) s->gyr[k] += le16(gyr + 2 * k);
        s->gyr_n++;
    }
    if(!is_marker(acc, 0x01)) {
        for(int k = 0; k < 3; k++) s->acc[k] += le16(acc + 2 * k);
        s->acc_n++;
    }
}

void motion_sums_add(MotionSums* s, const MotionSums* more) {
    for(int k = 0; k < 3; k++) {
        s->acc[k] += more->acc[k];
        s->gyr[k] += more->gyr[k];
    }
    s->acc_n += more->acc_n;
    s->gyr_n += more->gyr_n;
}

static float average(int64_t sum, uint32_t n, float per_count) {
    if(n == 0) return NAN;
    return (float)((double)sum / (double)n) * per_count;
}

int8_t motion_gyr_cas_zx(uint8_t raw) {
    int v = raw & 0x7F;
    return (int8_t)(v >= 0x40 ? v - 0x80 : v);
}

void motion_sums_take(MotionSums* s, int8_t gyr_cas_zx, MotionRow* out) {
    for(int k = 0; k < 3; k++) {
        out->acc_mg[k] = average(s->acc[k], s->acc_n, MOTION_ACC_MG_PER_COUNT);
        out->gyr_dps[k] = average(s->gyr[k], s->gyr_n, MOTION_GYR_DPS_PER_COUNT);
    }
    // Bosch's rule is for each reading: x - factor * z / 512. It is a plain
    // subtraction, so applying it to the averages gives the same result.
    out->gyr_dps[0] -= (float)gyr_cas_zx * out->gyr_dps[2] / 512.0f;
    memset(s, 0, sizeof(*s));
}
