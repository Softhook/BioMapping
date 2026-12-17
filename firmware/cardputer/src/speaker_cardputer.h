#pragma once

// Direct ES8311 + ESP-IDF I2S (`driver/i2s_std.h`) speaker driver for the
// Cardputer ADV. Replaces M5Cardputer.Speaker (`cfg.internal_spk = false`) to
// eliminate M5Unified's always-on `spk_task` and 8-channel mixer (~10 KB RAM
// saved, plus 21 KB saved in GSR Audio).
//
// When the sound chip is off (in standby, with no clock running):
//   - during a recording, Sound on or off;
//   - whenever Options > Sound is off. Only GSR Audio and the beep of the
//     Sound switch itself still use it then, and it goes off again after them.
// With Sound on it stays on but muted between menu sounds, because starting
// its clock takes 0.2 s.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Checks whether a restart without a power-off (a crash, a reset, flashing)
// left the ES8311 on, and mutes it if so. It stays on, so that opening it
// doesn't click; with Sound off, follow with speaker_cardputer_power_down().
// Call once after M5Cardputer.begin().
void speaker_cardputer_begin(void);

// Powers up the ES8311 (with slow VMID ramp on cold boot) and starts the 48 kHz
// mono I2S TX channel on I2S_NUM_1, staying muted for 150 ms while the clock
// locks. Idempotent once open.
bool speaker_cardputer_open(void);

// Whether what is written now can be heard: the speaker is open and not muted.
bool speaker_cardputer_audible(void);

// Writes 16-bit mono PCM samples at 48 kHz to the I2S TX DMA (blocks until
// accepted). Caller must have opened the speaker first.
bool speaker_cardputer_write(const int16_t* samples, size_t count);

// Writes `ms` milliseconds of zero samples to the open speaker.
void speaker_cardputer_write_silence_ms(uint32_t ms);

// Waits until everything written has been heard, then mutes.
void speaker_cardputer_drain(void);

// Mutes DAC volume at once, while keeping BCLK and VMID steady (click-free
// between menu sounds). For when the last sound has already played out.
void speaker_cardputer_mute(void);

// Flushes DMA, puts the ES8311 in standby (CSM, clocks, DAC and analog bias
// off; only VMID stays up, so there is no click), and deletes the I2S channel
// + DMA. Also turns off a chip that was left on by a restart and never opened
// since. Takes about 80 ms if the speaker is open, and does nothing if it is
// off already; the next cue wakes it cleanly.
void speaker_cardputer_power_down(void);
