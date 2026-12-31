// test_gsr_sensor.c — Host-side test for gsr_sensor.c, run against the
// REAL production driver (unmodified from what ships in the Flipper
// build), including its actual background FuriThread — not a stub.
//
// Unlike gps_uart.c (a single-threaded state machine driven by feeding it
// bytes), gsr_sensor.c's interesting behaviour (PGA autoranging, TIA
// conversion, disconnect debounce) only runs inside a worker thread that
// polls I2C continuously and writes into a ring buffer the main thread's
// gsr_sensor_tick() reads from. Testing it for real means real
// concurrency: tests/shims/furi.h backs FuriThread and FuriMutex with
// actual pthreads, and tests/shims/furi_hal.h's I2C mock is fully atomic
// so the worker and this test's main thread can touch it safely at the
// same time.
//
// Because the worker is a real thread and tests/shims/furi.h's
// furi_delay_ms() is a no-op, it spins as fast as the CPU allows — tests
// don't guess a sleep duration, they poll furi_hal_i2c_mock_read_count()
// (wait_for_more_reads below) until the worker has demonstrably produced
// enough fresh samples.
//
// Build: ./run_tests.sh (or see that script for the raw gcc invocation).

#include <assert.h>
#include <pthread.h>
#include <stdatomic.h>
#include <math.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>

#include "flipper/gsr_sensor_flipper.h"
#include "flipper/em_scan_rf.h"
#include "flipper/em_scan_sampler.h"
#include "furi.h"
#include "furi_hal.h"

// Declared in tests/shims/furi.h. gsr_sensor_get_worker_hz() calls
// furi_get_tick(), so it must be defined here or the link fails. It's a
// manually-advanced fake clock (see wait_for_more_reads below), not a
// real one — furi_delay_ms() only yields in this harness, so there's no
// wall-clock time for it to track automatically.
extern _Atomic uint32_t furi_test_tick;
_Atomic uint32_t furi_test_tick = 1;

// Poll until at least `n` more I2C reads have happened since this call
// started, or fail the test after a generous timeout. The worker spins
// essentially unthrottled, so in practice this resolves in well under a
// millisecond — the timeout exists only to turn "something is broken"
// into a clear assertion failure instead of a silent hang.
//
// Each poll also advances the fake clock by 1 ms, so the worker's
// time-based logic keeps moving — except with advance_clock false, for
// checks parked just short of a tick threshold: on a busy machine the wait
// takes many polls, and the added milliseconds would cross the very
// threshold being tested.
static void wait_for_more_reads_ex(int n, bool advance_clock) {
    int start = furi_hal_i2c_mock_read_count();
    int waited_us = 0;
    while(furi_hal_i2c_mock_read_count() < start + n) {
        usleep(200);
        waited_us += 200;
        if(advance_clock) furi_test_advance_tick(1);
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: worker did not produce %d more I2C reads\n", n);
            assert(false);
        }
    }
}

static void wait_for_more_reads(int n) {
    wait_for_more_reads_ex(n, true);
}

// One tick a window later, as on a device (TICK_HZ). Ticks with no time
// between them read the same window, and only the first of them counts
// towards ranging up or a disconnect.
static void tick_spaced(GsrSensor* gsr) {
    furi_test_advance_tick(100);
    gsr_sensor_tick(gsr);
}

// Absolute-threshold wait, deliberately NOT a "wait for N more from
// whatever the count is right now" helper: a caller waiting on a one-time
// event (e.g. "the worker applies the CONFIG_REG write my last tick()
// call queued") needs to capture its baseline BEFORE triggering that
// event, then wait for an ABSOLUTE target. A "start = count now, wait for
// start+N" helper called AFTER the trigger races against how fast the
// worker is: if it's already applied the write by the time such a helper
// reads its own "now" baseline, that baseline already includes the write
// being waited for, and the helper then waits forever for a second one
// that isn't coming (~1-2% of test_autorange_up_on_low_signal runs).
static void wait_for_write_count_at_least(int target) {
    int waited_us = 0;
    while(furi_hal_i2c_mock_write_count() < target) {
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: write_count never reached %d\n", target);
            assert(false);
        }
    }
}

static void wait_for_more_fast_sweeps(int n) {
    int start = em_scan_rf_mock_fast_sweep_count();
    int waited_us = 0;
    while(em_scan_rf_mock_fast_sweep_count() < start + n) {
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: worker did not produce %d more fast-sweep calls\n", n);
            assert(false);
        }
    }
}

// Absolute-target sweep wait, for the same reason as
// wait_for_write_count_at_least(): turning the radio on forces an
// immediate first sweep, so the worker can finish it before
// wait_for_more_fast_sweeps() reads its "count now" baseline. That helper
// would then wait for a second sweep, moving the clock until one happens,
// and the test would read the second sweep's values instead of the first.
static void wait_for_fast_sweep_count_at_least(int target) {
    int waited_us = 0;
    while(em_scan_rf_mock_fast_sweep_count() < target) {
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: fast-sweep count never reached %d\n", target);
            assert(false);
        }
    }
}

// Waits until the radio sampler's published snapshot shows `expected` for
// `band`. The mock counts a sweep inside the sweep call, but the sampler
// copies the readings into its snapshot only after that call returns, so
// reading the snapshot as soon as the count rises can still show the
// previous values (on a busy machine: -100.0, the "no reading yet" floor).
// The sampler copies all bands under one lock, so once one band shows its
// new value the others have theirs too. Tick-neutral, so no further sweep
// can start while it waits and replace the value being waited for.
static void wait_for_snapshot_band(const EmScanSampler* em, int band, float expected) {
    float rssi[EM_SCAN_NUM_FREQS];
    int waited_us = 0;
    for(;;) {
        em_scan_sampler_get_snapshot(em, rssi);
        if(fabs((double)rssi[band] - (double)expected) < 1e-6) return;
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: band %d snapshot stayed at %.1f, expected %.1f\n",
                    band, (double)rssi[band], (double)expected);
            assert(false);
        }
    }
}

// Waits until every band 0..num_bands-1 has been visited at least once.
// Robust regardless of overshoot: em_scan_rf_mock_visit_count() is a plain
// monotonic per-band counter, not a fixed-size history indexed by absolute
// call number, so there's nothing for the worker to race past and corrupt.
static void wait_for_all_bands_visited(int num_bands) {
    int waited_us = 0;
    for(;;) {
        bool all_visited = true;
        for(int b = 0; b < num_bands; b++) {
            if(em_scan_rf_mock_visit_count(b) < 1) { all_visited = false; break; }
        }
        if(all_visited) return;
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: not all %d bands were visited\n", num_bands);
            assert(false);
        }
    }
}

// Real wall-clock milliseconds between two CLOCK_MONOTONIC timestamps —
// for the mutex-behavior tests below, which care about actual elapsed
// time (proving something did or didn't block), not the fake tick clock
// everything else in this file uses for dwell/pacing timing.
static double elapsed_ms(struct timespec start, struct timespec end) {
    return (double)(end.tv_sec - start.tv_sec) * 1000.0 +
           (double)(end.tv_nsec - start.tv_nsec) / 1e6;
}

// Deliberately tick-neutral (no furi_test_advance_tick() in the poll loop,
// unlike wait_for_more_reads) so a caller can advance the fake clock by an
// EXACT, test-chosen amount afterward without any incidental drift from
// this wait itself. Used by the peak_ms attribution tests below, where the
// assertion is an exact ms value. wait_for_fast_sweep_call_in_progress()
// below is the RF analog.
static void wait_for_i2c_call_in_progress(void) {
    int waited_us = 0;
    while(!furi_hal_i2c_mock_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: mocked I2C call never started\n");
            assert(false);
        }
    }
}

static void wait_for_fast_sweep_call_in_progress(void) {
    int waited_us = 0;
    while(!em_scan_rf_mock_fast_sweep_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: mocked fast sweep call never started\n");
            assert(false);
        }
    }
}

static void wait_for_retune_call_in_progress(void) {
    int waited_us = 0;
    while(!em_scan_rf_mock_retune_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: mocked retune call never started\n");
            assert(false);
        }
    }
}

// Polls a peak_ms accessor until it reaches `target`, instead of trusting
// "the mocked call's own call_in_progress flag went false" as proof the
// result is ready to read. Those are NOT the same moment: the mock flips
// call_in_progress false as its very last step before returning, but the
// WORKER's surrounding code still has to compute the duration, take
// gsr->mutex, and publish it into the peak_ms field afterward — a real,
// if normally nanoseconds-wide, gap. A test that reads the accessor
// immediately after observing call_in_progress==false can race ahead of
// that publish and see the pre-call value (0) instead — measured in
// practice as a rare failure under the ThreadSanitizer build specifically
// (its heavier instrumentation on the mutex/atomic write widens this exact
// gap enough to occasionally lose the race). Waiting for the actual result
// removes the gap instead of guessing a settle delay to pad around it.
static void wait_for_peak_ms_at_least(
    uint32_t (*getter)(const GsrSensor*), const GsrSensor* gsr, uint32_t target) {
    int waited_us = 0;
    while(getter(gsr) < target) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: peak_ms accessor never reached %u\n", (unsigned)target);
            assert(false);
        }
    }
}

// Same as wait_for_peak_ms_at_least, for the radio sampler's figures.
static void wait_for_em_peak_ms_at_least(
    uint32_t (*getter)(const EmScanSampler*), const EmScanSampler* em, uint32_t target) {
    int waited_us = 0;
    while(getter(em) < target) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: peak_ms accessor never reached %u\n", (unsigned)target);
            assert(false);
        }
    }
}

// Mirrors gsr_sensor.h's gsr_tia_counts_to_ns() (documented, stable hardware
// formula) — used to compute an independently-derived expected value,
// not to duplicate the driver's control flow.
static float expected_tia_ns(float counts) {
    if(counts <= 0.0f) return 0.0f;
    if(counts > 319000.0f) counts = 319000.0f;
    return (counts * 5000000.0f) / (15040000.0f - counts * 47.0f);
}

#define ADS_PGA_DEFAULT_NORM 8.0f // NORM_FACTOR[2] — default PGA index 2

static void test_alloc_probe_success(void) {
    printf("Running test_alloc_probe_success...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_available(gsr) == true);

    // The read-outs before the first tick: nothing measured yet.
    assert(gsr_sensor_is_connected(gsr));
    assert(gsr_sensor_get_raw(gsr) == 0.0f);
    assert(gsr_sensor_get_pga_index(gsr) == 2);
    assert(gsr_sensor_get_worker_hz(gsr) == 0.0f);
    assert(gsr_sensor_get_success_rate(gsr) == 100.0f);
    assert(gsr_sensor_get_duplicate_rate(gsr) == 0.0f);
    assert(gsr_sensor_get_stale_rate(gsr) == 0.0f);
    assert(gsr_sensor_get_duplicate_gap_min_ms(gsr) == UINT32_MAX);
    assert(gsr_sensor_get_pga_change_count(gsr) == 0);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

static void test_alloc_probe_failure(void) {
    printf("Running test_alloc_probe_failure...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_read_fail(true); // probe read fails

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_available(gsr) == false);
    assert(gsr_sensor_get_raw(gsr) == 0.0f);

    gsr_sensor_free(gsr); // must not hang — no worker thread was ever started
    printf("  -> Pass\n");
}

// Wait (with timeout) until gsr_sensor_available() reports `want`. Leaves
// the fake clock alone — the sensor-lost/recovery paths don't need it.
static void wait_until_available(GsrSensor* gsr, bool want) {
    int waited_us = 0;
    while(gsr_sensor_available(gsr) != want) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: gsr_sensor_available() never became %d\n", want);
            assert(false);
        }
    }
}

// wait_for_write_count_at_least() without advancing the fake clock, for a
// test that needs the post-write settle gate to stay closed.
static void wait_for_write_count_frozen_clock(int target) {
    int waited_us = 0;
    while(furi_hal_i2c_mock_write_count() < target) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: write_count never reached %d\n", target);
            assert(false);
        }
    }
}

// The ADS1115 powers up in single-shot mode (config reset 8583h), where
// its conversion register never updates. If it lost power while I2C was
// failing (loose header, board replugged) — or was absent when alloc()
// probed — nothing else rewrites the config at the highest gain, so the
// worker must queue a config write for the current gain as soon as I2C
// comes back. Checks both entry points into "sensor lost".
static void assert_config_rewritten_on_recovery(GsrSensor* gsr) {
    int writes_before = furi_hal_i2c_mock_write_count();
    furi_hal_i2c_mock_set_read_fail(false);
    wait_for_write_count_at_least(writes_before + 1);
    uint8_t msb = furi_hal_i2c_mock_last_config_msb();
    uint8_t pga = gsr_sensor_get_pga_index(gsr);
    printf("  config msb after recovery = 0x%02X (pga %u)\n", (unsigned)msb, (unsigned)pga);
    assert(msb == (uint8_t)(0x80u | ((uint32_t)pga << 1u))); // current gain, continuous mode
    assert(gsr_sensor_available(gsr));
}

// The read that ends a "sensor lost" spell comes from a chip that may have
// just powered up (conversion register 0, single-shot mode), so it must not
// enter the average. The fake clock stays frozen from here on, so the
// post-rewrite settle gate keeps any later read out too: the newest sample
// tick() sees must still be the pre-loss one.
static void test_recovery_read_not_used(void) {
    printf("Running test_recovery_read_not_used...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    wait_for_more_reads(50);

    furi_hal_i2c_mock_set_read_fail(true);
    wait_until_available(gsr, false);

    int writes_before = furi_hal_i2c_mock_write_count();
    furi_hal_i2c_mock_set_next_read_once(0); // freshly powered-up chip
    furi_hal_i2c_mock_set_read_fail(false);
    wait_for_write_count_frozen_clock(writes_before + 1); // recovered + rewritten
    usleep(20000); // worker keeps reading; all inside the frozen settle window

    gsr_sensor_tick(gsr);
    int32_t newest = gsr_sensor_get_raw_sample_count(gsr);
    printf("  newest sample after recovery = %ld (pre-loss %d)\n", (long)newest, 10000 * 8);
    assert(newest == 10000 * 8); // pga 2 -> x8; 0 would mean the recovery read was used
    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// A config write that keeps failing (connection gone mid-gain-change) must
// count toward "sensor lost" like failed reads do. Reads stop while a write
// is pending, so without that the worker retried forever while the sensor
// kept claiming to work, its value frozen.
static void test_failing_config_write_marks_sensor_lost(void) {
    printf("Running test_failing_config_write_marks_sensor_lost...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(1000); // low signal -> autorange up after 5 ticks
    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr_sensor_available(gsr));

    furi_hal_i2c_mock_set_write_fail(true);
    wait_for_more_reads(200);
    for(int i = 0; i < 5; i++) tick_spaced(gsr); // queues the gain-change write
    assert(gsr_sensor_get_pga_index(gsr) == 3);

    wait_until_available(gsr, false);
    assert(!gsr_sensor_is_connected(gsr));
    printf("  write attempts before lost = %d\n", furi_hal_i2c_mock_write_count());

    // Writes work again: the next read recovers and the pending gain lands.
    int writes_before = furi_hal_i2c_mock_write_count();
    furi_hal_i2c_mock_set_write_fail(false);
    wait_for_write_count_at_least(writes_before + 1);
    wait_until_available(gsr, true);
    assert(furi_hal_i2c_mock_last_config_msb() == (uint8_t)(0x80u | (3u << 1u)));
    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

static void test_config_rewritten_after_i2c_recovery(void) {
    printf("Running test_config_rewritten_after_i2c_recovery...\n");

    // Mid-session loss: working sensor, then sustained I2C failure.
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr_sensor_available(gsr));
    furi_hal_i2c_mock_set_read_fail(true);
    wait_until_available(gsr, false);
    assert_config_rewritten_on_recovery(gsr);
    gsr_sensor_free(gsr);

    // Absent at start-up: the alloc() probe fails, so no config is written.
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_read_fail(true);
    gsr = gsr_sensor_alloc(NULL, NULL);
    assert(!gsr_sensor_available(gsr));
    assert(furi_hal_i2c_mock_write_count() == 0);
    assert_config_rewritten_on_recovery(gsr);
    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Confirms the rolling-window iter_count/tick() plumbing works and the
// accessor doesn't crash or divide by zero — NOT a check of the real
// throughput number, which is meaningless on host since
// tests/shims/furi.h's furi_delay_ms() is a no-op there (see
// research/gsr_filtering_analysis.md, Recommendation 1). Only a real device
// build can answer "is it near 1000 Hz". worker_hz_cached is written by
// gsr_sensor_tick() only once a ~1s window has elapsed, so this test must
// push the fake clock past that threshold and call tick() before reading
// it — it's not live-updated by the worker thread itself.
static void test_worker_hz_accessor(void) {
    printf("Running test_worker_hz_accessor...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_get_worker_hz(gsr) == 0.0f); // no window has elapsed yet

    wait_for_more_reads(200);
    furi_test_advance_tick(1001); // force the ~1s measurement window to roll over
    gsr_sensor_tick(gsr);

    float hz = gsr_sensor_get_worker_hz(gsr);
    printf("  worker_hz=%.0f (host-harness artifact, not a real-hardware rate)\n", (double)hz);
    assert(hz > 0.0f);
    assert(gsr_sensor_get_success_rate(gsr) > 99.0f); // no failures injected

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Validates the success-rate math against a known, deterministic failure
// ratio — not just "does it run without crashing". This is the
// diagnostic that distinguishes "the worker loop genuinely only runs
// this fast" from "the loop runs faster but half the reads silently
// fail" (see research/gsr_filtering_analysis.md) — worth verifying the
// arithmetic is actually right, not just present.
static void test_success_rate_reflects_real_failure_ratio(void) {
    printf("Running test_success_rate_reflects_real_failure_ratio...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_fail_every_nth(2); // exactly 50% of reads fail

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);

    wait_for_more_reads(400); // plenty of attempts on both sides of the 50%
    furi_test_advance_tick(1001);
    gsr_sensor_tick(gsr);

    float rate = gsr_sensor_get_success_rate(gsr);
    float hz = gsr_sensor_get_worker_hz(gsr);
    printf("  fail_every_nth=2 -> success_rate=%.1f%% (expect ~50%%), worker_hz=%.0f\n",
           (double)rate, (double)hz);
    assert(rate > 40.0f && rate < 60.0f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Validates the duplicate-rate math against a known, deterministic case:
// the mock's raw16 value never changes here, so every successful read
// after the worker's very first one has the same raw ADC code as its
// predecessor, and gsr_sensor_get_duplicate_rate() should read close to
// 100% (not exactly 100%, since one read per session is never a
// "duplicate" of anything). This is the direct, measured check for the
// skip-vs-duplicate question in research/gsr_filtering_analysis.md — worth
// verifying the arithmetic is actually right, not just present, the same
// way test_success_rate_reflects_real_failure_ratio does for that ratio.
static void test_duplicate_rate_reflects_stale_reads(void) {
    printf("Running test_duplicate_rate_reflects_stale_reads...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000); // held constant — every read after the first repeats it

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_get_duplicate_rate(gsr) == 0.0f); // no window has elapsed yet
    // No duplicates have happened yet either — must read the UINT32_MAX
    // "no data" sentinel, not 0 (which would misleadingly claim a real
    // zero-tick gap was observed).
    assert(gsr_sensor_get_duplicate_gap_min_ms(gsr) == UINT32_MAX);

    wait_for_more_reads(400);
    furi_test_advance_tick(1001); // force the ~1s measurement window to roll over
    gsr_sensor_tick(gsr);

    float rate = gsr_sensor_get_duplicate_rate(gsr);
    printf("  raw16 held constant -> duplicate_rate=%.1f%% (expect ~100%%)\n", (double)rate);
    assert(rate > 95.0f);

    // Near-100% of reads were duplicates, so this window definitely had
    // some — the sentinel must be gone, replaced by a real (small, since
    // the host worker spins essentially unthrottled) tick-gap value.
    uint32_t dup_gap = gsr_sensor_get_duplicate_gap_min_ms(gsr);
    printf("  duplicate_gap_min_ms=%lu (expect a real value, not UINT32_MAX)\n",
           (unsigned long)dup_gap);
    assert(dup_gap != UINT32_MAX);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Sanity-checks the PGA-oscillation and failure-streak accessors for a
// known constant, mid-range, failure-free input.
static void test_new_diagnostics_accessors(void) {
    printf("Running test_new_diagnostics_accessors...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000); // mid-range, constant: no autorange, no variation

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_get_consecutive_failures(gsr) == 0);

    wait_for_more_reads(400);
    furi_test_advance_tick(1001); // roll the ~1s window so the cached rates update
    gsr_sensor_tick(gsr);
    gsr_sensor_tick(gsr);

    uint32_t pga_changes = gsr_sensor_get_pga_change_count(gsr);
    uint32_t fails = gsr_sensor_get_consecutive_failures(gsr);

    printf("  pga_changes=%lu fails=%lu\n",
           (unsigned long)pga_changes, (unsigned long)fails);

    assert(pga_changes == 0);  // mid-range constant signal — no autorange triggered
    assert(fails == 0);        // no failures injected

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

static void test_tia_conversion(void) {
    printf("Running test_tia_conversion...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000); // mid-range: no autorange trigger

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL && gsr_sensor_available(gsr));

    wait_for_more_reads(200); // let the 128-slot ring buffer fully turn over
    gsr_sensor_tick(gsr);

    float expected = expected_tia_ns(10000.0f * ADS_PGA_DEFAULT_NORM);
    float actual = gsr_sensor_get_raw(gsr);
    printf("  raw16=10000 norm=80000 expected=%.2f actual=%.2f\n", (double)expected, (double)actual);
    assert(fabsf(actual - expected) < 1.0f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// The zero is removed in counts BEFORE the TIA conversion, then the gain
// is applied: nS = gain × TIA(counts − zero_counts). The single-sample Raw
// value removes the zero too, but takes no gain.
static void test_calibration_applies_zero_and_gain(void) {
    printf("Running test_calibration_applies_zero_and_gain...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    gsr_sensor_set_calibration(gsr, true, 2.0f, -313.0f);

    wait_for_more_reads(200);
    gsr_sensor_tick(gsr);

    float zeroed_tia = expected_tia_ns(10000.0f * ADS_PGA_DEFAULT_NORM + 313.0f);
    float expected = 2.0f * zeroed_tia;
    float actual = gsr_sensor_get_raw(gsr);
    printf("  expected=%.2f actual=%.2f\n", (double)expected, (double)actual);
    assert(fabsf(actual - expected) < 1.0f);
    // Removing the zero after the conversion (in nS) would differ: the TIA
    // equation isn't linear in counts.
    assert(fabsf(expected - 2.0f * (expected_tia_ns(10000.0f * ADS_PGA_DEFAULT_NORM) +
                                    expected_tia_ns(313.0f))) > 1.0f);
    float raw_sample = gsr_sensor_get_raw_sample_ns(gsr);
    printf("  raw sample=%.2f (expect %.2f, zero removed, no gain)\n",
           (double)raw_sample, (double)zeroed_tia);
    assert(fabsf(raw_sample - zeroed_tia) < 1.0f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// ADS_LOW_THRESH=4096, ADS_LOW_COUNT_TICKS=5: 5 consecutive low-signal
// ticks range up from the default PGA (index 2) to index 3.
static void test_autorange_up_on_low_signal(void) {
    printf("Running test_autorange_up_on_low_signal...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(1000); // well below ADS_LOW_THRESH

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_get_pga_index(gsr) == 2);
    // Baseline captured BEFORE the tick loop below, which is what actually
    // triggers the PGA-change write. The worker can (and, ~1-2% of the time,
    // does) apply the pending CONFIG_REG write as soon as the tick loop
    // finishes, so a baseline read after the loop could already include the
    // write being waited for, and the test would then time out waiting for a
    // second write that was never coming.
    int writes_after_alloc = furi_hal_i2c_mock_write_count();

    wait_for_more_reads(200);
    for(int i = 0; i < 5; i++) tick_spaced(gsr);

    assert(gsr_sensor_get_pga_index(gsr) == 3); // tick() applies this synchronously
    wait_for_write_count_at_least(writes_after_alloc + 1); // worker applies the CONFIG_REG write asynchronously

    printf("  pga_index=%d write_count=%d\n",
           gsr_sensor_get_pga_index(gsr), furi_hal_i2c_mock_write_count());
    assert(furi_hal_i2c_mock_write_count() > writes_after_alloc);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// After a main-loop stall the missed ticks run back to back, all reading
// the same latest window. That window counts once: five catch-up ticks on
// one low reading don't range up, and twenty don't flag a disconnect.
static void test_catch_up_ticks_count_one_window_once(void) {
    printf("Running test_catch_up_ticks_count_one_window_once...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(1000); // low: five counted windows range up

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads_ex(200, false);
    for(int i = 0; i < 20; i++) gsr_sensor_tick(gsr); // one stall's catch-up, no time between
    assert(gsr_sensor_get_pga_index(gsr) == 2);
    for(int i = 0; i < 3; i++) tick_spaced(gsr);  // windows 2-4
    assert(gsr_sensor_get_pga_index(gsr) == 2);
    tick_spaced(gsr);                              // window 5
    assert(gsr_sensor_get_pga_index(gsr) == 3);
    gsr_sensor_free(gsr);

    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(0); // fingers off
    gsr = gsr_sensor_alloc(NULL, NULL);
    wait_for_more_reads_ex(200, false);
    for(int i = 0; i < 25; i++) gsr_sensor_tick(gsr);
    assert(gsr_sensor_is_connected(gsr));
    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// ADS_SATURATE_THRESH=30000: ranges down immediately, no hysteresis.
static void test_autorange_down_on_saturation(void) {
    printf("Running test_autorange_down_on_saturation...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(31000); // above ADS_SATURATE_THRESH

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    gsr_sensor_tick(gsr);
    printf("  pga_index=%d (expect 1)\n", gsr_sensor_get_pga_index(gsr));
    assert(gsr_sensor_get_pga_index(gsr) == 1);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// The post-PGA-change settle gate (gsr_sensor.c, PGA_SETTLE_MS). After a
// config write the ADS1115's conversion register can still hold a sample
// started under the OLD gain; normalised with the NEW NORM_FACTOR that is a
// single 2x/0.5x glitch sample. The worker discards conversions until
// PGA_SETTLE_MS of real elapsed time (furi_get_tick()) has passed. Here
// furi_get_tick() is the manually-advanced fake clock, so the test pins it
// inside the window, proves nothing leaks into the ring buffer, then steps
// it past and proves sampling resumes.
//
// Signal held at 3000 counts on PGA 2 (norm 24000; hw-equiv 3000 < the 4096
// ADS_LOW_THRESH) -> 5 ticks range up to PGA 3, where the same voltage
// reads 6000 counts (norm still 24000, and 6000 hw-equiv sits in the
// do-nothing band so autoranging settles there). During the settle window
// the register still reads the old 3000 count, which on PGA 3 would
// normalise to 12000 -- half true. That must never reach the buffer.
static void test_autorange_settle_discards_stale_conversion(void) {
    printf("Running test_autorange_settle_discards_stale_conversion...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_i2c_mock_set_raw16(3000);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    assert(gsr_sensor_get_pga_index(gsr) == 2);

    wait_for_more_reads(200); // fill the ring buffer at PGA 2
    gsr_sensor_tick(gsr);
    int32_t norm_before = gsr_sensor_get_raw_sample_count(gsr);
    printf("  norm before change = %d (expect ~24000)\n", norm_before);
    assert(norm_before > 23000 && norm_before < 25000);

    // Baseline BEFORE the trigger — see wait_for_write_count_at_least() and
    // test_autorange_up_on_low_signal() on why it can't be captured after.
    int writes_before = furi_hal_i2c_mock_write_count();

    // Spaced ticks until the gain changes, then no more: the clock must stay
    // inside the settle window the change opens.
    for(int i = 0; i < 5 && gsr_sensor_get_pga_index(gsr) == 2; i++) tick_spaced(gsr);
    assert(gsr_sensor_get_pga_index(gsr) == 3); // tick() applies pga_index synchronously

    // The worker applies the CONFIG_REG write and arms the settle gate off
    // furi_get_tick() immediately after. This helper's poll loop nudges the
    // fake clock forward only a tick or two; nothing advances it past the
    // gate deadline afterward, so the worker stays in-settle below.
    wait_for_write_count_at_least(writes_before + 1);

    // raw16 is still 3000 — the register has not yet produced a new-gain
    // conversion. On PGA 3 that normalises to 12000, half the true 24000.
    // Spin on real wall-clock time WITHOUT advancing the fake clock so the
    // worker stays inside the settle window; the read count still climbs,
    // proving I2C stays live during settle (the point of gating on elapsed
    // time rather than a blocking delay).
    int reads_mark = furi_hal_i2c_mock_read_count();
    int spun_us = 0;
    while(furi_hal_i2c_mock_read_count() < reads_mark + 300) {
        usleep(200);
        spun_us += 200;
        assert(spun_us < 5000000); // not a hang
    }

    gsr_sensor_tick(gsr);
    int32_t norm_in_settle = gsr_sensor_get_raw_sample_count(gsr);
    printf("  norm during settle = %d after %d discarded reads (expect ~24000, NOT ~12000)\n",
           norm_in_settle, furi_hal_i2c_mock_read_count() - reads_mark);
    assert(norm_in_settle > 23000 && norm_in_settle < 25000);

    // Provide the correct new-gain reading, THEN step the clock past the
    // deadline (order matters — advancing the clock first would briefly open
    // the gate onto the still-stale 3000 value).
    furi_hal_i2c_mock_set_raw16(6000);
    furi_test_advance_tick(50); // comfortably > PGA_SETTLE_MS
    wait_for_more_reads(300);   // worker resumes writing to the buffer
    gsr_sensor_tick(gsr);

    int32_t norm_after = gsr_sensor_get_raw_sample_count(gsr);
    printf("  norm after settle = %d (expect ~24000)\n", norm_after);
    assert(norm_after > 23000 && norm_after < 25000);
    assert(gsr_sensor_get_pga_index(gsr) == 3); // 6000 hw-equiv -> no further autorange

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// tick()-level debounce: 20 consecutive out-of-range (but I2C-valid)
// readings before connected flips false. Distinct from the worker-level
// I2C-failure path tested below.
static void test_disconnect_debounce_low_signal(void) {
    printf("Running test_disconnect_debounce_low_signal...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(0); // -> 0 nS, below GSR_VALID_MIN_NS

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    for(int i = 0; i < 19; i++) {
        tick_spaced(gsr);
        assert(gsr_sensor_is_connected(gsr) == true);
    }
    tick_spaced(gsr); // 20th consecutive out-of-range tick
    printf("  connected=%d after 20 consecutive zero-signal ticks\n", gsr_sensor_is_connected(gsr));
    assert(gsr_sensor_is_connected(gsr) == false);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Real open-circuit hardware doesn't read exactly 0 nS — ADC leakage/noise
// with the cuffs off measures ~17 nS in the field (raw16=7 here reproduces
// that: counts = 7*8 = 56 -> ~18.6 nS via gsr_tia_counts_to_ns()). The old
// GSR_VALID_MIN_NS=0.1f threshold sat far below this, so a real disconnect
// never tripped; GSR_VALID_MIN_NS=100.0f gives margin above this noise floor
// while staying well under the ~1000 nS literature floor for real skin.
static void test_disconnect_debounce_realistic_open_circuit_noise(void) {
    printf("Running test_disconnect_debounce_realistic_open_circuit_noise...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(7); // ~18.6 nS raw TIA — realistic open-circuit noise, not exactly 0

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    for(int i = 0; i < 19; i++) {
        tick_spaced(gsr);
        assert(gsr_sensor_is_connected(gsr) == true);
    }
    tick_spaced(gsr); // 20th consecutive out-of-range tick
    printf("  connected=%d after 20 ticks at raw=%.2f nS (realistic open-circuit noise)\n",
           gsr_sensor_is_connected(gsr), (double)gsr_sensor_get_raw(gsr));
    assert(gsr_sensor_is_connected(gsr) == false);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// An active calibration must not mask a true open circuit. There is no nS
// offset (the zero is removed in counts), so a reading at the board's zero
// stays ~0 nS whatever the gain — the finger-cuff-disconnected message still
// fires for anyone who's run the calibration wizard. Here the board's zero is
// +150 counts and the input reads 0, i.e. at or below the zero.
static void test_disconnect_debounce_with_calibration_active(void) {
    printf("Running test_disconnect_debounce_with_calibration_active...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(0); // open circuit -> ~0 nS raw TIA

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    gsr_sensor_set_calibration(gsr, true, 2.0f, 150.0f);
    wait_for_more_reads(200);

    for(int i = 0; i < 19; i++) {
        tick_spaced(gsr);
        assert(gsr_sensor_is_connected(gsr) == true);
    }
    tick_spaced(gsr); // 20th consecutive out-of-range tick
    printf("  connected=%d after 20 ticks, calibrated raw=%.2f\n",
           gsr_sensor_is_connected(gsr), (double)gsr_sensor_get_raw(gsr));
    assert(gsr_sensor_is_connected(gsr) == false);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// The disconnect check does apply the calibration gain. Uses the upper
// limit, because the mock returns one fixed code on every PGA and a reading
// near GSR_VALID_MIN_NS would autorange away. raw16 = 15875 on PGA 2 is
// ~71 000 nS uncalibrated (inside the window, so connected without the
// gain) and ~85 000 nS after gain 1.2 (above GSR_VALID_MAX_NS); no
// autoranging at that code.
static void test_disconnect_check_applies_calibration_gain(void) {
    printf("Running test_disconnect_check_applies_calibration_gain...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(15875);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    gsr_sensor_set_calibration(gsr, true, 1.2f, 0.0f); // gain only, no zero
    wait_for_more_reads(200);

    for(int i = 0; i < 19; i++) {
        tick_spaced(gsr);
        assert(gsr_sensor_is_connected(gsr) == true);
    }
    tick_spaced(gsr); // 20th consecutive out-of-range tick
    printf("  connected=%d after 20 ticks at calibrated raw=%.0f nS\n",
           gsr_sensor_is_connected(gsr), (double)gsr_sensor_get_raw(gsr));
    assert(gsr_sensor_get_raw(gsr) > GSR_VALID_MAX_NS);
    assert(gsr_sensor_get_raw(gsr) / 1.2f < GSR_VALID_MAX_NS);
    assert(gsr_sensor_is_connected(gsr) == false);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Worker-level debounce: 50 consecutive I2C failures (real transport
// failure, not just an out-of-range value) trips connected=false directly
// inside gsr_sensor_worker(), independent of tick() ever being called.
static void test_disconnect_on_i2c_failure(void) {
    printf("Running test_disconnect_on_i2c_failure...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);
    assert(gsr_sensor_is_connected(gsr) == true);

    furi_hal_i2c_mock_set_read_fail(true);
    wait_for_more_reads(60); // >= 50 consecutive failures trips the worker's own check

    printf("  connected=%d after sustained I2C failure\n", gsr_sensor_is_connected(gsr));
    assert(gsr_sensor_is_connected(gsr) == false);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

static void test_adc_power_down_and_reenable(void) {
    printf("Running test_adc_power_down_and_reenable...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);

    // Step 1: Alloc sensor -> config MSB must have MODE bit = 0 (continuous mode)
    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    uint8_t alloc_msb = furi_hal_i2c_mock_last_config_msb();
    printf("  alloc config MSB = 0x%02X (MODE bit = %d, expect 0 for continuous)\n",
           alloc_msb, alloc_msb & 0x01);
    assert((alloc_msb & 0x01) == 0);

    // Step 2: Free sensor -> gsr_sensor_free must write power-down command with MODE bit = 1
    gsr_sensor_free(gsr);
    uint8_t free_msb = furi_hal_i2c_mock_last_config_msb();
    printf("  free config MSB = 0x%02X (MODE bit = %d, expect 1 for power-down)\n",
           free_msb, free_msb & 0x01);
    assert((free_msb & 0x01) == 1);

    // Step 3: Re-alloc sensor -> must write continuous mode config with MODE bit = 0 again
    GsrSensor* gsr2 = gsr_sensor_alloc(NULL, NULL);
    assert(gsr2 != NULL);
    uint8_t realloc_msb = furi_hal_i2c_mock_last_config_msb();
    printf("  re-alloc config MSB = 0x%02X (MODE bit = %d, expect 0 for continuous)\n",
           realloc_msb, realloc_msb & 0x01);
    assert((realloc_msb & 0x01) == 0);

    gsr_sensor_free(gsr2);
    printf("  -> Pass\n");
}

// ─────────────────────────────────────────────────────────────────────────
// RF (SubGHz) tests — the radio sampler (em_scan_sampler.c) running on the
// GSR worker thread through its worker hook. Covers the enable/disable
// lifecycle, pacing, snapshot publishing and band rotation.
// ─────────────────────────────────────────────────────────────────────────

// The GSR-only build (no radio, e.g. the Cardputer): with no worker hook,
// the GSR worker must never touch the radio at all.
static void test_no_hook_never_touches_radio(void) {
    printf("Running test_no_hook_never_touches_radio...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    furi_test_advance_tick(500); // well past any radio pacing interval
    wait_for_more_reads(200);
    assert(gsr_sensor_is_connected(gsr) == true);
    assert(em_scan_rf_mock_init_count() == 0);
    assert(em_scan_rf_mock_fast_sweep_count() == 0);
    assert(furi_hal_subghz_mock_get_rssi_call_count() == 0);

    gsr_sensor_free(gsr);
    assert(em_scan_rf_mock_deinit_count() == 0);
    printf("  -> Pass\n");
}

static void test_rf_disabled_snapshot_reads_default_floor(void) {
    printf("Running test_rf_disabled_snapshot_reads_default_floor...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    wait_for_more_reads(50); // let the worker run a bit; RF stays off throughout

    float rssi[EM_SCAN_NUM_FREQS];
    em_scan_sampler_get_snapshot(em, rssi);

    printf("  rssi[0]=%.1f (expect -100.0, RF never enabled)\n", (double)rssi[0]);
    for(int i = 0; i < EM_SCAN_NUM_FREQS; i++) {
        assert(fabs((double)rssi[i] - (-100.0)) < 1e-6);
    }

    assert(em_scan_rf_mock_init_count() == 0); // never enabled -> never inited
    assert(furi_hal_subghz_mock_get_rssi_call_count() == 0); // RF block never ran

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_enable_calls_init_and_arms_band_zero(void) {
    printf("Running test_rf_enable_calls_init_and_arms_band_zero...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);

    em_scan_sampler_set_enabled(em, true);
    printf("  init_count=%d (expect 1)\n", em_scan_rf_mock_init_count());
    assert(em_scan_rf_mock_init_count() == 1);
    assert(em_scan_rf_mock_deinit_count() == 0);

    wait_for_more_fast_sweeps(7); // worker actually performs fast sweeps now that it's enabled
    assert(em_scan_rf_mock_fast_sweep_count() >= 7);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_disable_calls_deinit_and_stops_reads(void) {
    printf("Running test_rf_disable_calls_deinit_and_stops_reads...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true);
    wait_for_more_fast_sweeps(7);

    em_scan_sampler_set_enabled(em, false);
    assert(em_scan_rf_mock_deinit_count() == 1);

    // Snapshot must reset to the disabled-default floor, not linger at
    // whatever RF last measured — a caller reading it after disable
    // (e.g. a mode switch) shouldn't see a stale live-looking value.
    float rssi[EM_SCAN_NUM_FREQS];
    em_scan_sampler_get_snapshot(em, rssi);
    for(int i = 0; i < EM_SCAN_NUM_FREQS; i++) {
        printf("  rssi[%d]=%.1f after disable (expect -100.0)\n", i, (double)rssi[i]);
        assert(fabs((double)rssi[i] - (-100.0)) < 1e-6);
    }

    int count_at_disable = em_scan_rf_mock_fast_sweep_count();
    wait_for_more_reads(50); // let the worker (GSR side) keep spinning a while
    printf("  sweep_calls at disable=%d, after=%d (expect unchanged)\n",
           count_at_disable, em_scan_rf_mock_fast_sweep_count());
    assert(em_scan_rf_mock_fast_sweep_count() == count_at_disable);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_band_rotates_through_all_three_bands(void) {
    printf("Running test_rf_band_rotates_through_all_three_bands...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    assert(em_scan_rf_mock_visit_count(0) == 0);
    
    em_scan_sampler_set_enabled(em, true); // enables RF, triggers immediate fast sweep
    
    wait_for_all_bands_visited(EM_SCAN_NUM_FREQS);
    printf("  visit counts: band0=%d band1=%d band2=%d (all >= 1)\n",
           em_scan_rf_mock_visit_count(0), em_scan_rf_mock_visit_count(1),
           em_scan_rf_mock_visit_count(2));
    for(int b = 0; b < EM_SCAN_NUM_FREQS; b++) {
        assert(em_scan_rf_mock_visit_count(b) >= 1);
    }

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_fast_sweep_pacing_on_elapsed_time(void) {
    printf("Running test_rf_fast_sweep_pacing_on_elapsed_time...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // forces immediate first fast sweep

    // Wait for the worker to take that forced first fast sweep
    int waited_us = 0;
    while(em_scan_rf_mock_fast_sweep_count() < 1) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) { fprintf(stderr, "TIMEOUT: no initial fast sweep\n"); assert(false); }
    }
    int count_after_first = em_scan_rf_mock_fast_sweep_count();

    // Now, hold clock frozen and wait real time. Fast sweep pacing compares
    // furi_get_tick() against the last sweep's tick, so with the clock
    // not moving, no further fast sweeps should occur no matter how many
    // thousands of loop iterations the worker spins through.
    waited_us = 0;
    while(waited_us < 500000) { // ~500ms real wall-clock time
        usleep(200);
        waited_us += 200;
    }
    printf("  sweep_count=%d after ~500ms wall time with clock frozen (expect unchanged from %d)\n",
           em_scan_rf_mock_fast_sweep_count(), count_after_first);
    assert(em_scan_rf_mock_fast_sweep_count() == count_after_first);

    // Advance to just short of RF_SAMPLE_INTERVAL_MS (100 ms) — still must not
    // sweep. The clock stays put while the worker spins (see
    // wait_for_more_reads_ex()).
    furi_test_advance_tick(99);
    wait_for_more_reads_ex(50, false);
    assert(em_scan_rf_mock_fast_sweep_count() == count_after_first);

    // Cross the 100 ms threshold -> must perform a fast sweep now.
    furi_test_advance_tick(1);
    wait_for_more_fast_sweeps(1);
    assert(em_scan_rf_mock_fast_sweep_count() >= count_after_first + 1);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_fast_sweep_captures_rssi(void) {
    printf("Running test_rf_fast_sweep_captures_rssi...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    
    // Set specific RSSI values for the three bands on their first visit
    furi_hal_subghz_mock_set_rssi_for_band_visit(0, 1, -70.0f);
    furi_hal_subghz_mock_set_rssi_for_band_visit(1, 1, -80.0f);
    furi_hal_subghz_mock_set_rssi_for_band_visit(2, 1, -90.0f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // forces immediate first fast sweep

    wait_for_fast_sweep_count_at_least(1);
    wait_for_snapshot_band(em, 0, -70.0f);

    float rssi[EM_SCAN_NUM_FREQS];
    em_scan_sampler_get_snapshot(em, rssi);
    printf("  rssi[0]=%.1f rssi[1]=%.1f rssi[2]=%.1f\n", (double)rssi[0], (double)rssi[1], (double)rssi[2]);
    assert(fabs((double)rssi[0] - (-70.0)) < 1e-6);
    assert(fabs((double)rssi[1] - (-80.0)) < 1e-6);
    assert(fabs((double)rssi[2] - (-90.0)) < 1e-6);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_rssi_fast_sweep_updates(void) {
    printf("Running test_rf_rssi_fast_sweep_updates...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    
    // Visit 1 values
    furi_hal_subghz_mock_set_rssi_for_band_visit(0, 1, -70.0f);
    // Visit 2 values
    furi_hal_subghz_mock_set_rssi_for_band_visit(0, 2, -65.0f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // sweep 1 (visit 1)

    wait_for_fast_sweep_count_at_least(1);
    wait_for_snapshot_band(em, 0, -70.0f);
    float rssi[EM_SCAN_NUM_FREQS];
    em_scan_sampler_get_snapshot(em, rssi);
    assert(fabs((double)rssi[0] - (-70.0)) < 1e-6);

    // Advance clock to trigger sweep 2 (visit 2)
    furi_test_advance_tick(100);
    wait_for_fast_sweep_count_at_least(2);
    wait_for_snapshot_band(em, 0, -65.0f);

    em_scan_sampler_get_snapshot(em, rssi);
    printf("  rssi[0]=%.1f (expect -65.0)\n", (double)rssi[0]);
    assert(fabs((double)rssi[0] - (-65.0)) < 1e-6);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

// GSR autoranging/disconnect logic and the RF band scan share one worker
// loop and one thread, but deliberately NOT one mutex: `mutex` guards
// ADC state, `rf_mutex` guards only the RF snapshot, so an RF SPI stall
// can never block ADC sampling. Neither must perturb the other. Runs the
// existing I2C-failure disconnect scenario (test_disconnect_on_i2c_failure)
// with RF concurrently enabled, and checks RF readings stay within a
// physically sane dBm range throughout — i.e. sharing a thread (not a
// lock) isn't corrupting either side's state.
static void test_gsr_and_rf_worker_independence(void) {
    printf("Running test_gsr_and_rf_worker_independence...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-91.5f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true);
    wait_for_more_reads(200);
    assert(gsr_sensor_is_connected(gsr) == true);

    float rssi[EM_SCAN_NUM_FREQS];
    em_scan_sampler_get_snapshot(em, rssi);
    for(int i = 0; i < EM_SCAN_NUM_FREQS; i++) {
        assert(rssi[i] >= -127.0f && rssi[i] <= 0.0f);
    }

    // Same I2C-failure scenario as test_disconnect_on_i2c_failure, but now
    // with the RF half of the loop actively running concurrently.
    furi_hal_i2c_mock_set_read_fail(true);
    wait_for_more_reads(60); // >= 50 consecutive failures trips the worker's own check
    printf("  connected=%d after I2C failure with RF concurrently enabled (expect 0)\n",
           gsr_sensor_is_connected(gsr));
    assert(gsr_sensor_is_connected(gsr) == false);

    // RF must have kept running throughout, unaffected by the I2C failure.
    em_scan_sampler_get_snapshot(em, rssi);
    printf("  rssi[0]=%.1f after I2C failure (still sane range)\n", (double)rssi[0]);
    for(int i = 0; i < EM_SCAN_NUM_FREQS; i++) {
        assert(rssi[i] >= -127.0f && rssi[i] <= 0.0f);
    }

    assert(furi_hal_subghz_mock_get_rssi_call_count() > 0);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

// ─────────────────────────────────────────────────────────────────────────
// Mutex-behaviour tests — directly exercise the property that the radio
// sampler's own mutex and the GSR sensor's mutex being separate exists for,
// using an artificially slow mocked sweep standing in for the real,
// unbounded busy-wait in the Flipper firmware's furi_hal_spi_bus_end_txrx()
// (it ignores its timeout). If the radio's SPI section ran under the GSR
// mutex, the first test below would measure ~150 ms, not <20 ms.
// ─────────────────────────────────────────────────────────────────────────

static void test_rf_snapshot_read_not_blocked_by_slow_spi_call(void) {
    printf("Running test_rf_snapshot_read_not_blocked_by_slow_spi_call...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);
    em_scan_rf_mock_set_fast_sweep_delay_ms(150); // stand-in for a stuck SPI transaction

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // forces an immediate first (slow) sample
    wait_for_fast_sweep_call_in_progress();

    float rssi[EM_SCAN_NUM_FREQS];
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    em_scan_sampler_get_snapshot(em, rssi);
    clock_gettime(CLOCK_MONOTONIC, &t1);
    double ms = elapsed_ms(t0, t1);
    printf("  get_rf_snapshot() took %.2fms while a 150ms SPI call was in flight (must be fast)\n", ms);
    assert(ms < 20.0);

    // Let the slow call actually finish before tearing down, so free()'s
    // own disable path isn't the thing waiting it out.
    int waited_us = 0;
    while(em_scan_rf_mock_fast_sweep_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) { fprintf(stderr, "TIMEOUT\n"); assert(false); }
    }
    em_scan_rf_mock_set_fast_sweep_delay_ms(0);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_gsr_path_not_blocked_by_slow_rf_spi_call(void) {
    printf("Running test_gsr_path_not_blocked_by_slow_rf_spi_call...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);
    em_scan_rf_mock_set_fast_sweep_delay_ms(150);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true);
    wait_for_fast_sweep_call_in_progress();

    // gsr->mutex (ADC path) is a completely separate mutex from rf_mutex —
    // gsr_sensor_tick()/get_raw() must stay fast regardless of the RF
    // section's SPI call, since neither ever touches rf_mutex.
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    gsr_sensor_tick(gsr);
    float raw = gsr_sensor_get_raw(gsr);
    clock_gettime(CLOCK_MONOTONIC, &t1);
    double ms = elapsed_ms(t0, t1);
    printf("  tick()+get_raw() took %.2fms while a 150ms RF SPI call was in flight (raw=%.1f)\n",
           ms, (double)raw);
    assert(ms < 20.0);

    int waited_us = 0;
    while(em_scan_rf_mock_fast_sweep_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) { fprintf(stderr, "TIMEOUT\n"); assert(false); }
    }
    em_scan_rf_mock_set_fast_sweep_delay_ms(0);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

// A plain rf_enabled check followed by setting rf_spi_busy is a TOCTOU gap
// (the worker could read rf_enabled==true, get preempted, and the disable path
// could see rf_spi_busy==false and proceed in exactly that window). So the
// worker's decide-and-mark step shares rf_mutex with disable's rendezvous.
// This test proves the actual observable guarantee: by the time
// em_scan_sampler_set_enabled(em, false) returns, the in-flight SPI call it
// raced against has already finished — deinit() never overlaps it.
static void test_rf_disable_waits_for_inflight_spi_call_before_deinit(void) {
    printf("Running test_rf_disable_waits_for_inflight_spi_call_before_deinit...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);
    em_scan_rf_mock_set_fast_sweep_delay_ms(10); // comfortably under the 100ms disable-wait bound

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // forces an immediate first (10ms) sample
    wait_for_fast_sweep_call_in_progress();

    em_scan_sampler_set_enabled(em, false); // races the in-flight call on purpose

    printf("  rssi_call_in_progress=%d immediately after set_rf_enabled(false) returns (expect 0)\n",
           furi_hal_subghz_mock_rssi_call_in_progress());
    assert(!furi_hal_subghz_mock_rssi_call_in_progress());
    assert(em_scan_rf_mock_deinit_count() == 1);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

// Advances the fake tick past the disable-wait timeout from another thread,
// since set_rf_enabled(false) blocks the test thread while it polls.
static void* advance_tick_past_disable_timeout(void* arg) {
    (void)arg;
    usleep(20000);
    furi_test_advance_tick(200); // > RF_DISABLE_SPI_WAIT_TIMEOUT_MS
    return NULL;
}

// If the worker is still inside its SPI sweep when the disable-wait times
// out, the radio deinit must be skipped (not run under the live sweep) and
// then done by em_scan_sampler_free() once the GSR worker has been joined.
static void test_rf_disable_timeout_defers_deinit_to_free(void) {
    printf("Running test_rf_disable_timeout_defers_deinit_to_free...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);
    em_scan_rf_mock_set_fast_sweep_delay_ms(300); // a sweep that outlasts the timeout

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true);
    wait_for_fast_sweep_call_in_progress();

    pthread_t ticker;
    assert(pthread_create(&ticker, NULL, advance_tick_past_disable_timeout, NULL) == 0);
    em_scan_sampler_set_enabled(em, false); // times out with the sweep still running
    pthread_join(ticker, NULL);

    printf("  sweep_in_progress=%d deinit_count=%d after timed-out disable (expect 1/0)\n",
           em_scan_rf_mock_fast_sweep_call_in_progress(), em_scan_rf_mock_deinit_count());
    assert(em_scan_rf_mock_fast_sweep_call_in_progress());
    assert(em_scan_rf_mock_deinit_count() == 0);

    gsr_sensor_free(gsr); // joins the worker; the sweep has finished by now
    assert(em_scan_rf_mock_deinit_count() == 0); // still deferred
    em_scan_sampler_free(em); // does the deferred deinit
    em_scan_rf_mock_set_fast_sweep_delay_ms(0);
    printf("  deinit_count=%d after free (expect 1)\n", em_scan_rf_mock_deinit_count());
    assert(em_scan_rf_mock_deinit_count() == 1);
    printf("  -> Pass\n");
}

// ─────────────────────────────────────────────────────────────────────────
// Per-call stall attribution tests — exercise the
// i2c_peak_ms/rf_rssi_peak_ms/rf_retune_peak_ms columns, which say directly
// which of the worker thread's three candidate blocking calls caused a given
// tick_dt_ms stall (see research/archive/gps_rf_mutex_status.md). Each test
// injects a real delay into exactly ONE underlying mock call (same
// furi_hal_*_mock_set_*_delay_ms() technique as the mutex-behavior tests
// above), advances the fake clock by the SAME amount while that one call is
// confirmed in flight (via its wait_for_*_call_in_progress() helper — see
// those functions' comments for why this is safe and precise even though
// gsr_sensor.c's worker measures duration with furi_get_tick(), which does
// not advance on its own here), then asserts not just that the right column
// caught it but that the OTHER TWO stayed at 0 — proving these columns can
// tell the three causes apart, not just detect that something happened. RF is
// enabled with real (undelayed) traffic in all three, so "the untouched
// columns stay 0" is checked against genuine concurrent activity, not against
// RF simply never having run.
// ─────────────────────────────────────────────────────────────────────────

static void test_i2c_peak_ms_detects_slow_i2c_call(void) {
    printf("Running test_i2c_peak_ms_detects_slow_i2c_call...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // real, undelayed RF traffic alongside the I2C stall

    // Only NOW arm the I2C delay — gsr_sensor_alloc()'s own probe read (not
    // measured by i2c_peak_ms; that's worker-thread-only instrumentation)
    // already happened above, and this way the delay lands on an ordinary
    // worker-loop read, the common case (see i2c_peak_ms's struct comment
    // for why the rarer PGA-write path shares this same column instead of
    // needing its own test).
    furi_hal_i2c_mock_set_delay_ms(150); // stand-in for a stuck ADS1115 transaction
    wait_for_i2c_call_in_progress();
    furi_test_advance_tick(150); // simulate 150ms of device time elapsing during the stall

    // Unlike the RF RSSI poll (paced by RF_SAMPLE_INTERVAL_MS, so it won't
    // fire again while the fake tick sits still), the I2C read path runs
    // on every worker-loop iteration unconditionally — with the delay left
    // armed, the worker would immediately re-enter another 150ms-delayed
    // call the instant this one returns, and polling could easily miss
    // the vanishingly narrow false-in-between window, hanging until the
    // timeout below despite nothing being wrong. Reset the delay now: the
    // ALREADY-in-flight call already captured 150 into its own local
    // before this write (see furi_hal_i2c_read_mem's delay_ms local), so
    // it still sleeps out its committed duration — only calls that
    // haven't started yet are affected, closing the race.
    furi_hal_i2c_mock_set_delay_ms(0);

    int waited_us = 0;
    while(furi_hal_i2c_mock_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) { fprintf(stderr, "TIMEOUT\n"); assert(false); }
    }
    // See wait_for_peak_ms_at_least's doc comment — call_in_progress going
    // false above proves the mock returned, not that the worker has
    // finished publishing the measured duration into i2c_peak_ms yet.
    wait_for_peak_ms_at_least(gsr_sensor_get_i2c_peak_ms, gsr, 150);

    printf("  i2c_peak_ms=%u rf_rssi_peak_ms=%u rf_retune_peak_ms=%u (expect 150/0/0)\n",
           (unsigned)gsr_sensor_get_i2c_peak_ms(gsr),
           (unsigned)em_scan_sampler_get_rssi_peak_ms(em),
           (unsigned)em_scan_sampler_get_retune_peak_ms(em));
    assert(gsr_sensor_get_i2c_peak_ms(gsr) == 150);
    assert(em_scan_sampler_get_rssi_peak_ms(em) == 0);
    assert(em_scan_sampler_get_retune_peak_ms(em) == 0);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

static void test_rf_rssi_peak_ms_detects_slow_rssi_call(void) {
    printf("Running test_rf_rssi_peak_ms_detects_slow_rssi_call...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);
    em_scan_rf_mock_set_fast_sweep_delay_ms(150); // stand-in for a stuck SPI fast sweep

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // forces an immediate first (slow) sweep
    wait_for_fast_sweep_call_in_progress();
    furi_test_advance_tick(150); // simulate 150ms of device time elapsing during the sweep

    int waited_us = 0;
    while(em_scan_rf_mock_fast_sweep_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) { fprintf(stderr, "TIMEOUT\n"); assert(false); }
    }
    em_scan_rf_mock_set_fast_sweep_delay_ms(0);
    wait_for_em_peak_ms_at_least(em_scan_sampler_get_rssi_peak_ms, em, 150);

    printf("  rf_rssi_peak_ms=%u i2c_peak_ms=%u rf_retune_peak_ms=%u (expect 150/0/0)\n",
           (unsigned)em_scan_sampler_get_rssi_peak_ms(em),
           (unsigned)gsr_sensor_get_i2c_peak_ms(gsr),
           (unsigned)em_scan_sampler_get_retune_peak_ms(em));
    assert(em_scan_sampler_get_rssi_peak_ms(em) == 150);
    assert(gsr_sensor_get_i2c_peak_ms(gsr) == 0);
    assert(em_scan_sampler_get_retune_peak_ms(em) == 0);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

// Retune and RSSI read are one call, em_scan_rf_fast_sweep_snapshot(), so the
// worker can't time them apart from outside. The call reports its own internal
// retune sub-step timing back via an out-param, and rf_retune_peak_ms is that.
static void test_rf_retune_peak_ms_detects_slow_retune_step(void) {
    printf("Running test_rf_retune_peak_ms_detects_slow_retune_step...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);
    em_scan_rf_mock_set_retune_delay_ms(150); // stand-in for a stuck per-band retune

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);
    em_scan_sampler_set_enabled(em, true); // forces an immediate first (slow-retune) sweep
    wait_for_retune_call_in_progress();
    furi_test_advance_tick(150); // simulate 150ms of device time elapsing during the retune

    int waited_us = 0;
    while(em_scan_rf_mock_retune_call_in_progress()) {
        usleep(200);
        waited_us += 200;
        if(waited_us > 5000000) { fprintf(stderr, "TIMEOUT\n"); assert(false); }
    }
    em_scan_rf_mock_set_retune_delay_ms(0);
    wait_for_em_peak_ms_at_least(em_scan_sampler_get_retune_peak_ms, em, 150);

    printf("  rf_retune_peak_ms=%u rf_rssi_peak_ms=%u i2c_peak_ms=%u (expect 150/>=150/0)\n",
           (unsigned)em_scan_sampler_get_retune_peak_ms(em),
           (unsigned)em_scan_sampler_get_rssi_peak_ms(em),
           (unsigned)gsr_sensor_get_i2c_peak_ms(gsr));
    assert(em_scan_sampler_get_retune_peak_ms(em) == 150);
    // Unlike i2c_peak_ms (a fully separate call, unaffected here), a slow
    // retune also shows up in rf_rssi_peak_ms — that column is timed around
    // the WHOLE fast-sweep call (retune + settle + RSSI read), which
    // necessarily includes the slow retune. See the rssi_peak_ms/
    // retune_peak_ms struct comments in em_scan_sampler.c.
    assert(em_scan_sampler_get_rssi_peak_ms(em) >= 150);
    assert(gsr_sensor_get_i2c_peak_ms(gsr) == 0);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

// Stress test for the gap between the worker's two steps, "read rf_enabled,
// then set rf_spi_busy": without sharing rf_mutex across both, the disable
// path could land in the narrow window between them. That window is a handful
// of instructions wide — the three tests above all wait for
// rssi_call_in_progress first, which means rf_spi_busy is already true by
// the time they act, so none of them actually land inside that window;
// they'd pass identically without the rf_mutex rendezvous. This test doesn't
// try to land in the window deterministically either (there's no test hook
// for that without adding production-code instrumentation) — instead it
// rapidly cycles enable/ disable many times, each restarting the worker's
// decide-and-mark step at an arbitrary point in its own scheduling, to
// maximize how many distinct interleavings actually get exercised across the
// run. The functional assertions below are a sanity check, not the main point
// — the real coverage is running this under ThreadSanitizer (see
// run_tests.sh's TSAN pass), which flags the underlying unsynchronized access
// directly if the race is ever actually hit, independent of whether any
// particular run's assertions happen to still pass.
static void test_rf_enable_disable_stress_no_race(void) {
    printf("Running test_rf_enable_disable_stress_no_race...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();
    furi_hal_subghz_mock_set_rssi(-95.0f);

    EmScanSampler* em = em_scan_sampler_alloc();
    GsrSensor* gsr = gsr_sensor_alloc(em_scan_sampler_poll, em);
    assert(gsr != NULL);

    // Deliberately no delay between enable and disable: a sleep here would
    // likely give the worker enough time to complete a full decide/sample/
    // clear cycle before disable ever runs, missing the narrow window
    // entirely. Racing them back-to-back, 200 times, relies on ordinary
    // thread-creation and scheduling jitter alone to land in a different
    // phase of the worker's loop each time.
    const int cycles = 200;
    for(int i = 0; i < cycles; i++) {
        em_scan_sampler_set_enabled(em, true);
        em_scan_sampler_set_enabled(em, false);
    }

    printf("  completed %d enable/disable cycles: init=%d deinit=%d (expect both == %d)\n",
           cycles, em_scan_rf_mock_init_count(), em_scan_rf_mock_deinit_count(), cycles);
    assert(em_scan_rf_mock_init_count() == cycles);
    assert(em_scan_rf_mock_deinit_count() == cycles);

    gsr_sensor_free(gsr);
    em_scan_sampler_free(em);
    printf("  -> Pass\n");
}

struct TeardownTestContext {
    pthread_mutex_t mock_app_mutex;
    GsrSensor* volatile shared_gsr;
    EmScanSampler* volatile shared_em;
    _Atomic bool gui_thread_running;
};

static void* mock_gui_thread_fn(void* arg) {
    struct TeardownTestContext* ctx = (struct TeardownTestContext*)arg;
    float rf_rssi[EM_SCAN_NUM_FREQS];

    while(ctx->gui_thread_running) {
        pthread_mutex_lock(&ctx->mock_app_mutex);
        GsrSensor* g = ctx->shared_gsr;
        EmScanSampler* e = ctx->shared_em;
        if(g) {
            // Simulate render callback accesses
            if(e) em_scan_sampler_get_snapshot(e, rf_rssi);
            if(gsr_sensor_available(g)) {
                volatile uint8_t pga = gsr_sensor_get_pga_index(g);
                volatile int32_t mean = gsr_sensor_get_mean_count(g);
                (void)pga; (void)mean;
            }
        }
        pthread_mutex_unlock(&ctx->mock_app_mutex);
        usleep(10); // yield
    }
    return NULL;
}

// session_deinit releases the lock early: it nulls s->gsr under app->mutex,
// releases it, then runs gsr_sensor_free(). Concurrently, the mock GUI thread
// tries to access shared_gsr under the same mutex. This test proves that the
// GUI thread sees NULL and avoids use-after-free, while never being blocked
// by the slow thread-join of gsr_sensor_free() since the lock was released
// early.
static void test_session_deinit_early_release_gui_safety(void) {
    printf("Running test_session_deinit_early_release_gui_safety...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_subghz_mock_reset();
    em_scan_rf_mock_reset();

    struct TeardownTestContext ctx;
    pthread_mutex_init(&ctx.mock_app_mutex, NULL);
    ctx.shared_em = em_scan_sampler_alloc();
    ctx.shared_gsr = gsr_sensor_alloc(em_scan_sampler_poll, ctx.shared_em);
    assert(ctx.shared_gsr != NULL);
    em_scan_sampler_set_enabled(ctx.shared_em, true);

    ctx.gui_thread_running = true;
    pthread_t gui_thread;
    int rc = pthread_create(&gui_thread, NULL, mock_gui_thread_fn, &ctx);
    assert(rc == 0);

    // Let the GUI thread run and access the active sensor
    usleep(5000);

    // Simulate session_deinit early-release pattern:
    pthread_mutex_lock(&ctx.mock_app_mutex);
    GsrSensor* local_gsr = ctx.shared_gsr;
    EmScanSampler* local_em = ctx.shared_em;
    ctx.shared_gsr = NULL;
    ctx.shared_em = NULL;
    pthread_mutex_unlock(&ctx.mock_app_mutex);

    // Free outside the lock (the slow join/deinit happens here), GSR first —
    // same order as the session teardown (flipper/biomap_session_flipper.c).
    if(local_gsr) {
        gsr_sensor_free(local_gsr);
    }
    if(local_em) {
        em_scan_sampler_free(local_em);
    }

    // Stop the mock GUI thread
    ctx.gui_thread_running = false;
    pthread_join(gui_thread, NULL);
    pthread_mutex_destroy(&ctx.mock_app_mutex);

    printf("  -> Pass\n");
}

// ── 0.5 V bias check (AIN1 against ground) ──────────────────────────────────────────
// Independent of gsr_tia_counts_to_ns_at_bias(): straight from the circuit,
//   V_diff = V_bias × 47k / (R_skin + 9.4k)  →  G = V_diff / (V_bias × 47k − 9.4k × V_diff)
// with normalised counts at 7.8125 µV each.
static float expected_ns_for_bias(float counts, float v_bias) {
    float v_diff = counts * 7.8125e-6f;
    return v_diff * 1e9f / (v_bias * 47000.0f - 9400.0f * v_diff);
}

// Bias counts on the bias check's ±1.024 V range (31.25 µV each).
#define BIAS_COUNTS(v) ((int16_t)((v) / 31.25e-6f + 0.5f))

// alloc() measures the bias before the worker starts, and tick() uses it:
// a 2 % low bias (0.49 V) must not be read as 2 % lower skin conductance.
static void test_bias_measured_at_alloc_is_applied(void) {
    printf("Running test_bias_measured_at_alloc_is_applied...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL && gsr_sensor_available(gsr));
    float vb = gsr_sensor_get_bias_volts(gsr);
    printf("  bias = %.4f V (expect 0.4900)\n", (double)vb);
    assert(fabsf(vb - 0.49f) < 0.0001f);
    // alloc() must leave the multiplexer on the skin input (MUX bits 000)
    assert(((furi_hal_i2c_mock_last_config_msb() >> 4) & 0x7u) == 0);

    wait_for_more_reads(200);
    gsr_sensor_tick(gsr);

    float norm = 10000.0f * ADS_PGA_DEFAULT_NORM;
    float expected = expected_ns_for_bias(norm, 0.49f);
    float nominal  = expected_ns_for_bias(norm, 0.50f);
    float actual = gsr_sensor_get_raw(gsr);
    float sample = gsr_sensor_get_raw_sample_ns(gsr);
    printf("  expected=%.1f actual=%.1f sample=%.1f (nominal-bias answer would be %.1f)\n",
           (double)expected, (double)actual, (double)sample, (double)nominal);
    assert(fabsf(actual - expected) < 1.0f);
    assert(fabsf(sample - expected) < 1.0f);
    assert(fabsf(actual - nominal) > 0.015f * nominal); // the correction really moved it

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// An implausible bias (0 V, negative, or anything outside 0.45–0.55 V) is
// not used: the nominal 0.5 V is, and the accessor says 0. What was read is
// still reported, as the health check.
static void test_bias_out_of_range_is_ignored(void) {
    printf("Running test_bias_out_of_range_is_ignored...\n");
    const int16_t bad[] = { 0, BIAS_COUNTS(0.40f), BIAS_COUNTS(0.60f), -16000 };
    for(size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
        furi_hal_i2c_mock_reset();
        furi_hal_i2c_mock_set_raw16(10000);
        furi_hal_i2c_mock_set_bias_raw16(bad[i]);

        GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
        assert(gsr != NULL);
        assert(gsr_sensor_get_bias_volts(gsr) == 0.0f);
        assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - bad[i] * 31.25e-6f) < 0.0001f);

        wait_for_more_reads(200);
        gsr_sensor_tick(gsr);
        float expected = expected_ns_for_bias(10000.0f * ADS_PGA_DEFAULT_NORM, 0.5f);
        float actual = gsr_sensor_get_raw(gsr);
        printf("  bias raw=%d: actual=%.1f expected(0.5 V)=%.1f\n", bad[i], (double)actual, (double)expected);
        assert(fabsf(actual - expected) < 1.0f);
        gsr_sensor_free(gsr);
    }
    printf("  -> Pass\n");
}

// The bias is the mean of 16 reads, so one read caught in a supply dip only
// nudges it. Here the first of alloc()'s reads is 0.34 V, the rest 0.50 V:
// the mean, 0.49 V, is used. Taken from one read the 0.34 V would have been
// rejected outright (or, for a milder dip, frozen into the whole file).
static void test_bias_is_averaged_over_reads(void) {
    printf("Running test_bias_is_averaged_over_reads...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.50f));
    furi_hal_i2c_mock_set_bias_dip(BIAS_COUNTS(0.34f), 1);

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    float expected = (BIAS_COUNTS(0.34f) + 15.0f * BIAS_COUNTS(0.50f)) / 16.0f * 31.25e-6f;
    printf("  bias = %.5f V (expect %.5f, the mean of 16)\n",
           (double)gsr_sensor_get_bias_volts(gsr), (double)expected);
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - expected) < 0.00001f);
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - expected) < 0.00001f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Waits (advancing the fake clock) until the requested check has finished.
static void wait_for_bias_check(GsrSensor* gsr, uint32_t ticket) {
    int waited_us = 0;
    while(!gsr_sensor_bias_check_done(gsr, ticket)) {
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        if(waited_us > 5000000) {
            fprintf(stderr, "TIMEOUT: bias check never finished\n");
            assert(false);
        }
    }
}

// Without a request the worker never leaves the skin input, however long it
// runs: the bias must not change in the middle of a recording.
static void test_bias_not_checked_without_request(void) {
    printf("Running test_bias_not_checked_without_request...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.50f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f)); // the supply sags
    int writes_before = furi_hal_i2c_mock_write_count();
    for(int i = 0; i < 10; i++) {
        furi_test_advance_tick(30000); // 5 minutes in all
        wait_for_more_reads(100);
    }
    printf("  config writes in 5 min: %d (expect 0), bias %.4f V (expect 0.5000)\n",
           furi_hal_i2c_mock_write_count() - writes_before,
           (double)gsr_sensor_get_bias_volts(gsr));
    assert(furi_hal_i2c_mock_write_count() == writes_before);
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.50f) < 0.0001f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// A requested check (as at recording start) picks up a drifted bias, reports
// it, puts the skin input back — and no bias conversion lands in the skin
// ring buffer: with the skin input fixed at 10000 counts every buffered
// sample is 80000, so the mean of the window holding the check must be
// exactly that (a leaked bias conversion would pull it towards 16000 × 8).
static void test_bias_check_on_request(void) {
    printf("Running test_bias_check_on_request...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.50f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f));
    uint32_t ticket = gsr_sensor_request_bias_check(gsr);
    wait_for_bias_check(gsr, ticket);
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - 0.49f) < 0.0001f);
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.49f) < 0.0001f);

    // Straight away, while anything read during the check is still among
    // the ring buffer's newest entries (it holds only 128, and the worker
    // refills it fast): no bias conversion may be there.
    gsr_sensor_tick(gsr);
    int32_t mean_at_check = gsr_sensor_get_mean_count(gsr);
    printf("  mean count over the check = %d (expect exactly 80000)\n", mean_at_check);
    assert(mean_at_check == 80000);

    // Then the skin input is back and reads with the new bias.
    int waited_us = 0;
    while(((furi_hal_i2c_mock_last_config_msb() >> 4) & 0x7u) != 0) {
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        assert(waited_us < 5000000);
    }
    furi_test_advance_tick(10); // past the skin settle gate
    wait_for_more_reads_ex(300, false);
    gsr_sensor_tick(gsr);
    int32_t mean = gsr_sensor_get_mean_count(gsr);
    float expected = expected_ns_for_bias(80000.0f, 0.49f);
    float actual = gsr_sensor_get_raw(gsr);
    printf("  bias=%.4f V mean count=%d (expect exactly 80000) nS=%.1f (expect %.1f)\n",
           (double)gsr_sensor_get_bias_volts(gsr), mean, (double)actual, (double)expected);
    assert(mean == 80000);
    assert(fabsf(actual - expected) < 1.0f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// A requested check that reads out of range reports what it read, but keeps
// using the last good value.
static void test_bias_check_out_of_range_keeps_last_good(void) {
    printf("Running test_bias_check_out_of_range_keeps_last_good...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.40f)); // a loose wire, say
    uint32_t ticket = gsr_sensor_request_bias_check(gsr);
    wait_for_bias_check(gsr, ticket);
    printf("  measured %.4f V (expect 0.4000), used %.4f V (expect 0.4900)\n",
           (double)gsr_sensor_get_bias_measured_volts(gsr), (double)gsr_sensor_get_bias_volts(gsr));
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - 0.40f) < 0.0001f);
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.49f) < 0.0001f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// A check cancelled while in progress (recording start gave up waiting)
// still puts the skin input back, but changes nothing else: it can't change
// the bias after the recording has begun.
static void test_bias_check_cancelled_changes_nothing(void) {
    printf("Running test_bias_check_cancelled_changes_nothing...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.50f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);
    furi_test_advance_tick(10); // clear of any settle window

    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f));
    uint32_t ticket = gsr_sensor_request_bias_check(gsr);
    // Clock held: the worker switches to the bias input and then sits in
    // its settle window. Cancel there.
    int waited_us = 0;
    while(((furi_hal_i2c_mock_last_config_msb() >> 4) & 0x7u) != 0x5u) {
        usleep(200);
        waited_us += 200;
        assert(waited_us < 5000000);
    }
    gsr_sensor_cancel_bias_check(gsr);

    // Let it finish: skin input back, nothing recorded.
    waited_us = 0;
    while(((furi_hal_i2c_mock_last_config_msb() >> 4) & 0x7u) != 0) {
        usleep(200);
        waited_us += 200;
        furi_test_advance_tick(1);
        assert(waited_us < 5000000);
    }
    printf("  used %.4f V measured %.4f V (expect both 0.5000), done=%d (expect 0)\n",
           (double)gsr_sensor_get_bias_volts(gsr), (double)gsr_sensor_get_bias_measured_volts(gsr),
           gsr_sensor_bias_check_done(gsr, ticket));
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.50f) < 0.0001f);
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - 0.50f) < 0.0001f);
    assert(!gsr_sensor_bias_check_done(gsr, ticket));

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// Moves the fake clock on in the background, 1 ms every 100 µs, so
// gsr_sensor_run_bias_check()'s blocking wait (and the worker's settle
// window) see time pass, as on the device.
static _Atomic bool g_ticker_running = false;
static void* ticker_thread(void* arg) {
    (void)arg;
    while(atomic_load(&g_ticker_running)) {
        usleep(100);
        furi_test_advance_tick(1);
    }
    return NULL;
}
static pthread_t start_ticker(void) {
    pthread_t t;
    atomic_store(&g_ticker_running, true);
    pthread_create(&t, NULL, ticker_thread, NULL);
    return t;
}
static void stop_ticker(pthread_t t) {
    atomic_store(&g_ticker_running, false);
    pthread_join(t, NULL);
}

// The blocking form used at recording start, by the calibration wizard and
// on a Live Stream connect: it finishes well inside the timeout and the new
// reading is in use when it returns.
static void test_run_bias_check_finishes(void) {
    printf("Running test_run_bias_check_finishes...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.50f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f));
    pthread_t t = start_ticker();
    bool done = gsr_sensor_run_bias_check(gsr, GSR_BIAS_CHECK_TIMEOUT_MS);
    stop_ticker(t);
    printf("  done=%d measured %.4f V used %.4f V (expect 1, 0.4900, 0.4900)\n", done,
           (double)gsr_sensor_get_bias_measured_volts(gsr), (double)gsr_sensor_get_bias_volts(gsr));
    assert(done);
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - 0.49f) < 0.0001f);
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.49f) < 0.0001f);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

// With the sensor lost the check can't start: the call gives up after the
// timeout, reports "not done", and leaves the bias alone. When the sensor
// comes back the withdrawn request must not run late (that would change the
// bias mid-recording).
static void test_run_bias_check_times_out(void) {
    printf("Running test_run_bias_check_times_out...\n");
    furi_hal_i2c_mock_reset();
    furi_hal_i2c_mock_set_raw16(10000);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.50f));

    GsrSensor* gsr = gsr_sensor_alloc(NULL, NULL);
    assert(gsr != NULL);
    wait_for_more_reads(200);

    furi_hal_i2c_mock_set_read_fail(true);
    wait_until_available(gsr, false);
    furi_hal_i2c_mock_set_bias_raw16(BIAS_COUNTS(0.49f));

    pthread_t t = start_ticker();
    uint32_t start = furi_get_tick();
    bool done = gsr_sensor_run_bias_check(gsr, GSR_BIAS_CHECK_TIMEOUT_MS);
    uint32_t waited = furi_get_tick() - start;
    printf("  done=%d after %lu ms (expect 0, ~%d)\n", done, (unsigned long)waited,
           GSR_BIAS_CHECK_TIMEOUT_MS);
    assert(!done);
    assert(waited >= GSR_BIAS_CHECK_TIMEOUT_MS);

    furi_hal_i2c_mock_set_read_fail(false);
    wait_until_available(gsr, true);
    wait_for_more_reads(300);
    stop_ticker(t);
    printf("  after recovery: used %.4f V (expect 0.5000), MUX %u (expect 0)\n",
           (double)gsr_sensor_get_bias_volts(gsr),
           (unsigned)((furi_hal_i2c_mock_last_config_msb() >> 4) & 0x7u));
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.50f) < 0.0001f);
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - 0.50f) < 0.0001f);
    assert(((furi_hal_i2c_mock_last_config_msb() >> 4) & 0x7u) == 0);

    gsr_sensor_free(gsr);
    printf("  -> Pass\n");
}

typedef struct {
    uint32_t now_ms;
    bool     fail_next_skin_write;
    bool     tick_during_pga2_write;
    bool     did_tick_during_write;
    uint8_t  last_cfg_msb;
    int      skin_writes;
    int      bias_writes;
    int16_t  skin_code;
    GsrSensor* gsr;
} FakeGsrPlat;

static void fake_gsr_lock(void* ctx) { (void)ctx; }
static void fake_gsr_unlock(void* ctx) { (void)ctx; }
static uint32_t fake_gsr_now(void* ctx) { return ((FakeGsrPlat*)ctx)->now_ms; }
static void fake_gsr_delay(void* ctx, uint32_t ms) { ((FakeGsrPlat*)ctx)->now_ms += ms; }
static bool fake_gsr_read(void* ctx, uint8_t addr, uint8_t reg, uint8_t* data,
                          size_t len, uint32_t timeout_ms) {
    (void)addr; (void)reg; (void)timeout_ms;
    FakeGsrPlat* p = ctx;
    if(len == 1) {
        data[0] = 0;
        return true;
    }
    int16_t code = ((p->last_cfg_msb >> 4) & 0x7u) == 5 ? 16000 : p->skin_code;
    data[0] = (uint8_t)((code >> 8) & 0xFF);
    data[1] = (uint8_t)(code & 0xFF);
    return true;
}
static bool fake_gsr_write(void* ctx, uint8_t addr, uint8_t reg, const uint8_t* data,
                           size_t len, uint32_t timeout_ms) {
    (void)addr; (void)reg; (void)len; (void)timeout_ms;
    FakeGsrPlat* p = ctx;
    uint8_t msb = data[0];
    bool is_bias = ((msb >> 4) & 0x7u) == 5;
    if(is_bias) {
        p->bias_writes++;
        p->last_cfg_msb = msb;
        return true;
    }
    if(p->fail_next_skin_write) {
        p->fail_next_skin_write = false;
        return false;
    }
    if(p->tick_during_pga2_write && msb == 0x84u && !p->did_tick_during_write) {
        p->did_tick_during_write = true;
        gsr_sensor_tick(p->gsr);  // sees saturating code -> queues PGA 1 while PGA 2 write runs
    }
    p->skin_writes++;
    p->last_cfg_msb = msb;
    return true;
}

// ── A pretend ADS1115 that can lose power ────────────────────────────────
// Like the chip: it powers up in single-shot mode (config 8583h) with its
// conversion register at 0, which stays 0 until continuous mode is written.
typedef struct {
    uint32_t now_ms;
    uint8_t  cfg[2];
    int16_t  bias_code;     // on ±1.024 V
    int32_t  skin_norm;     // in ±0.256 V counts, whatever the gain
    bool     off;           // no power: doesn't answer
    int      writes;
    int      config_reads;
    bool     config_read_fails;
} FakeAds;

static void ads_power_cut(FakeAds* a) {
    a->cfg[0] = 0x85;
    a->cfg[1] = 0x83;
}
static uint32_t ads_now(void* ctx) { return ((FakeAds*)ctx)->now_ms; }
static void ads_delay(void* ctx, uint32_t ms) { ((FakeAds*)ctx)->now_ms += ms; }
static bool ads_read(void* ctx, uint8_t addr, uint8_t reg, uint8_t* data, size_t len,
                     uint32_t timeout_ms) {
    (void)addr; (void)timeout_ms;
    FakeAds* a = ctx;
    if(a->off) return false;
    if(reg == 0x01) {
        a->config_reads++;
        if(a->config_read_fails) return false;
        // The top bit reads 0 while a conversion is running.
        data[0] = (a->cfg[0] & 1u) ? a->cfg[0] : (uint8_t)(a->cfg[0] & 0x7Fu);
        data[1] = a->cfg[1];
        return true;
    }
    static const int32_t norm[6] = {24, 16, 8, 4, 2, 1};
    int16_t code = 0;
    if(!(a->cfg[0] & 1u)) {
        bool on_bias = ((a->cfg[0] >> 4) & 7u) == 5u;
        code = on_bias ? a->bias_code : (int16_t)(a->skin_norm / norm[(a->cfg[0] >> 1) & 7u]);
    }
    data[0] = (uint8_t)((uint16_t)code >> 8);
    if(len > 1) data[1] = (uint8_t)code;
    return true;
}
static bool ads_write(void* ctx, uint8_t addr, uint8_t reg, const uint8_t* data, size_t len,
                      uint32_t timeout_ms) {
    (void)addr; (void)timeout_ms;
    FakeAds* a = ctx;
    if(a->off) return false;
    assert(reg == 0x01 && len == 2);
    a->cfg[0] = data[0];
    a->cfg[1] = data[1];
    a->writes++;
    return true;
}
static GsrSensor* ads_start(FakeAds* a) {
    ads_power_cut(a);
    GsrPlatform plat = {
        .ctx = a, .lock = fake_gsr_lock, .unlock = fake_gsr_unlock,
        .now_ms = ads_now, .delay_ms = ads_delay, .i2c_read = ads_read, .i2c_write = ads_write,
    };
    return gsr_sensor_create(&plat);
}
// One pass a millisecond, a tick every 100 ms.
static void ads_run(GsrSensor* gsr, FakeAds* a, int ms) {
    for(int i = 0; i < ms; i++) {
        gsr_sensor_worker_pass(gsr);
        a->now_ms++;
        if(a->now_ms % 100 == 0) gsr_sensor_tick(gsr);
    }
}

// A power break too short to count as "sensor lost", at the highest gain,
// where no gain change would rewrite the settings: the reading must come
// back, and none of the zeros may reach the average.
static void test_short_power_cut_is_noticed(void) {
    printf("Running test_short_power_cut_is_noticed...\n");
    static const int cut_ms[] = {0, 3, 20, 45};
    for(size_t i = 0; i < sizeof(cut_ms) / sizeof(cut_ms[0]); i++) {
        FakeAds a = {.now_ms = 1, .bias_code = 16000, .skin_norm = 2000};
        GsrSensor* gsr = ads_start(&a);
        ads_run(gsr, &a, 3000);
        assert(gsr_sensor_get_pga_index(gsr) == 5);
        float before = gsr_sensor_get_raw(gsr);
        assert(before > 600.0f);
        assert(a.config_reads == 0);  // normal readings never pay for the check

        ads_power_cut(&a);
        a.off = true;
        ads_run(gsr, &a, cut_ms[i]);
        a.off = false;
        assert(gsr_sensor_available(gsr));  // too short for the failure count
        for(int t = 0; t < 10; t++) {
            ads_run(gsr, &a, 100);
            assert(fabsf(gsr_sensor_get_raw(gsr) - before) < 0.01f);
        }
        printf("  %2d ms cut: %.1f nS before, %.1f nS after, settings %02X %02X\n", cut_ms[i],
               (double)before, (double)gsr_sensor_get_raw(gsr), a.cfg[0], a.cfg[1]);
        assert(a.cfg[0] == 0x8A && a.cfg[1] == 0xE3);
        gsr_sensor_destroy(gsr);
    }
    printf("  -> Pass\n");
}

// The same during a bias check. The bias takes up to about half a second to
// recover after a power break, and until then it can be low yet in range. So the
// check must fail and keep the last good value, not measure again: a low
// value would put every reading of a recording out.
static void test_short_power_cut_during_bias_check(void) {
    printf("Running test_short_power_cut_during_bias_check...\n");
    FakeAds a = {.now_ms = 1, .bias_code = 16000, .skin_norm = 2000};
    GsrSensor* gsr = ads_start(&a);
    ads_run(gsr, &a, 3000);
    float before = gsr_sensor_get_raw(gsr);
    // Asked for but not begun: a power break then doesn't cancel the check.
    ads_power_cut(&a);
    uint32_t ticket = gsr_sensor_request_bias_check(gsr);
    ads_run(gsr, &a, 100);
    assert(gsr_sensor_bias_check_done(gsr, ticket));
    assert(fabsf(gsr_sensor_get_bias_measured_volts(gsr) - 0.5f) < 0.0001f);

    ticket = gsr_sensor_request_bias_check(gsr);
    ads_run(gsr, &a, 19);  // settled, and nearly all 16 reads in
    assert(!gsr_sensor_bias_check_done(gsr, ticket));
    assert(((a.cfg[0] >> 4) & 7u) == 5u);
    ads_power_cut(&a);
    a.bias_code = 14720;  // 0.46 V: still recovering, but in range
    int writes = a.writes;
    ads_run(gsr, &a, 200);
    assert(gsr_sensor_bias_check_done(gsr, ticket));
    assert(isnan(gsr_sensor_get_bias_measured_volts(gsr)));
    assert(fabsf(gsr_sensor_get_bias_volts(gsr) - 0.5f) < 0.0001f);
    assert(a.writes == writes + 1);  // straight back to the skin input
    assert(fabsf(gsr_sensor_get_raw(gsr) - before) < 0.01f);
    assert(a.cfg[0] == 0x8A && a.cfg[1] == 0xE3);
    gsr_sensor_destroy(gsr);
    printf("  -> Pass\n");
}

// A true 0 is a reading like any other: no config writes, and it counts.
static void test_true_zero_is_kept(void) {
    printf("Running test_true_zero_is_kept...\n");
    FakeAds a = {.now_ms = 1, .bias_code = 16000, .skin_norm = 2000};
    GsrSensor* gsr = ads_start(&a);
    ads_run(gsr, &a, 3000);
    int writes = a.writes;
    a.skin_norm = 0;
    ads_run(gsr, &a, 1000);
    assert(a.config_reads > 0);
    assert(a.writes == writes);
    assert(gsr_sensor_get_raw(gsr) == 0.0f);

    // If the settings can't be read, the 0 isn't trusted, but nothing is
    // rewritten either.
    a.skin_norm = 2000;
    ads_run(gsr, &a, 300);
    a.config_read_fails = true;
    a.skin_norm = 0;
    ads_run(gsr, &a, 50);
    assert(gsr_sensor_get_consecutive_failures(gsr) > 0);
    assert(a.writes == writes);
    gsr_sensor_destroy(gsr);
    printf("  -> Pass\n");
}

static void test_stack_space_null_returns_zero(void) {
    printf("Running test_stack_space_null_returns_zero...\n");
    assert(gsr_sensor_get_stack_space(NULL) == 0);
    printf("  -> Pass\n");
}

static void test_boot_config_restore_failure_retries(void) {
    printf("Running test_boot_config_restore_failure_retries...\n");
    FakeGsrPlat fp = {
        .now_ms = 1,
        .fail_next_skin_write = true,
        .skin_code = 10000,
    };
    GsrPlatform plat = {
        .ctx = &fp, .lock = fake_gsr_lock, .unlock = fake_gsr_unlock,
        .now_ms = fake_gsr_now, .delay_ms = fake_gsr_delay,
        .i2c_read = fake_gsr_read, .i2c_write = fake_gsr_write,
    };
    GsrSensor* gsr = gsr_sensor_create(&plat);
    assert(fp.bias_writes == 1);
    assert(fp.skin_writes == 0);
    assert(((fp.last_cfg_msb >> 4) & 0x7u) == 5);  // still stuck on bias MUX after boot failure

    // First worker pass must retry and restore the differential skin config (MUX=0, PGA 2).
    gsr_sensor_worker_pass(gsr);
    assert(fp.skin_writes == 1);
    assert(fp.last_cfg_msb == 0x84u);

    gsr_sensor_destroy(gsr);
    printf("  -> Pass\n");
}

static void test_concurrent_pga_change_not_dropped(void) {
    printf("Running test_concurrent_pga_change_not_dropped...\n");
    FakeGsrPlat fp = {
        .now_ms = 1,
        .skin_code = 31000,  // saturating on PGA 2 -> tick() ranges down to PGA 1
    };
    GsrPlatform plat = {
        .ctx = &fp, .lock = fake_gsr_lock, .unlock = fake_gsr_unlock,
        .now_ms = fake_gsr_now, .delay_ms = fake_gsr_delay,
        .i2c_read = fake_gsr_read, .i2c_write = fake_gsr_write,
    };
    GsrSensor* gsr = gsr_sensor_create(&plat);
    fp.gsr = gsr;
    assert(fp.skin_writes == 1 && fp.last_cfg_msb == 0x84u);

    // Gather a fresh saturating skin reading into the 100 ms window before the
    // bias check runs (bias takes ~30 ms, so the reading stays in-window).
    fp.now_ms += 10;
    gsr_sensor_worker_pass(gsr);
    fp.now_ms += 1;
    gsr_sensor_worker_pass(gsr);

    // Request a bias check; when it finishes and writes PGA 2 to restore the
    // skin MUX, fake_gsr_write calls gsr_sensor_tick() concurrently, which
    // drops pga_index from 2 -> 1 and sets pga_changed = true.
    gsr_sensor_request_bias_check(gsr);
    fp.tick_during_pga2_write = true;
    int writes_before = fp.skin_writes;
    for(int i = 0; i < 40 && !fp.did_tick_during_write; i++) {
        fp.now_ms += 2;
        gsr_sensor_worker_pass(gsr);
    }
    assert(fp.did_tick_during_write);
    assert(gsr_sensor_get_pga_index(gsr) == 1);
    assert(fp.skin_writes > writes_before);
    assert(fp.last_cfg_msb == 0x84u);

    // Next pass must NOT drop the concurrent PGA 1 change — it must write 0x82.
    int writes_after_restore = fp.skin_writes;
    gsr_sensor_worker_pass(gsr);
    assert(fp.skin_writes == writes_after_restore + 1);
    assert(fp.last_cfg_msb == 0x82u);

    gsr_sensor_destroy(gsr);
    printf("  -> Pass\n");
}

int main(void) {
    test_alloc_probe_success();
    test_alloc_probe_failure();
    test_stack_space_null_returns_zero();
    test_boot_config_restore_failure_retries();
    test_concurrent_pga_change_not_dropped();
    test_short_power_cut_is_noticed();
    test_short_power_cut_during_bias_check();
    test_true_zero_is_kept();
    test_config_rewritten_after_i2c_recovery();
    test_failing_config_write_marks_sensor_lost();
    test_catch_up_ticks_count_one_window_once();
    test_recovery_read_not_used();
    test_worker_hz_accessor();
    test_success_rate_reflects_real_failure_ratio();
    test_duplicate_rate_reflects_stale_reads();
    test_new_diagnostics_accessors();
    test_tia_conversion();
    test_calibration_applies_zero_and_gain();
    test_bias_measured_at_alloc_is_applied();
    test_bias_out_of_range_is_ignored();
    test_bias_is_averaged_over_reads();
    test_bias_not_checked_without_request();
    test_bias_check_on_request();
    test_bias_check_out_of_range_keeps_last_good();
    test_bias_check_cancelled_changes_nothing();
    test_run_bias_check_finishes();
    test_run_bias_check_times_out();
    test_autorange_up_on_low_signal();
    test_autorange_down_on_saturation();
    test_autorange_settle_discards_stale_conversion();
    test_disconnect_debounce_low_signal();
    test_disconnect_debounce_realistic_open_circuit_noise();
    test_disconnect_debounce_with_calibration_active();
    test_disconnect_check_applies_calibration_gain();
    test_disconnect_on_i2c_failure();
    test_adc_power_down_and_reenable();
    test_no_hook_never_touches_radio();
    test_rf_disabled_snapshot_reads_default_floor();
    test_rf_enable_calls_init_and_arms_band_zero();
    test_rf_disable_calls_deinit_and_stops_reads();
    test_rf_band_rotates_through_all_three_bands();
    test_rf_fast_sweep_pacing_on_elapsed_time();
    test_rf_fast_sweep_captures_rssi();
    test_rf_rssi_fast_sweep_updates();
    test_gsr_and_rf_worker_independence();
    test_rf_snapshot_read_not_blocked_by_slow_spi_call();
    test_gsr_path_not_blocked_by_slow_rf_spi_call();
    test_rf_disable_waits_for_inflight_spi_call_before_deinit();
    test_rf_disable_timeout_defers_deinit_to_free();
    test_i2c_peak_ms_detects_slow_i2c_call();
    test_rf_rssi_peak_ms_detects_slow_rssi_call();
    test_rf_retune_peak_ms_detects_slow_retune_step();
    test_rf_enable_disable_stress_no_race();
    test_session_deinit_early_release_gui_safety();

    printf("\nAll gsr_sensor host tests passed successfully!\n");
    return 0;
}
