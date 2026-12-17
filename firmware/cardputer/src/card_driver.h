#pragma once

#include <esp_err.h>
#include <sd_protocol_types.h>

#ifdef __cplusplus
extern "C" {
#endif

// How long the card may stay busy before a write counts as failed. The
// driver's own limit for writes is 5 s, but it waits without letting anything
// else run on its core, and after 5 s of that the watchdog restarts the
// Cardputer. A write can end in two waits back to back, so 2 s each. Waits
// earlier in the write don't add to that: the driver sleeps while each block
// is sent, which lets the watchdog see that all is well.
enum { CARD_DRIVER_BUSY_MS = 2000 };

typedef enum {
    CardUnstickNotStuck = 0,
    CardUnstickRestarted,
    CardUnstickFailed,
} CardUnstickResult;

// Transaction wrapper passed to sdmmc_host_t.do_transaction for ESP-IDF 5.5.5.
esp_err_t card_driver_command(int slot, sdmmc_command_t* cmd);

// Clears remembered command state between fresh card mounts / tests.
void card_driver_reset(void);

// Checks whether the card is stuck waiting for blocks after a failed write,
// and restarts it if so. Leaves healthy or still-busy cards alone.
// On CardUnstickFailed, writes the failing error code to *out_err (if non-null).
CardUnstickResult card_driver_unstick(sdmmc_card_t* card, esp_err_t* out_err);

#ifdef __cplusplus
}
#endif
