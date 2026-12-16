#include "block_writer.h"

#include <driver/gpio.h>
#include <driver/spi_master.h>
#include <esp_heap_caps.h>
#include <esp_rom_crc.h>
#include <esp_timer.h>
#include <string.h>

// One block as it goes out, with the data on a 4-byte boundary:
//   3 bytes of 1s, the start mark, 512 bytes of data, the checksum (2), and
//   1s while the card answers and starts to store it.
enum { START = 3, DATA = START + 1, CRC = DATA + 512, ANSWER = CRC + 2, LEN = 528 };

static spi_device_handle_t dev;
static gpio_num_t cs;
static uint8_t *out[2], *in;

esp_err_t block_writer_init(int host, int cs_pin) {
    cs = (gpio_num_t)cs_pin;
    out[0] = heap_caps_malloc(LEN, MALLOC_CAP_DMA);
    out[1] = heap_caps_malloc(LEN, MALLOC_CAP_DMA);
    in = heap_caps_malloc(LEN, MALLOC_CAP_DMA);
    if(!out[0] || !out[1] || !in) return ESP_ERR_NO_MEM;
    // A second user of the bus, at the card's normal speed. It shares the
    // card's CS pin with ESP-IDF's driver, so it works that pin by hand.
    spi_device_interface_config_t config = {
        .clock_speed_hz = 20 * 1000 * 1000,
        .spics_io_num = -1,
        .queue_size = 1,
    };
    return spi_bus_add_device((spi_host_device_t)host, &config, &dev);
}

static esp_err_t swap(const void* send, void* receive, size_t n) {
    spi_transaction_t t = {.length = n * 8, .tx_buffer = send, .rx_buffer = receive};
    return spi_device_polling_transmit(dev, &t);
}

// Waits until the card isn't busy, asking 16 bytes at a time.
static esp_err_t wait_ready(int ms) {
    WORD_ALIGNED_ATTR uint8_t ones[16], got[16];
    memset(ones, 0xff, sizeof(ones));
    int64_t end = esp_timer_get_time() + ms * 1000LL;
    do {
        esp_err_t err = swap(ones, got, sizeof(got));
        if(err != ESP_OK) return err;
        if(got[sizeof(got) - 1] == 0xff) return ESP_OK;
    } while(esp_timer_get_time() < end);
    return ESP_ERR_TIMEOUT;
}

static void fill(uint8_t* b, const uint8_t* data) {
    memset(b, 0xff, LEN);
    b[START] = 0xfc;
    memcpy(b + DATA, data, 512);
    uint16_t crc = esp_rom_crc16_be(UINT16_MAX, data, 512) ^ UINT16_MAX;
    b[CRC] = crc >> 8;
    b[CRC + 1] = crc & 0xff;
}

static uint8_t crc7(const uint8_t* data, size_t n) {
    uint8_t crc = 0;
    while(n--) {
        crc ^= *data++;
        for(int bit = 0; bit < 8; bit++) crc = (crc & 0x80) ? (crc << 1) ^ (0x09 << 1) : crc << 1;
    }
    return crc >> 1;
}

static esp_err_t send_command(sdmmc_command_t* cmd) {
    WORD_ALIGNED_ATTR uint8_t c[16];
    memset(c, 0xff, sizeof(c));
    c[0] = 0x40 | cmd->opcode;
    c[1] = cmd->arg >> 24;
    c[2] = cmd->arg >> 16;
    c[3] = cmd->arg >> 8;
    c[4] = cmd->arg;
    c[5] = (crc7(c, 5) << 1) | 1;
    esp_err_t err = swap(c, c, sizeof(c));
    if(err != ESP_OK) return err;
    // The answer comes one to eight bytes after the command.
    for(size_t i = 7; i < sizeof(c); i++) {
        if(c[i] & 0x80) continue;
        cmd->response[0] = c[i];
        return c[i] == 0 ? ESP_OK : ESP_ERR_INVALID_RESPONSE;
    }
    return ESP_ERR_TIMEOUT;
}

static esp_err_t send_blocks(const sdmmc_command_t* cmd) {
    const uint8_t* data = cmd->data;
    size_t count = cmd->datalen / 512;
    int now = 0;
    fill(out[now], data);
    for(size_t i = 0; i < count; i++) {
        spi_transaction_t t = {.length = LEN * 8, .tx_buffer = out[now], .rx_buffer = in};
        esp_err_t err = spi_device_polling_start(dev, &t, portMAX_DELAY);
        if(err != ESP_OK) return err;
        // Get the next block ready while this one goes out.
        now ^= 1;
        if(i + 1 < count) fill(out[now], data + (i + 1) * 512);
        err = spi_device_polling_end(dev, portMAX_DELAY);
        if(err != ESP_OK) return err;
        if((in[ANSWER] & 0x1f) != 0x05) return ESP_ERR_INVALID_RESPONSE;  // not taken
        if(in[LEN - 1] != 0xff) err = wait_ready(cmd->timeout_ms);
        if(err != ESP_OK) return err;
    }
    WORD_ALIGNED_ATTR uint8_t stop[4] = {0xfd, 0xff, 0xff, 0xff};
    esp_err_t err = swap(stop, NULL, 2);
    return err != ESP_OK ? err : wait_ready(cmd->timeout_ms);
}

esp_err_t block_writer_write(sdmmc_command_t* cmd) {
    spi_device_acquire_bus(dev, portMAX_DELAY);
    gpio_set_level(cs, 0);
    esp_err_t err = wait_ready(40);
    if(err == ESP_OK) err = send_command(cmd);
    if(err == ESP_OK) err = send_blocks(cmd);
    gpio_set_level(cs, 1);
    WORD_ALIGNED_ATTR uint8_t one[4] = {0xff};
    swap(one, NULL, 1);  // the card lets go of its line
    spi_device_release_bus(dev);
    return err;
}
