# Faster saves to the Cardputer's SD card

How to get the speed of the SdFat library into our own SD card driver,
without losing what protects a recording.

**Status:** planned, not built. Recordings don't need it. Step 1 finds out
whether Wi-Fi downloads do, and which step would help them.

## The short version

- **Our driver is slower than it could be.** A 12 KB save takes 21 ms.
  Arduino's old driver took 12.5 ms, and SdFat takes 10 ms.
- **The card isn't the reason.** ESP-IDF's driver (the one we use, from the
  maker of the chip) sends each block in many tiny messages, and each one
  costs the processor time.
- **The fix is to send each block in one piece.** A trial version did that
  and took 12.7 ms.
- **Everything that protects a recording stays:** the 2-second wait, the
  reopening after a failed write, restarting a stuck card, and the status
  check after every write.
- **We take ideas from SdFat, not the library.** It would bring its own way
  of handling files, and the recorder, Wi-Fi Files and everything else that
  uses the card would have to change.

## Why speed doesn't matter for recordings

Ten rows a second go into memory. Every 10 seconds they go to the card in
one save, usually about 7 KB. The save runs in the background, on the
processor's other core. The queue holds at least 11 seconds of rows, so a
save would have to be hundreds of times slower before a row was lost.

Wi-Fi Files is different: a download reads the whole file from the card in
one go. ESP-IDF's driver reads in a similar way to how it writes, so it may
be slow there too. That hasn't been measured.

## What was measured

On a Cardputer on 16 December 2026: 120 saves of 12 KB each way, with 8 MB
reserved as in a real recording. Every file was read back and was right.

| Average time for a save | 80 MHz (as when recording) | 240 MHz |
|---|---|---|
| Arduino's driver | 12.5 ms | 9.9 ms |
| ESP-IDF's driver (ours) | 20.8 ms | 12.9 ms |
| ESP-IDF's driver, each block in one piece | 12.7 ms | not tested |
| SdFat 2.3.1 | 10.1 ms | 7.8 ms |

SdFat was set to send whole blocks (`USE_SPI_ARRAY_TRANSFER=1`) and to use
checksums (`USE_SD_CRC=2`). As it comes, it sends one byte at a time here
and takes 39 ms.

Timers inside ESP-IDF's driver show where its 21 ms go:

| Part of one 12 KB save | Time |
|---|---|
| About 190 tiny messages, at about 0.05 ms each | 9.3 ms |
| Sending the data itself (5.3 ms of it is the wire's own speed) | 7.9 ms |
| Checksums | 2.3 ms |
| The rest | about 1.5 ms |

More than half of the tiny messages ask "are you still busy?", one byte at
a time.

## What SdFat does differently, and what to take

| What SdFat does | Saves about | Take it? |
|---|---|---|
| Spends much less work on each message | 8 ms | **Yes**, in our own way: fewer messages instead of cheaper ones (step 2) |
| Doesn't rewrite the file's "last changed" date at every save | 2 ms | **Maybe** (step 4) |
| Can keep one long write open from one save to the next | not measured | **No.** The card would sit in the middle of a write for 10 seconds, which is how a card gets stuck |
| Returns before the card has finished its last step | part of its lead | **No.** An error at the very end could be missed |
| Gives up after 0.6 seconds | nothing | **No.** Some first saves take about 0.87 seconds |

The card in the test Cardputer hung after the last SdFat run, and only
cutting its power brought it back. SdFat not waiting for the last step may
be the cause, but that isn't proven. After that, 42 restarts with our driver
went without trouble.

## Build order

Step 2 makes saves faster and step 3 makes reading faster. Neither needs the
other.

### 1. Find out if it's worth it

Download a recording of 1 MB or more over Wi-Fi Files, and time how much of
it goes on reading the card and how much on Wi-Fi.

- If reading the card is a large part, do step 3. Step 2 doesn't help here,
  because a download only reads.
- If it is a small part, leave reading as it is.

Step 2 is worth it when something saves much more than a recording does now,
such as sound during a walk.

### 2. Send each block in one piece

A new file, `card_blocks.c`, with one function that writes blocks.
`card_command()` in
[sd_cardputer.cpp](../firmware/cardputer/src/sd_cardputer.cpp) already sees
every command to the card, so it hands the two write commands to the new
function and everything else to ESP-IDF's driver as now. The status check
after each write, the reopening and the restart of a stuck card need no
change.

For each 512-byte block:

1. The start mark, the data, its checksum and the card's answer go in
   **one** message.
2. The next block's checksum is worked out while this one is being sent.
3. "Are you still busy?" is asked 16 bytes at a time.

The trial version is [at the end](#the-trial-version). It only handled the
case where all goes well. It still needs:

- **A refused block.** End the write properly (send the stop mark, wait
  until the card is free), then report the same error as ESP-IDF's driver.
  That driver just leaves, and the card is then stuck until it is restarted.
- **A card that stays busy.** Give up after the same 2 seconds and leave
  the card alone. Waiting keeps the core busy, so a longer limit would set
  off the watchdog.
- **A card that doesn't answer.** Report a timeout, so that
  `unstick_card()` recognises it.
- **No memory.** It needs about 1.6 KB of memory that the chip can send
  straight from. If that can't be had, use ESP-IDF's own write.
- **Single blocks.** The same function with a different start mark and no
  stop mark.
- **An off switch.** One line that goes back to ESP-IDF's own write, for
  comparing the two.

### 3. Read blocks in one piece

Only if step 1 shows that reading holds downloads up. The same idea the
other way round: read the data and its checksum in one message. The
checksum must still be checked on every block.

### 4. Leave the date alone during a recording

The file's 8 MB are reserved at the start, so its size on the card doesn't
change during a recording. The sync after each save then only rewrites the
"last changed" date, because the card file system (FatFs) sends whole blocks
straight to the card. Without that sync a save would be about 2 ms shorter.
The folder's entry would also be written less often, so a power cut would be
less likely to hit it.

A sync is still needed:

- after the header, at the start
- at the stop
- after the file has been opened again
- when the 8 MB couldn't be reserved, or are used up

This changes when a save counts as safe, so it should be decided and tested
separately from step 2.

## How to check it

On a computer, with ESP-IDF's real driver code and a pretend card:

- refused blocks at the first, a middle and the last place
- a card that is busy for 1.9 seconds, and for longer than 2
- a card that goes silent in the middle of a write
- errors that only show in the status after the write

On a Cardputer:

- The speed test above. The goal is 13 ms or less at 80 MHz.
- The failure test of 16 December
  ([SD card pauses](cardputer_port.md#sd-card-pauses)): every file whole,
  with a matching checksum.
- 30 plain restarts and 12 in the middle of a recording.
- Free memory during a recording, before and after.
- GSR noise during a recording, before and after. Bigger pieces change when
  the card draws current.
- More than one card, including the one with the 0.87-second first saves.

Keep it only if every file comes back whole and the goal is met.

## Before starting

- **See if Espressif has fixed it.** Their driver may have improved by then.
  Other people have reported slow writes too, though for other reasons:
  [10940](https://github.com/espressif/esp-idf/issues/10940),
  [16909](https://github.com/espressif/esp-idf/issues/16909),
  [19387](https://github.com/espressif/esp-idf/issues/19387). They give
  [the time each message costs](https://docs.espressif.com/projects/esp-idf/en/v5.5/esp32s3/api-reference/peripherals/spi_master.html).
- **The licence.** The trial version has no SdFat code in it.
  [SdFat](https://github.com/greiman/SdFat) is under the MIT licence, so
  parts could be copied as long as its notice stays with them.

## The trial version

This is the code that was timed. It was only used for writes of several
blocks, and leaves out everything listed in step 2.

```c
static spi_device_handle_t dev;  // a second user of the card's SPI bus, 20 MHz, no CS pin of its own
static gpio_num_t cs_pin;
static uint8_t *tx[2], *rx;      // LEN bytes each, from heap_caps_malloc(LEN, MALLOC_CAP_DMA)
enum { PAD = 3, AT = PAD + 1, LEN = 528 };  // the data starts on a 4-byte boundary

static esp_err_t xfer(const void* out, void* in, size_t n) {
    spi_transaction_t t = {.length = n * 8, .tx_buffer = out, .rx_buffer = in};
    return spi_device_polling_transmit(dev, &t);
}

// Waits until the card's line is at 1 again.
static esp_err_t ready(int ms) {
    static WORD_ALIGNED_ATTR DRAM_ATTR uint8_t ff[16] = {
        255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255};
    WORD_ALIGNED_ATTR uint8_t in[16];
    int64_t end = esp_timer_get_time() + ms * 1000LL;
    do {
        esp_err_t e = xfer(ff, in, 16);
        if(e) return e;
        if(in[15] == 0xff) return ESP_OK;
    } while(esp_timer_get_time() < end);
    return ESP_ERR_TIMEOUT;
}

// One block as it goes out: start mark, data, checksum, room for the answer.
static void fill(uint8_t* b, const uint8_t* d) {
    memset(b, 0xff, AT);
    b[PAD] = 0xfc;
    memcpy(b + AT, d, 512);
    uint16_t crc = esp_rom_crc16_be(UINT16_MAX, d, 512) ^ UINT16_MAX;
    b[AT + 512] = crc >> 8;
    b[AT + 513] = crc;
    memset(b + AT + 514, 0xff, LEN - AT - 514);
}

esp_err_t fast_write(sdmmc_command_t* cmd) {
    WORD_ALIGNED_ATTR uint8_t c[20];
    memset(c, 0xff, sizeof c);
    c[0] = 0x40 | cmd->opcode;
    c[1] = cmd->arg >> 24;
    c[2] = cmd->arg >> 16;
    c[3] = cmd->arg >> 8;
    c[4] = cmd->arg;
    c[5] = (crc7(c, 5) << 1) | 1;  // the SD card's 7-bit checksum
    spi_device_acquire_bus(dev, portMAX_DELAY);
    gpio_set_level(cs_pin, 0);
    esp_err_t e = ready(40);
    if(!e) e = xfer(c, c, 16);
    int r1 = 0xff;
    for(int i = 7; i < 16 && r1 == 0xff; i++)
        if(!(c[i] & 0x80)) r1 = c[i];
    if(!e && r1 != 0) e = r1 == 0xff ? ESP_ERR_TIMEOUT : ESP_ERR_INVALID_RESPONSE;
    const uint8_t* d = cmd->data;
    size_t n = cmd->datalen / 512;
    int now = 0;
    if(!e) fill(tx[0], d);
    for(size_t i = 0; i < n && !e; i++, now ^= 1) {
        spi_transaction_t t = {.length = LEN * 8, .tx_buffer = tx[now], .rx_buffer = rx};
        e = spi_device_polling_start(dev, &t, portMAX_DELAY);
        if(e) break;
        if(i + 1 < n) fill(tx[now ^ 1], d + (i + 1) * 512);
        e = spi_device_polling_end(dev, portMAX_DELAY);
        if(e) break;
        if((rx[AT + 514] & 0x1f) != 0x05) e = ESP_ERR_INVALID_RESPONSE;  // refused
        else if(rx[LEN - 1] != 0xff) e = ready(cmd->timeout_ms);
    }
    if(!e) {
        WORD_ALIGNED_ATTR uint8_t stop[4] = {0xfd, 0xff, 0xff, 0xff};
        e = xfer(stop, NULL, 2);
        if(!e) e = ready(cmd->timeout_ms);
    }
    gpio_set_level(cs_pin, 1);
    WORD_ALIGNED_ATTR uint8_t one[4] = {0xff};
    xfer(one, NULL, 1);  // the card lets go of its line
    spi_device_release_bus(dev);
    cmd->response[0] = r1;
    return e;
}
```
