#include "speaker_cardputer.h"

#include <M5Cardputer.h>
#include <driver/gpio.h>
#include <driver/i2s_std.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <string.h>

#include "speaker_dsp.h"

// Cardputer ADV speaker pins & ES8311 I2C address (M5.In_I2C on G8/G9).
// Note on clicks: the ADV has no GPIO shutdown pin on its speaker amplifier,
// so stopping or restarting the ES8311/I2S clock creates an audible tick.
// Like the original M5Unified build, we start the clock once (with DAC muted
// for 150 ms until the analog bias and clock lock settle) and then leave I2S
// outputting hardware zeros via auto_clear (0% CPU, 2 KB DMA, no spk_task).
// speaker_cardputer.h says when the chip is powered down instead.
static const i2s_port_t I2S_PORT       = I2S_NUM_1;
static const gpio_num_t PIN_BCLK       = GPIO_NUM_41;
static const gpio_num_t PIN_WS         = GPIO_NUM_43;
static const gpio_num_t PIN_DOUT       = GPIO_NUM_42;
static const uint8_t    ES8311_ADDR    = 0x18;
static const uint32_t   ES8311_I2C_HZ  = 400000;

// 4 x 256 mono 16-bit frames = 2 KB DMA total (~21.3 ms) once opened.
static const uint32_t   DMA_DESC_NUM   = 4;
static const uint32_t   DMA_FRAME_NUM  = 256;
static const uint32_t   DMA_DRAIN_MS   = 25;
static const uint32_t   WRITE_TMO_MS   = 500;

enum : uint8_t {
    REG_RESET        = 0x00,
    REG_CLK_MANAGER1 = 0x01,
    REG_CLK_MANAGER2 = 0x02,
    REG_SYSTEM_PDN   = 0x0D,
    REG_SYSTEM_DAC   = 0x12,
    REG_SYSTEM_HP    = 0x13,
    REG_DAC_MUTE     = 0x31,  // bit 6: DAC_DSMMUTE, bit 5: DAC_DEMMUTE
    REG_DAC_VOLUME   = 0x32,
    REG_DAC_RAMPRATE = 0x37,
};

static i2s_chan_handle_t g_tx = nullptr;
static bool              g_open = false;
static bool              g_muted = true;
// The chip is powered: turned on by speaker_cardputer_open(), or found still
// on after a restart (speaker_cardputer_begin()), whether opened since or not.
static bool              g_chip_on = false;

// Three tries, so that one missed message can't leave the chip half on.
static bool es8311_write(uint8_t reg, uint8_t val) {
    for(int i = 0; i < 3; i++) {
        if(i > 0) vTaskDelay(pdMS_TO_TICKS(1));
        if(M5.In_I2C.writeRegister8(ES8311_ADDR, reg, val, ES8311_I2C_HZ)) return true;
    }
    return false;
}

static bool es8311_read(uint8_t reg, uint8_t* out) {
    for(int i = 0; i < 3; i++) {
        if(i > 0) vTaskDelay(pdMS_TO_TICKS(1));
        if(M5.In_I2C.readRegister(ES8311_ADDR, reg, out, 1, ES8311_I2C_HZ)) return true;
    }
    return false;
}

static bool i2s_start(void) {
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_PORT, I2S_ROLE_MASTER);
    chan_cfg.dma_desc_num = DMA_DESC_NUM;
    chan_cfg.dma_frame_num = DMA_FRAME_NUM;
    chan_cfg.auto_clear = true;

    if(i2s_new_channel(&chan_cfg, &g_tx, nullptr) != ESP_OK) {
        g_tx = nullptr;
        return false;
    }

    i2s_std_config_t std_cfg = {};
    std_cfg.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(SPEAKER_SAMPLE_RATE);
    std_cfg.clk_cfg.mclk_multiple = I2S_MCLK_MULTIPLE_256;
    std_cfg.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(
        I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO);
    // Mirror each 16-bit mono sample into both L and R slots (matches M5Unified).
    std_cfg.slot_cfg.slot_mask = I2S_STD_SLOT_BOTH;
    std_cfg.gpio_cfg.mclk = I2S_GPIO_UNUSED;
    std_cfg.gpio_cfg.bclk = PIN_BCLK;
    std_cfg.gpio_cfg.ws = PIN_WS;
    std_cfg.gpio_cfg.dout = PIN_DOUT;
    std_cfg.gpio_cfg.din = I2S_GPIO_UNUSED;

    if(i2s_channel_init_std_mode(g_tx, &std_cfg) != ESP_OK ||
       i2s_channel_enable(g_tx) != ESP_OK) {
        i2s_del_channel(g_tx);
        g_tx = nullptr;
        return false;
    }
    return true;
}

static void i2s_stop(void) {
    if(!g_tx) return;
    (void)i2s_channel_disable(g_tx);
    (void)i2s_del_channel(g_tx);
    g_tx = nullptr;
}

// Puts the chip in standby: DAC, bias, references, clocks and CSM off. VMID
// (the half-supply level the output rests at) stays up, as in Espressif's own
// ES8311 driver. Cutting it, with 0xFC or 0xFE here, drops the output at once
// and makes a click far louder than a menu sound.
static void codec_off(void) {
    (void)es8311_write(REG_SYSTEM_DAC, 0x02);
    (void)es8311_write(REG_SYSTEM_PDN, 0xFA);
    vTaskDelay(pdMS_TO_TICKS(50));
    (void)es8311_write(REG_CLK_MANAGER1, 0x00);
    (void)es8311_write(REG_RESET, 0x00);
    g_chip_on = false;
}

void speaker_cardputer_begin(void) {
    uint8_t rst = 0;
    uint8_t pdn = 0xFC;
    g_chip_on = es8311_read(REG_RESET, &rst) && (rst & 0x80u) &&
                es8311_read(REG_SYSTEM_PDN, &pdn) && (pdn & 0x80u) == 0;
    if(g_chip_on) {
        // Mute immediately on warm reset before I2S restarts.
        (void)es8311_write(REG_DAC_VOLUME, 0x00);
    }
    g_open = false;
}

bool speaker_cardputer_open(void) {
    if(g_open) {
        if(g_muted) {
            (void)es8311_write(REG_DAC_VOLUME, 0xBF);
            g_muted = false;
        }
        return true;
    }

    // Mute DAC BEFORE starting BCLK so the clock-start edge is silent.
    (void)es8311_write(REG_DAC_VOLUME, 0x00);

    if(!i2s_start()) {
        Serial.println("[Speaker] warning: I2S init failed");
        return false;
    }

    static const int16_t zeros[480] = {};  // 10 ms at 48 kHz
    size_t written = 0;

    if(!g_chip_on) {
        const uint8_t cold_seq[][2] = {
            {REG_RESET,        0x80},  // CSM power on
            {REG_CLK_MANAGER1, 0xB5},  // MCLK = BCLK, DAC clocks on
            {REG_CLK_MANAGER2, 0x18},  // MULT_PRE = 3
            {REG_DAC_MUTE,     0x00},
            {REG_DAC_VOLUME,   0x00},  // muted while VMID & clock settle
            {REG_DAC_RAMPRATE, 0x08},  // bypass DAC EQ
            {REG_SYSTEM_DAC,   0x00},  // power up DAC
            {REG_SYSTEM_HP,    0x10},  // connect output driver while VMID is 0 V
            {REG_SYSTEM_PDN,   0x02},  // 50 kOhm VMID ramp (~50 ms RC, inaudible)
        };
        for(const auto& r : cold_seq) {
            if(!es8311_write(r[0], r[1])) {
                Serial.println("[Speaker] warning: ES8311 I2C init failed");
                codec_off();
                i2s_stop();
                return false;
            }
        }
        // 150 ms (~3 RC at 50 kOhm) brings VMID smoothly to ~95% while BCLK is
        // already running, then switch to low-impedance 5 kOhm drive.
        for(int i = 0; i < 15; i++) {
            (void)i2s_channel_write(g_tx, zeros, sizeof(zeros), &written, WRITE_TMO_MS);
        }
        (void)es8311_write(REG_SYSTEM_PDN, 0x01);
        g_chip_on = true;
        // 50 ms settle after switching to 5 kOhm (clocks already ran 150 ms).
        for(int i = 0; i < 5; i++) {
            (void)i2s_channel_write(g_tx, zeros, sizeof(zeros), &written, WRITE_TMO_MS);
        }
    } else {
        const uint8_t warm_seq[][2] = {
            {REG_DAC_MUTE,     0x00},
            {REG_DAC_VOLUME,   0x00},
            {REG_CLK_MANAGER1, 0xB5},
            {REG_CLK_MANAGER2, 0x18},
            {REG_DAC_RAMPRATE, 0x08},
            {REG_SYSTEM_DAC,   0x00},
            {REG_SYSTEM_HP,    0x10},
            {REG_SYSTEM_PDN,   0x01},
        };
        for(const auto& r : warm_seq) {
            if(!es8311_write(r[0], r[1])) {
                Serial.println("[Speaker] warning: ES8311 I2C wake failed");
                codec_off();
                i2s_stop();
                return false;
            }
        }
        // Feed 150 ms of zeros while muted so BCLK/clock lock settles cleanly.
        for(int i = 0; i < 15; i++) {
            (void)i2s_channel_write(g_tx, zeros, sizeof(zeros), &written, WRITE_TMO_MS);
        }
    }

    (void)es8311_write(REG_DAC_VOLUME, 0xBF);
    (void)i2s_channel_write(g_tx, zeros, sizeof(zeros), &written, WRITE_TMO_MS);

    g_open = true;
    g_muted = false;
    return true;
}

bool speaker_cardputer_audible(void) {
    return g_open && !g_muted;
}

bool speaker_cardputer_write(const int16_t* samples, size_t count) {
    if(!g_open || !g_tx || !samples || count == 0) return false;
    const uint8_t* p = reinterpret_cast<const uint8_t*>(samples);
    size_t left = count * sizeof(int16_t);
    while(left > 0) {
        size_t written = 0;
        esp_err_t err = i2s_channel_write(g_tx, p, left, &written, WRITE_TMO_MS);
        if(err != ESP_OK || written == 0) return false;
        p += written;
        left -= written;
    }
    return true;
}

void speaker_cardputer_write_silence_ms(uint32_t ms) {
    if(!g_open || ms == 0) return;
    static const int16_t zeros[256] = {};
    size_t rem = (size_t)(((uint64_t)ms * SPEAKER_SAMPLE_RATE) / 1000ULL);
    while(rem > 0) {
        size_t n = rem < 256 ? rem : 256;
        if(!speaker_cardputer_write(zeros, n)) break;
        rem -= n;
    }
}

void speaker_cardputer_mute(void) {
    if(!g_open || g_muted) return;
    // Mute DAC volume (0x32 = 0x00) while keeping BCLK and VMID steady:
    // eliminates idle hiss and prevents a loud click if USB RTS resets the
    // chip while idle.
    (void)es8311_write(REG_DAC_VOLUME, 0x00);
    g_muted = true;
}

void speaker_cardputer_drain(void) {
    // One full DMA queue of silence pushes out every sample before it.
    speaker_cardputer_write_silence_ms(DMA_DRAIN_MS);
    speaker_cardputer_mute();
}

void speaker_cardputer_power_down(void) {
    if(!g_open && !g_chip_on) return;
    speaker_cardputer_drain();
    // The chip goes off while its clock still runs, then the clock stops.
    codec_off();
    i2s_stop();
    g_open = false;
    g_muted = true;
}
