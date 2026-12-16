#pragma once

// Writes several blocks to the card with each block in one message, instead
// of the many small ones ESP-IDF's driver uses. A trial for
// docs/cardputer_sd_speed.md, which lists what it needs before it could be
// used for recordings. Above all, it only handles the case where all goes
// well: after an error it just stops, and the card is left stuck.

#include <esp_err.h>
#include <sd_protocol_types.h>

#ifdef __cplusplus
extern "C" {
#endif

// Once, after ESP-IDF's driver has started the card. `host` is the SPI bus
// the card is on.
esp_err_t block_writer_init(int host, int cs_pin);

// Takes the place of ESP-IDF's driver for command 25 (write several blocks).
esp_err_t block_writer_write(sdmmc_command_t* cmd);

#ifdef __cplusplus
}
#endif
