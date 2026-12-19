#include "motion_cardputer.h"

#include <M5Cardputer.h>

#include "motion_sums.h"
#include "tick_schedule.h"

// Registers and values from Bosch's BMI270 driver (bmi2_defs.h) and its
// datasheet (docs/datasheets/bmi270_datasheet.pdf).
enum : uint8_t {
    REG_CHIP_ID = 0x00,
    REG_INT_STATUS_1 = 0x1D,     // bit 0: FIFO full (cleared when read)
    REG_INTERNAL_STATUS = 0x21,  // bits 3:0 = 1: set-up file loaded, sensor running
    REG_FIFO_DATA = 0x26,
    REG_FEAT_PAGE = 0x2F,
    REG_GYR_CAS = 0x3C,          // on feature page 0; bits 6:0 (motion_sums.h)
    REG_ACC_CONF = 0x40,
    REG_ACC_RANGE = 0x41,
    REG_GYR_CONF = 0x42,
    REG_GYR_RANGE = 0x43,
    REG_FIFO_DOWNS = 0x45,
    REG_FIFO_CONFIG_0 = 0x48,
    REG_FIFO_CONFIG_1 = 0x49,
    REG_PWR_CONF = 0x7C,         // bit 0: advanced power save
    REG_PWR_CTRL = 0x7D,
    REG_CMD = 0x7E,
};
static const uint8_t ADDRESSES[] = {0x68, 0x69};
static const uint8_t BMI270_CHIP_ID = 0x24;
static const uint8_t INIT_OK = 0x01;
static const uint8_t PWR_TEMP_ACC_GYR = 0x0E;
static const uint8_t PWR_CONF_POWER_SAVE = 0x01;
// 200 readings a second, as the motion logger. Bit 7: performance filter;
// filter setting 2 (bits 6:4 for the accelerometer, 5:4 for the
// gyroscope): the normal filter, which keeps up to about 89 Hz (pull) and
// 77 Hz (turning) at 200 a second; the gyroscope's bit 6: low-noise mode.
// ("Average of 4" in the datasheet's name for setting 2 is only for the
// power-saving filter, with bit 7 off.)
static const uint8_t ODR_200HZ = 0x09;
static const uint8_t ACC_CONF = 0x80 | 0x20 | ODR_200HZ;
static const uint8_t GYR_CONF = 0x80 | 0x40 | 0x20 | ODR_200HZ;
static const uint8_t FIFO_FILTERED = 0x88;  // filtered readings, no down-sampling
static const uint8_t FIFO_OVERWRITE_OLDEST = 0x00;
static const uint8_t FIFO_ACC_GYR_HEADERLESS = 0xC0;
static const uint8_t CMD_FIFO_FLUSH = 0xB0;
static const uint32_t I2C_HZ = 400000;

static const size_t FIFO_BYTES = 2048;  // standard BMI270 set-up file (M5Unified)
static const size_t FRAMES_PER_READ = 20;

static uint8_t     g_addr = 0;
static bool        g_ok = false;
static int8_t      g_gyr_cas_zx = 0;  // the gyroscope's x correction, in 512ths
static MotionSums  g_row = {};  // since the last take
static Orientation g_side = {};
static uint32_t    g_last_drain_ms = 0;
static uint32_t    g_rate = 0;
static uint32_t    g_rate_count = 0;
static uint32_t    g_rate_since_ms = 0;
static uint32_t    g_slice_left = 0;

static bool reg_read(uint8_t reg, uint8_t* buf, size_t len) {
    return M5.In_I2C.readRegister(g_addr, reg, buf, len, I2C_HZ);
}

static bool reg_write(uint8_t reg, uint8_t val) {
    return M5.In_I2C.writeRegister8(g_addr, reg, val, I2C_HZ);
}

static void fifo_flush(void) {
    reg_write(REG_CMD, CMD_FIFO_FLUSH);
}

bool motion_cardputer_begin(void) {
    orientation_init(&g_side);
    for(uint8_t addr : ADDRESSES) {
        if(M5.In_I2C.readRegister8(addr, REG_CHIP_ID, I2C_HZ) == BMI270_CHIP_ID) {
            g_addr = addr;
            break;
        }
    }
    if(!g_addr) {
        Serial.println("[Motion] warning: no motion sensor found");
        return false;
    }

    // M5Unified has already started the sensor inside M5Cardputer.begin(),
    // loading Bosch's set-up file into it, but doesn't check the load.
    uint8_t status = 0;
    if(!reg_read(REG_INTERNAL_STATUS, &status, 1) || (status & 0x0F) != INIT_OK) {
        Serial.printf("[Motion] warning: sensor not started (internal status 0x%02X)\n", status);
        return false;
    }

    // The gyroscope's x correction, stored in the sensor. Read as the whole
    // 16-bit word, as the feature registers are laid out. If it can't be
    // read, x is left as it comes.
    uint8_t cas[2] = {0, 0};
    g_gyr_cas_zx = 0;
    if(reg_write(REG_FEAT_PAGE, 0) && reg_read(REG_GYR_CAS, cas, sizeof(cas))) {
        g_gyr_cas_zx = motion_gyr_cas_zx(cas[0]);
    } else {
        Serial.println("[Motion] warning: gyroscope x correction not read; x left as it comes");
    }

    const uint8_t want[][2] = {
        {REG_PWR_CTRL, PWR_TEMP_ACC_GYR},
        {REG_ACC_CONF, ACC_CONF},
        {REG_ACC_RANGE, MOTION_ACC_RANGE_8G},
        {REG_GYR_CONF, GYR_CONF},
        {REG_GYR_RANGE, MOTION_GYR_RANGE_500DPS},
        {REG_FIFO_DOWNS, FIFO_FILTERED},
        {REG_FIFO_CONFIG_0, FIFO_OVERWRITE_OLDEST},
        {REG_FIFO_CONFIG_1, FIFO_ACC_GYR_HEADERLESS},
    };
    for(const auto& w : want) {
        reg_write(w[0], w[1]);
        delay(2);
    }
    for(const auto& w : want) {
        // GYR_RANGE bit 3 is a separate setting (the OIS range): compare
        // the range bits only.
        uint8_t mask = (w[0] == REG_GYR_RANGE) ? 0x07 : 0xFF;
        uint8_t got = 0;
        if(!reg_read(w[0], &got, 1) || (got & mask) != (w[1] & mask)) {
            Serial.printf("[Motion] warning: register 0x%02X: wrote 0x%02X, read 0x%02X\n",
                          w[0], w[1], got);
            return false;
        }
    }
    fifo_flush();
    g_ok = true;
    g_last_drain_ms = g_rate_since_ms = millis();
    Serial.printf("[Motion] BMI270 at 0x%02X: 200 Hz, +-8 g, +-500 dps, gyro x correction %d/512 of z\n",
                  g_addr, g_gyr_cas_zx);
    return true;
}

bool motion_cardputer_ok(void) {
    return g_ok;
}

void motion_cardputer_sleep(void) {
    if(!g_addr) return;
    // Suspend, the lowest power (3.5 uA), needs both: every sensor off and
    // the advanced power save on. M5Unified's start-up turns the power save
    // off to load the set-up file; with the sensors off but the power save
    // still off, the sensor sits in its configuration mode, 120 uA
    // (datasheet, "Power Modes"). The next start-up resets it.
    reg_write(REG_PWR_CTRL, 0x00);
    delay(1);
    reg_write(REG_PWR_CONF, PWR_CONF_POWER_SAVE);
    // In power save the sensor needs 450 us between accesses.
    delay(1);
    uint8_t ctrl = 0xFF, conf = 0xFF;
    reg_read(REG_PWR_CTRL, &ctrl, 1);
    delay(1);
    reg_read(REG_PWR_CONF, &conf, 1);
    if(ctrl == 0x00 && (conf & PWR_CONF_POWER_SAVE)) {
        Serial.printf("[Motion] Asleep: suspend (PWR_CTRL 0x%02X, PWR_CONF 0x%02X)\n", ctrl, conf);
    } else {
        Serial.printf("[Motion] warning: not in suspend (PWR_CTRL 0x%02X, PWR_CONF 0x%02X)\n", ctrl, conf);
    }
    g_ok = false;
}

// Reads INT_STATUS_1..FIFO_LENGTH_1 and returns the number of complete frames
// waiting in the FIFO. If the FIFO is full/near-full (loop stalled > ~0.85 s),
// readings have been lost or are about to be, so it flushes the FIFO and
// returns 0: the rows those readings belonged to stay empty rather than get
// the wrong ones.
static uint32_t read_fifo_frames(void) {
    uint8_t st[9];
    if(!reg_read(REG_INT_STATUS_1, st, sizeof(st))) return 0;
    size_t len = st[7] | ((size_t)(st[8] & 0x3F) << 8);
    if((st[0] & 0x01) || len + 2 * MOTION_FRAME_BYTES > FIFO_BYTES) {
        fifo_flush();
        return 0;
    }
    return (uint32_t)(len / MOTION_FRAME_BYTES);
}

// Reads `frames` complete frames from the FIFO into the row sums, and tells
// the orientation which way the pull pointed meanwhile. Returns false (and
// flushes the FIFO) if an I2C read fails.
static bool drain_n(uint32_t now, uint32_t frames) {
    g_last_drain_ms = now;
    if(frames == 0) return true;

    MotionSums batch = {};
    bool ok = true;
    while(frames > 0) {
        size_t n = frames < FRAMES_PER_READ ? frames : FRAMES_PER_READ;
        uint8_t buf[FRAMES_PER_READ * MOTION_FRAME_BYTES];
        if(!reg_read(REG_FIFO_DATA, buf, n * MOTION_FRAME_BYTES)) {
            // The sensor sends a half-read frame again whole, so the frames
            // stay lined up, but how many whole frames this read took out
            // is unknown: start again from empty.
            fifo_flush();
            ok = false;
            break;
        }
        for(size_t i = 0; i < n; i++) motion_sums_add_frame(&batch, buf + i * MOTION_FRAME_BYTES);
        frames -= (uint32_t)n;
    }
    motion_sums_add(&g_row, &batch);
    g_rate_count += batch.acc_n;
    // A sum points the same way as the average.
    if(batch.acc_n > 0) {
        orientation_feed(&g_side, (float)batch.acc[0], (float)batch.acc[1], (float)batch.acc[2],
                         now);
    }
    return ok;
}

// Empties the FIFO into the row sums, and tells the orientation which way
// the pull pointed meanwhile.
static void drain(uint32_t now) {
    uint32_t frames = read_fifo_frames();
    if(frames > 0) {
        drain_n(now, frames);
    } else {
        g_last_drain_ms = now;
    }
}

static void update_rate(uint32_t now) {
    uint32_t elapsed = now - g_rate_since_ms;
    if(elapsed < 1000) return;
    g_rate = (uint32_t)(((uint64_t)g_rate_count * 1000u + elapsed / 2u) / elapsed);
    g_rate_count = 0;
    g_rate_since_ms = now;
}

void motion_cardputer_reset_row(void) {
    g_slice_left = 0;
    if(g_ok) {
        uint32_t now = millis();
        drain(now);
        update_rate(now);
    }
    g_row = {};
}

void motion_cardputer_drain_slice(uint32_t due, uint32_t k) {
    if(!g_ok || due == 0) return;
    uint32_t now = millis();
    if(due == 1) {
        g_slice_left = 0;
        drain(now);
    } else if(k >= due) {
        // Drain only the remaining snapshotted frames so any frames that
        // arrived during a mid-catch-up SD flush stay queued for the next
        // catch-up pass.
        if(g_slice_left > 0) drain_n(now, g_slice_left);
        g_slice_left = 0;
    } else {
        if(k == 1) g_slice_left = read_fifo_frames();
        if(g_slice_left > 0) {
            uint32_t pending = g_row.acc_n > g_row.gyr_n ? g_row.acc_n : g_row.gyr_n;
            uint32_t n = tick_schedule_motion_frames(g_slice_left, pending, due - k + 1);
            if(n > 0) {
                if(drain_n(now, n)) {
                    g_slice_left -= n;
                } else {
                    g_slice_left = 0;
                }
            }
        }
    }
    update_rate(now);
}

void motion_cardputer_poll(void) {
    if(!g_ok) return;
    uint32_t now = millis();
    if(now - g_last_drain_ms < MOTION_DRAIN_MS && now - g_rate_since_ms < 1000) return;
    drain(now);
    update_rate(now);
}

void motion_cardputer_take(MotionRow* out) {
    motion_sums_take(&g_row, g_gyr_cas_zx, out);
}

OrientationSide motion_cardputer_side(void) {
    return g_side.side;
}

uint32_t motion_cardputer_rate(void) {
    return g_rate;
}
