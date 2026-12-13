#include "wav_header.h"

#include <string.h>

static void put_u16_le(uint8_t* p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void put_u32_le(uint8_t* p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

void wav_header_build(
    uint8_t out[WAV_HEADER_BYTES],
    uint32_t sample_rate,
    uint16_t channels,
    uint16_t bits_per_sample,
    uint32_t data_bytes) {
    uint16_t block_align = (uint16_t)(channels * (bits_per_sample / 8u));
    uint32_t byte_rate = sample_rate * (uint32_t)block_align;
    uint32_t riff_size = (data_bytes <= WAV_MAX_DATA_BYTES) ? (36u + data_bytes) : 0xFFFFFFFFu;

    memcpy(out + 0, "RIFF", 4);
    put_u32_le(out + 4, riff_size);
    memcpy(out + 8, "WAVE", 4);

    memcpy(out + 12, "fmt ", 4);
    put_u32_le(out + 16, 16u);  // PCM fmt chunk size
    put_u16_le(out + 20, 1u);   // AudioFormat = 1 (PCM)
    put_u16_le(out + 22, channels);
    put_u32_le(out + 24, sample_rate);
    put_u32_le(out + 28, byte_rate);
    put_u16_le(out + 32, block_align);
    put_u16_le(out + 34, bits_per_sample);

    memcpy(out + 36, "data", 4);
    put_u32_le(out + 40, data_bytes);
}

size_t wav_data_write_bytes(uint32_t current, size_t requested) {
    if(current >= WAV_MAX_DATA_BYTES) return 0;
    uint32_t room = WAV_MAX_DATA_BYTES - current;
    return requested < (size_t)room ? requested : (size_t)room;
}
