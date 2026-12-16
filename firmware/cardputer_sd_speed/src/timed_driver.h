#pragma once

// ESP-IDF's SD card driver with timers inside: a second copy of it, built
// from its source (../../vendor/esp_sd/) next to the one that comes with
// PlatformIO.

#include <driver/sdspi_host.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// What the driver spends its time on.
enum {
    TIMED_BUSY,   // "are you still busy?", one byte at a time
    TIMED_SMALL,  // other small messages: commands, marks, checksums, answers
    TIMED_DATA,   // the data of a block
    TIMED_CRC,    // working out a block's checksum
    TIMED_PARTS
};

typedef struct {
    uint32_t times;
    uint64_t cycles;  // of the processor
} TimedPart;

// Added up until someone clears it.
extern TimedPart timed_parts[TIMED_PARTS];

// The copy's versions of ESP-IDF's calls of the same names.
esp_err_t timed_sdspi_host_init_device(const sdspi_device_config_t* slot, sdspi_dev_handle_t* handle);
esp_err_t timed_sdspi_host_set_card_clk(sdspi_dev_handle_t handle, uint32_t khz);
esp_err_t timed_sdspi_host_do_transaction(sdspi_dev_handle_t handle, sdmmc_command_t* cmd);

#ifdef __cplusplus
}
#endif
