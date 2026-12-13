#ifndef WAV_HEADER_H
#define WAV_HEADER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define WAV_HEADER_BYTES 44u

// FAT32 files cannot exceed UINT32_MAX bytes, including the WAV header.
#define WAV_MAX_DATA_BYTES ((UINT32_MAX - WAV_HEADER_BYTES) & ~1u)

// Builds a standard 44-byte RIFF/WAVE PCM header into `out`.
// Pass data_bytes = 0 when opening a new file, then write the finalized header
// back at offset 0 once recording finishes.
void wav_header_build(
    uint8_t out[WAV_HEADER_BYTES],
    uint32_t sample_rate,
    uint16_t channels,
    uint16_t bits_per_sample,
    uint32_t data_bytes);

// How many of the requested bytes can still be appended without overflowing
// the 32-bit RIFF/data lengths in a WAV file.
size_t wav_data_write_bytes(uint32_t current, size_t requested);

#ifdef __cplusplus
}
#endif

#endif
