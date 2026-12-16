// The driver's three files are built into this one unchanged. The names
// other files can see get a prefix, so that they don't clash with
// PlatformIO's copy, and the calls worth timing go through a timer first.

#include "timed_driver.h"

#include <driver/spi_master.h>
#include <esp_cpu.h>

TimedPart timed_parts[TIMED_PARTS];

static void add(int part, uint32_t since) {
    timed_parts[part].cycles += esp_cpu_get_cycle_count() - since;
    timed_parts[part].times++;
}

// The busy question is the only one-byte message that reads its answer into
// the message itself.
static int part_of(const spi_transaction_t* t) {
    if(t->length >= 512 * 8) return TIMED_DATA;
    if(t->length == 8 && (t->flags & SPI_TRANS_USE_RXDATA)) return TIMED_BUSY;
    return TIMED_SMALL;
}

static esp_err_t timed_polling_transmit(spi_device_handle_t dev, spi_transaction_t* t) {
    uint32_t start = esp_cpu_get_cycle_count();
    esp_err_t err = spi_device_polling_transmit(dev, t);
    add(part_of(t), start);
    return err;
}

static esp_err_t timed_transmit(spi_device_handle_t dev, spi_transaction_t* t) {
    uint32_t start = esp_cpu_get_cycle_count();
    esp_err_t err = spi_device_transmit(dev, t);
    add(part_of(t), start);
    return err;
}

#define sdspi_crc7 timed_sdspi_crc7
#define sdspi_crc16 timed_sdspi_crc16
#define make_hw_cmd timed_make_hw_cmd
#define sdspi_host_check_buffer_alignment timed_sdspi_host_check_buffer_alignment
#define sdspi_host_deinit timed_sdspi_host_deinit
#define sdspi_host_do_transaction timed_sdspi_host_do_transaction
#define sdspi_host_get_dma_info timed_sdspi_host_get_dma_info
#define sdspi_host_get_real_freq timed_sdspi_host_get_real_freq
#define sdspi_host_init timed_sdspi_host_init
#define sdspi_host_init_device timed_sdspi_host_init_device
#define sdspi_host_io_int_enable timed_sdspi_host_io_int_enable
#define sdspi_host_io_int_wait timed_sdspi_host_io_int_wait
#define sdspi_host_remove_device timed_sdspi_host_remove_device
#define sdspi_host_set_card_clk timed_sdspi_host_set_card_clk
#define sdspi_host_start_command timed_sdspi_host_start_command

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wextra"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wmissing-field-initializers"

#include "../../vendor/esp_sd/sdspi_crc.c"

static uint16_t timed_crc16(const uint8_t* data, size_t len) {
    uint32_t start = esp_cpu_get_cycle_count();
    uint16_t crc = sdspi_crc16(data, len);
    add(TIMED_CRC, start);
    return crc;
}
#undef sdspi_crc16
#define sdspi_crc16 timed_crc16
#define spi_device_polling_transmit timed_polling_transmit
#define spi_device_transmit timed_transmit

#define TAG host_tag
#include "../../vendor/esp_sd/sdspi_host.c"
#undef TAG
#define TAG transaction_tag
#include "../../vendor/esp_sd/sdspi_transaction.c"
#undef TAG

#pragma GCC diagnostic pop
