#include "card_driver.h"

#include <driver/sdspi_host.h>
#include <esp_idf_version.h>
#include <sd_protocol_defs.h>
#include <sdmmc_cmd.h>
#include <stdbool.h>
#include <stdint.h>

// Every command to the card goes through here, to change two things ESP-IDF's
// driver (5.5.5) does around a write:
//
// - After a good write it asks the card for its status twice and only looks
//   at the second answer. Reading the status clears its errors, so an error
//   could be missed. Here the second question gets the first answer again,
//   without asking.
// - After a failed write of several blocks it asks how many arrived, only for
//   its log. If that short answer comes at the wrong moment, the driver
//   writes far past its memory and the Cardputer restarts. (ESP-IDF's later
//   versions check for this.) The question takes two commands. The first one
//   is refused here, so it is never asked.
//
// Both depend on the exact order of commands in ESP-IDF 5.5.5, so another
// version stops the build until they have been checked against it.
#if ESP_IDF_VERSION != ESP_IDF_VERSION_VAL(5, 5, 5)
#error "card_driver_command() was written for ESP-IDF 5.5.5: check it against this version's sdmmc_write_sectors_dma(), and update vendor/esp_sd"
#endif

typedef enum {
    CardCmdOther = 0,
    CardCmdWrite,
    CardCmdWriteStatus,
    CardCmdFailedWrite,
} CardCmdLast;

static CardCmdLast g_last = CardCmdOther;
static uint32_t g_status = 0;

void card_driver_reset(void) {
    g_last = CardCmdOther;
    g_status = 0;
}

esp_err_t card_driver_command(int slot, sdmmc_command_t* cmd) {
    bool asks_status = cmd->opcode == MMC_SEND_STATUS;
    if(asks_status && g_last == CardCmdWriteStatus) {
        g_last = CardCmdOther;
        cmd->response[0] = g_status;
        return ESP_OK;
    }
    if(cmd->opcode == MMC_APP_CMD && g_last == CardCmdFailedWrite) {
        g_last = CardCmdOther;
        return ESP_ERR_NOT_SUPPORTED;
    }
    esp_err_t err = sdspi_host_do_transaction(slot, cmd);
    bool several = cmd->opcode == MMC_WRITE_BLOCK_MULTIPLE;
    if(err == ESP_OK && (several || cmd->opcode == MMC_WRITE_BLOCK_SINGLE)) {
        g_last = CardCmdWrite;
    } else if(several) {
        g_last = CardCmdFailedWrite;
    } else if(asks_status && g_last == CardCmdFailedWrite) {
        // Comes between the failed write and the question.
    } else if(err == ESP_OK && asks_status && g_last == CardCmdWrite) {
        g_last = CardCmdWriteStatus;
        g_status = cmd->response[0];
    } else {
        g_last = CardCmdOther;
    }
    return err;
}

// Call before using the card again after a failed write. If the driver gave
// up part-way through several blocks, the card still waits for the rest of
// them. It then refuses every other command as "illegal", or doesn't answer
// at all, until it is started again. Starting it again changes neither what
// is on the card nor what the file system holds in memory.
//
// Nothing is done to a card that is still busy: starting it again then could
// spoil what it is storing. It can't be mistaken for a stuck one, because a
// busy card holds its answer line at 0, and one that doesn't answer leaves
// it at 1.
CardUnstickResult card_driver_unstick(sdmmc_card_t* card, esp_err_t* out_err) {
    sdmmc_command_t ask = {0};
    ask.opcode = MMC_SEND_STATUS;
    ask.flags = SCF_CMD_AC | SCF_RSP_R1;
    ask.timeout_ms = CARD_DRIVER_BUSY_MS;
    esp_err_t err = card->host.do_transaction(card->host.slot, &ask);
    bool refused = err == ESP_OK && (ask.response[0] & SD_SPI_R1_ILLEGAL_CMD);
    bool silent = err == ESP_ERR_TIMEOUT;
    if(!refused && !silent) return CardUnstickNotStuck;
    sdmmc_card_t fresh;
    err = sdmmc_card_init(&card->host, &fresh);
    if(err != ESP_OK) {
        if(out_err) *out_err = err;
        return CardUnstickFailed;
    }
    *card = fresh;
    return CardUnstickRestarted;
}
