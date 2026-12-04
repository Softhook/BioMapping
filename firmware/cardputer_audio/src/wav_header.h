#ifndef WAV_HEADER_H
#define WAV_HEADER_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define WAV_HEADER_BYTES 44u

// Builds a standard 44-byte RIFF/WAVE PCM header into `out`.
// Pass data_bytes = 0 when opening a new file, then write the finalized header
// back at offset 0 once recording finishes.
void wav_header_build(
    uint8_t out[WAV_HEADER_BYTES],
    uint32_t sample_rate,
    uint16_t channels,
    uint16_t bits_per_sample,
    uint32_t data_bytes);

#ifdef __cplusplus
}
#endif

#endif
