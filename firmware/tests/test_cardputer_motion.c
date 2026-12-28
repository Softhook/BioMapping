// Host tests for the Cardputer's motion sensor:
//   cardputer/src/orientation.c       face up, face down or tilted
//   cardputer/src/motion_sums.c       the motion sensor's bytes into row averages

#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "cardputer/src/orientation.h"
#include "cardputer/src/motion_sums.h"

// ── Orientation ─────────────────────────────────────────────────────────
// Readings come every 20 ms, as motion_cardputer.cpp feeds them, in mg.

#define FEED_MS 20u

// Feeds `n` readings of one pull; returns how many changed the side.
static int feed_steady(Orientation* o, uint32_t* t, int n, float x, float y, float z) {
    int changes = 0;
    for(int i = 0; i < n; i++, *t += FEED_MS) changes += orientation_feed(o, x, y, z, *t);
    return changes;
}

static void test_orientation_hold(void) {
    Orientation o;
    orientation_init(&o);
    assert(o.side == OrientationTilted);
    uint32_t t = 1000;
    // Face down (screen to the ground: the pull along -z) counts only once
    // every reading has agreed for 300 ms.
    int changes = 0;
    uint32_t first = t;
    while(o.side != OrientationFaceDown) {
        changes += orientation_feed(&o, 30.0f, -20.0f, -1000.0f, t);
        t += FEED_MS;
        assert(t - first < 1000);
    }
    assert(changes == 1);
    assert(t - FEED_MS - first == ORIENTATION_HOLD_MS);
    assert(feed_steady(&o, &t, 50, 0.0f, 0.0f, -1000.0f) == 0);
    // Only the direction counts, not the size: a weak pull for a whole
    // second (the bottom of a long bounce) is still face down.
    assert(feed_steady(&o, &t, 50, 100.0f, 0.0f, -400.0f) == 0);

    // Turned over for less than the hold, three times: still face down.
    for(int k = 0; k < 3; k++) {
        assert(feed_steady(&o, &t, 10, 0.0f, 0.0f, 1000.0f) == 0);
        assert(feed_steady(&o, &t, 5, 0.0f, 0.0f, -1000.0f) == 0);
    }
    assert(o.side == OrientationFaceDown);

    // Face up, then held at a slant to read (60° from flat: half the pull
    // along z) is tilted, and 40° from flat is still face up.
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, 1000.0f) == 1);
    assert(o.side == OrientationFaceUp);
    assert(feed_steady(&o, &t, 20, 0.0f, 866.0f, 500.0f) == 1);
    assert(o.side == OrientationTilted);
    assert(feed_steady(&o, &t, 20, 0.0f, 1386.0f, 800.0f) == 0);  // a strong pull, same slant
    assert(feed_steady(&o, &t, 20, 0.0f, 643.0f, 766.0f) == 1);
    assert(o.side == OrientationFaceUp);
    // On its edge, and upside down at a slant: tilted, then face down.
    assert(feed_steady(&o, &t, 20, 1000.0f, 0.0f, 0.0f) == 1);
    assert(o.side == OrientationTilted);
    assert(feed_steady(&o, &t, 20, 0.0f, -643.0f, -766.0f) == 1);
    assert(o.side == OrientationFaceDown);

    // Only the direction counts, in any unit: the same pull in counts.
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, 2048.0f * 4.0f) == 1);
    assert(o.side == OrientationFaceUp);
    // No pull at all (falling) reads as tilted, never as a number error.
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, 0.0f) == 1);
    assert(o.side == OrientationTilted);
    printf("  orientation: 300 ms hold, slants, edge, units, no pull: ok\n");
}

// A made-up walk, carried face down for 60 s: each step pushes the pull
// between 0.4 and 1.6 g, it sways from side to side, and every 5 s a knock
// points one reading sideways. None of it may turn the screen back on.
static void test_orientation_walk_never_flips(void) {
    Orientation o;
    orientation_init(&o);
    uint32_t t = 0;
    feed_steady(&o, &t, 20, 0.0f, 0.0f, -1000.0f);
    assert(o.side == OrientationFaceDown);
    int changes = 0;
    for(int i = 0; i < 3000; i++, t += FEED_MS) {
        double s = (double)t / 1000.0;
        float x = (float)(250.0 * sin(2.0 * 3.14159265 * 0.9 * s));    // sway
        float y = (float)(150.0 * cos(2.0 * 3.14159265 * 1.8 * s));    // forward and back
        float z = (float)(-1000.0 - 600.0 * sin(2.0 * 3.14159265 * 1.8 * s));  // steps
        if(i % 250 == 0) {
            x = 3000.0f;  // a knock
            z = -200.0f;
        }
        changes += orientation_feed(&o, x, y, z, t);
    }
    assert(changes == 0);
    assert(o.side == OrientationFaceDown);
    printf("  orientation: a bumpy face-down walk never changes it: ok\n");
}

static void test_orientation_across_wrap(void) {
    Orientation o;
    orientation_init(&o);
    uint32_t t = UINT32_MAX - 100;
    assert(feed_steady(&o, &t, 20, 0.0f, 0.0f, -1000.0f) == 1);
    assert(o.side == OrientationFaceDown);
    assert(strcmp(orientation_side_name(OrientationFaceDown), "down") == 0);
    assert(strcmp(orientation_side_name(OrientationFaceUp), "up") == 0);
    assert(strcmp(orientation_side_name(OrientationTilted), "tilted") == 0);
    printf("  orientation: across the millisecond wrap, names: ok\n");
}

// ── Motion sums ─────────────────────────────────────────────────────────

static void put16(uint8_t* p, int16_t v) {
    p[0] = (uint8_t)((uint16_t)v & 0xFF);
    p[1] = (uint8_t)((uint16_t)v >> 8);
}

// One FIFO frame: the gyroscope's x, y, z, then the accelerometer's. NULL
// for "no new reading": the sensor's marker (0x02 or 0x01, 0x7F, 0x00, 0x80).
static void make_frame(uint8_t f[MOTION_FRAME_BYTES], const int16_t* gyr, const int16_t* acc) {
    const uint8_t gyr_marker[6] = {0x02, 0x7F, 0x00, 0x80, 0x00, 0x00};
    const uint8_t acc_marker[6] = {0x01, 0x7F, 0x00, 0x80, 0x00, 0x00};
    for(int k = 0; k < 3; k++) {
        if(gyr) put16(f + 2 * k, gyr[k]);
        if(acc) put16(f + 6 + 2 * k, acc[k]);
    }
    if(!gyr) memcpy(f, gyr_marker, 6);
    if(!acc) memcpy(f + 6, acc_marker, 6);
}

static void test_motion_sums_average_and_take(void) {
    MotionSums s = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    // 4096 counts = 1 g on ±8 g; 16384 counts = 250 °/s on ±500 °/s.
    make_frame(f, (const int16_t[]){16384, -32768, 0}, (const int16_t[]){4096, 0, -4096});
    motion_sums_add_frame(&s, f);
    make_frame(f, (const int16_t[]){16384, 0, 0}, (const int16_t[]){8192, -2048, -4096});
    motion_sums_add_frame(&s, f);
    MotionRow r;
    motion_sums_take(&s, 0, &r);
    assert(r.acc_mg[0] == 1500.0f && r.acc_mg[1] == -250.0f && r.acc_mg[2] == -1000.0f);
    assert(r.gyr_dps[0] == 250.0f && r.gyr_dps[1] == -250.0f && r.gyr_dps[2] == 0.0f);
    // Taken: the next row starts from nothing.
    motion_sums_take(&s, 0, &r);
    for(int k = 0; k < 3; k++) assert(isnan(r.acc_mg[k]) && isnan(r.gyr_dps[k]));
    printf("  motion sums: averages in mg and dps, empty after a take: ok\n");
}

static void test_motion_sums_markers_left_out(void) {
    MotionSums s = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    // A marker read as numbers would be about +8 g / +500 °/s; left out,
    // the averages are only the real readings.
    make_frame(f, NULL, (const int16_t[]){4096, 4096, 4096});
    motion_sums_add_frame(&s, f);
    make_frame(f, (const int16_t[]){-16384, 0, 16384}, NULL);
    motion_sums_add_frame(&s, f);
    make_frame(f, NULL, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    assert(s.acc_n == 2 && s.gyr_n == 1);
    MotionRow r;
    motion_sums_take(&s, 0, &r);
    assert(r.acc_mg[0] == 500.0f && r.gyr_dps[0] == -250.0f && r.gyr_dps[2] == 250.0f);
    // Only markers: no reading of either kind.
    make_frame(f, NULL, NULL);
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, 0, &r);
    assert(isnan(r.acc_mg[2]) && isnan(r.gyr_dps[2]));
    // A real reading that differs from the marker in one byte still counts.
    for(int byte = 0; byte < 4; byte++) {
        make_frame(f, NULL, NULL);
        f[byte] ^= 0x01;
        f[6 + byte] ^= 0x01;
        motion_sums_add_frame(&s, f);
        assert(s.gyr_n == 1 && s.acc_n == 1);
        motion_sums_take(&s, 0, &r);
    }
    printf("  motion sums: \"no new reading\" markers left out: ok\n");
}

static void test_motion_sums_add(void) {
    MotionSums row = {0}, batch = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    make_frame(f, (const int16_t[]){0, 0, 0}, (const int16_t[]){-4096, 0, 0});
    motion_sums_add_frame(&batch, f);
    motion_sums_add(&row, &batch);
    motion_sums_add(&row, &batch);
    assert(row.acc_n == 2 && row.gyr_n == 2 && row.acc[0] == -8192);
    MotionRow r;
    motion_sums_take(&row, 0, &r);
    assert(r.acc_mg[0] == -1000.0f);
    printf("  motion sums: one drain added to the row: ok\n");
}

static void test_motion_gyr_cas(void) {
    // The stored byte: bits 6:0, bit 6 the sign; bit 7 isn't part of it.
    assert(motion_gyr_cas_zx(0x00) == 0);
    assert(motion_gyr_cas_zx(0x01) == 1);
    assert(motion_gyr_cas_zx(0x3F) == 63);
    assert(motion_gyr_cas_zx(0x40) == -64);
    assert(motion_gyr_cas_zx(0x7F) == -1);
    assert(motion_gyr_cas_zx(0x7D) == -3);
    assert(motion_gyr_cas_zx(0x85) == 5);
    assert(motion_gyr_cas_zx(0xFD) == -3);

    // x loses factor/512 of z; y and z are left alone, and x doesn't leak
    // back into z. 16384 counts = 250 °/s; 8 * 250 / 512 = 3.90625.
    MotionSums s = {0};
    uint8_t f[MOTION_FRAME_BYTES];
    make_frame(f, (const int16_t[]){8192, 8192, 16384}, (const int16_t[]){4096, 0, 0});
    motion_sums_add_frame(&s, f);
    MotionRow r;
    motion_sums_take(&s, 8, &r);
    assert(r.gyr_dps[0] == 125.0f - 3.90625f);
    assert(r.gyr_dps[1] == 125.0f && r.gyr_dps[2] == 250.0f);
    assert(r.acc_mg[0] == 1000.0f);
    // A negative factor adds: -64 * 125 / 512 = -15.625.
    make_frame(f, (const int16_t[]){0, 0, 8192}, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, -64, &r);
    assert(r.gyr_dps[0] == 15.625f && r.gyr_dps[2] == 125.0f);
    // No turning around z: x unchanged.
    make_frame(f, (const int16_t[]){-8192, 0, 0}, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, 63, &r);
    assert(r.gyr_dps[0] == -125.0f);
    // No gyroscope readings: x stays missing.
    make_frame(f, NULL, (const int16_t[]){0, 0, 0});
    motion_sums_add_frame(&s, f);
    motion_sums_take(&s, 5, &r);
    assert(isnan(r.gyr_dps[0]) && isnan(r.gyr_dps[2]));
    printf("  motion sums: gyroscope x correction: ok\n");
}

int main(void) {
    printf("Orientation:\n");
    test_orientation_hold();
    test_orientation_walk_never_flips();
    test_orientation_across_wrap();
    printf("Motion sums:\n");
    test_motion_sums_average_and_take();
    test_motion_sums_markers_left_out();
    test_motion_sums_add();
    test_motion_gyr_cas();
    printf("All Cardputer motion tests passed.\n");
    return 0;
}
