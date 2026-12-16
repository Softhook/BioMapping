// Host tests for how the Cardputer talks to its SD card: card_command() and
// unstick_card() in cardputer/src/sd_cardputer.cpp, with ESP-IDF's real SD
// card driver (vendor/esp_sd/) and a pretend card.
//
// sd_cardputer.cpp itself needs the Cardputer's libraries, so run_tests.sh
// cuts those two functions and the busy limit out of it, into
// build/card_driver_cut.inc.
//
// The pretend card takes every byte the driver sends and answers as a real
// card does in SPI mode, as far as the driver can tell:
//   - while it stores a block its line is at 0, and it takes no commands;
//   - in the middle of a write of several blocks it waits for the next block
//     or the stop mark. Any other command is "illegal", or gets no answer,
//     until the card is started again;
//   - an error in what it stored shows in its status, once: asking clears it.

#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include <deque>
#include <initializer_list>
#include <string>
#include <vector>

#include <driver/sdspi_host.h>
#include <sd_protocol_defs.h>
#include <sdmmc_cmd.h>

extern "C" {
int64_t g_now_us = 0;
uint8_t sdspi_crc7(const uint8_t* data, size_t len);
uint16_t sdspi_crc16(const uint8_t* data, size_t len);
}

// ── The pretend card ───────────────────────────────────────────────────

static const size_t BLOCK = 512;
static const int64_t STORES_US = 300;  // what one block normally takes

enum class Stuck { SaysIllegal, SaysNothing };

struct PretendCard {
    // What the test asks for.
    Stuck   stuck = Stuck::SaysIllegal;  // how it behaves when stuck
    bool    dead = false;                // never answers again
    int     slow_block = 0;              // this block of a write (1 = first) ...
    int64_t slow_us = 0;                 // ... takes this long
    bool    garble_command = false;      // the next write command arrives damaged
    int     refuse_block = 0;            // this block is turned down
    int     error_after = 0;             // an error shows once this many blocks are in

    // What the test looks at.
    std::vector<uint8_t> stored = std::vector<uint8_t>(BLOCK * 1024, 0);
    std::string commands;     // all it heard, even if refused, such as " 25 13"
    int starts = 0;           // times it was told to start again
    int starts_while_busy = 0;

    bool selected = false;
    std::deque<uint8_t> answer;
    std::vector<uint8_t> command;

    bool busy() const { return g_now_us < busy_until; }

    // One byte each way.
    uint8_t swap(uint8_t in) {
        if(dead || !selected) return 0xff;
        uint8_t out = busy() ? 0x00 : 0xff;
        if(!answer.empty()) {
            out = answer.front();
            answer.pop_front();
        }
        if(busy()) {
            take_command_byte(in);
        } else if(in_block) {
            block.push_back(in);
            if(block.size() == BLOCK + 2) store_block();
        } else if(writing && command.empty() && (in == 0xfc || in == 0xfe)) {
            in_block = true;
        } else if(writing && command.empty() && in == 0xfd) {
            writing = false;
            answer.push_back(0xff);
            busy_until = g_now_us + STORES_US;
        } else {
            take_command_byte(in);
        }
        return out;
    }

private:
    bool idle = true, next_is_app = false;
    bool writing = false, several = false, in_block = false;
    std::vector<uint8_t> block;
    uint32_t place = 0;
    int blocks_in = 0;
    int64_t busy_until = 0;
    uint8_t error = 0;

    void store_block() {
        in_block = false;
        blocks_in++;
        if(blocks_in == refuse_block) {
            block.clear();
            answer.push_back(0xeb);  // "the checksum is wrong"
            return;
        }
        memcpy(&stored[place++ * BLOCK], block.data(), BLOCK);
        block.clear();
        answer.push_back(0xe5);  // taken
        busy_until = g_now_us + (blocks_in == slow_block ? slow_us : STORES_US);
        if(blocks_in == error_after) error = 0x04;
        if(!several) writing = false;
    }

    void say(std::initializer_list<uint8_t> bytes) {
        answer.push_back(0xff);
        answer.insert(answer.end(), bytes);
    }

    void say_data(std::initializer_list<uint8_t> bytes, size_t len) {
        std::vector<uint8_t> d(bytes);
        d.resize(len, 0);
        say({0xfe});
        answer.insert(answer.end(), d.begin(), d.end());
        uint16_t crc = sdspi_crc16(d.data(), d.size());
        uint8_t c[2];
        memcpy(c, &crc, 2);
        answer.insert(answer.end(), c, c + 2);
    }

    void take_command_byte(uint8_t in) {
        if(command.empty() && (in & 0xc0) != 0x40) return;
        command.push_back(in);
        if(command.size() < 6) return;
        if(command[5] >> 1 != sdspi_crc7(command.data(), 5)) {  // data, not a command
            command.clear();
            return;
        }
        int number = command[0] & 0x3f;
        uint32_t arg = (uint32_t)command[1] << 24 | command[2] << 16 | command[3] << 8 | command[4];
        command.clear();
        if(busy()) {
            if(number == 0) starts_while_busy++;
            return;
        }
        if(number != 0) commands += (next_is_app ? " A" : " ") + std::to_string(number);
        if(number == 0) {
            idle = true;
            writing = next_is_app = false;
            starts++;
            answer.clear();
            say({0x01});
        } else if(writing) {
            if(stuck == Stuck::SaysIllegal) say({0x04});
        } else {
            bool app = next_is_app;
            next_is_app = false;
            app ? app_command(number) : plain_command(number, arg);
        }
    }

    void app_command(int number) {
        switch(number) {
        case 41: idle = false; say({0}); break;
        case 51: say({0}); say_data({0x02, 0x35, 0x80}, 8); break;
        case 13: say({0, 0}); say_data({}, 64); break;
        case 22: say({0}); say_data({}, 4); break;
        default: say({0x04}); break;
        }
    }

    void plain_command(int number, uint32_t arg) {
        uint8_t r = idle ? 1 : 0;
        bool at_start = number == 8 || number == 55 || number == 58 || number == 59;
        if(idle && !at_start) {
            say({0x05});
            return;
        }
        switch(number) {
        case 8: say({r, 0, 0, 1, 0xaa}); break;
        case 55: next_is_app = true; say({r}); break;
        case 58: say({r, 0xc0, 0xff, 0x80, 0}); break;
        case 59: say({r}); break;
        case 16: say({0}); break;
        case 13: say({0, error}); error = 0; break;
        case 9: say({0}); say_data({0x40, 0x0e, 0, 0x32, 0x5b, 0x59, 0, 0, 0x7f, 0xff, 0x7f, 0x80, 0x0a, 0x40, 0, 1}, 16); break;
        case 10: say({0}); say_data({3, 'S', 'D', 'T', 'E', 'S', 'T', '1', 1, 0, 0, 0, 1, 1, 0x6a, 1}, 16); break;
        case 24:
        case 25:
            if(garble_command) {
                garble_command = false;
                say({0x08});  // "the checksum is wrong": nothing is written
                break;
            }
            say({0});
            place = arg;
            blocks_in = 0;
            writing = true;
            several = number == 25;
            break;
        default: say({0x04}); break;
        }
    }
};

static PretendCard card;

// ── What the driver calls ──────────────────────────────────────────────

extern "C" esp_err_t gpio_set_level(gpio_num_t, uint32_t level) {  // only CS
    card.selected = level == 0;
    if(level) {
        card.answer.clear();
        card.command.clear();
    }
    return ESP_OK;
}

extern "C" esp_err_t spi_device_polling_transmit(spi_device_handle_t, spi_transaction_t* t) {
    const uint8_t* out = (t->flags & SPI_TRANS_USE_TXDATA) ? t->tx_data : (const uint8_t*)t->tx_buffer;
    uint8_t* in = (t->flags & SPI_TRANS_USE_RXDATA) ? t->rx_data : (uint8_t*)t->rx_buffer;
    size_t n = t->length / 8;
    g_now_us += 10;
    for(size_t i = 0; i < n; i++) {
        uint8_t got = card.swap(out ? out[i] : 0xff);
        if(in) in[i] = got;
    }
    g_now_us += (int64_t)(n * 8 / 20);  // 20 MHz
    return ESP_OK;
}

extern "C" esp_err_t spi_device_transmit(spi_device_handle_t dev, spi_transaction_t* t) {
    return spi_device_polling_transmit(dev, t);
}

extern "C" uint16_t esp_rom_crc16_be(uint16_t crc, const uint8_t* data, uint32_t len) {
    crc = ~crc;
    while(len--) {
        crc ^= (uint16_t)(*data++ << 8);
        for(int bit = 0; bit < 8; bit++) crc = (uint16_t)((crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1);
    }
    return ~crc;
}

extern "C" esp_err_t sd_pwr_ctrl_set_io_voltage(sd_pwr_ctrl_handle_t, int) {
    return ESP_OK;
}

// ── The Cardputer's own code, cut out of sd_cardputer.cpp ──────────────

static struct {
    void println(const char* line) { ::printf("    log: %s\n", line); }
    __attribute__((format(printf, 2, 3))) void printf(const char* format, ...) {
        va_list args;
        va_start(args, format);
        ::printf("    log: ");
        vprintf(format, args);
        va_end(args);
    }
} Serial;
static sdmmc_card_t* g_card = nullptr;

#include "build/card_driver_cut.inc"

// ── Helpers ────────────────────────────────────────────────────────────

enum class Commands { Ours, DriverOnly };

// A fresh card, started the way the firmware does it.
static void start_fresh(Commands commands = Commands::Ours) {
    static sdmmc_card_t started;
    static sdspi_dev_handle_t handle = -1;
    card = PretendCard();
    if(handle < 0) {
        sdspi_device_config_t slot = SDSPI_DEVICE_CONFIG_DEFAULT();
        assert(sdspi_host_init_device(&slot, &handle) == ESP_OK);
    }
    sdmmc_host_t host = SDSPI_HOST_DEFAULT();
    host.slot = handle;
    host.command_timeout_ms = CARD_BUSY_MS;
    if(commands == Commands::Ours) host.do_transaction = card_command;
    assert(sdmmc_card_init(&host, &started) == ESP_OK);
    g_card = &started;
    card.commands.clear();
    card.starts = 0;
}

static const size_t MOST = 24;  // blocks: 12 KB
alignas(4) static uint8_t sent[BLOCK * MOST + 4];

static esp_err_t write_blocks(size_t place, size_t count, const uint8_t* data = sent) {
    return sdmmc_write_sectors(g_card, data, place, count);
}

static bool is_stored(size_t place, size_t count, const uint8_t* data = sent) {
    return memcmp(&card.stored[place * BLOCK], data, count * BLOCK) == 0;
}

static bool was_asked(const char* command) {
    return (card.commands + " ").find(std::string(" ") + command + " ") != std::string::npos;
}

// Does the card do as it's told? (Sets the block size it already has.)
static bool takes_a_command(void) {
    sdmmc_command_t cmd = {};
    cmd.opcode = MMC_SET_BLOCKLEN;
    cmd.arg = BLOCK;
    cmd.flags = SCF_CMD_AC | SCF_RSP_R1;
    cmd.timeout_ms = 100;
    return g_card->host.do_transaction(g_card->host.slot, &cmd) == ESP_OK;
}

// Leaves the card in the middle of a write of 8 blocks: the fourth takes so
// long that the driver gives up.
static void give_up_mid_write(int64_t slow_ms) {
    card.slow_block = 4;
    card.slow_us = slow_ms * 1000;
    assert(write_blocks(200, 8) != ESP_OK);
    card.slow_block = 0;
}

// ── Tests ──────────────────────────────────────────────────────────────

static void test_writes_arrive(void) {
    printf("Running test_writes_arrive...\n");
    for(size_t count : {(size_t)1, (size_t)8, MOST}) {
        start_fresh();
        assert(write_blocks(50, count) == ESP_OK && is_stored(50, count));
        // One question about the status after a write, not the driver's two.
        assert(card.commands == (count == 1 ? " 24 13" : " 25 13"));
        // From an odd place in memory, where the driver copies them first.
        assert(write_blocks(100, count, sent + 1) == ESP_OK && is_stored(100, count, sent + 1));
    }
    start_fresh(Commands::DriverOnly);
    assert(write_blocks(50, 8) == ESP_OK && is_stored(50, 8));
    assert(card.commands == " 25 13 13");
    printf("  -> Pass\n");
}

static void test_an_error_after_the_write_is_noticed(void) {
    printf("Running test_an_error_after_the_write_is_noticed...\n");
    // The driver alone misses it: this is why card_command() is there.
    start_fresh(Commands::DriverOnly);
    card.error_after = 8;
    assert(write_blocks(80, 8) == ESP_OK);

    start_fresh();
    card.error_after = 8;
    assert(write_blocks(80, 8) != ESP_OK);
    card.error_after = 0;
    assert(write_blocks(80, 8) == ESP_OK);
    printf("  -> Pass\n");
}

static void test_later_status_questions_are_asked(void) {
    printf("Running test_later_status_questions_are_asked...\n");
    start_fresh();
    assert(write_blocks(90, 2) == ESP_OK);
    card.commands.clear();
    assert(sdmmc_get_status(g_card) == ESP_OK);
    assert(sdmmc_get_status(g_card) == ESP_OK);
    assert(card.commands == " 13 13");
    printf("  -> Pass\n");
}

static void test_never_asks_how_many_blocks_arrived(void) {
    printf("Running test_never_asks_how_many_blocks_arrived...\n");
    // The driver asks (command 55, then A22) after every failed write of
    // several blocks, and can crash on the answer: it does here, if
    // card_command() lets the question through. That takes a card that isn't
    // stuck, so one that never took the write.
    start_fresh();
    card.garble_command = true;
    assert(write_blocks(80, 8) != ESP_OK);
    assert(card.commands == " 25 13");
    assert(write_blocks(80, 8) == ESP_OK && is_stored(80, 8));

    start_fresh();
    card.refuse_block = 4;
    assert(write_blocks(80, 8) != ESP_OK);
    card.refuse_block = 0;
    assert(card.commands == " 25 13");
    // Only that question is refused: starting the card needs command 55.
    unstick_card();
    assert(was_asked("55") && was_asked("A41"));
    assert(write_blocks(80, 8) == ESP_OK && is_stored(80, 8));
    printf("  -> Pass\n");
}

static void test_a_slow_card_is_waited_for(void) {
    printf("Running test_a_slow_card_is_waited_for...\n");
    start_fresh();
    card.slow_block = 4;
    card.slow_us = 1900 * 1000;  // the slowest real save so far took 877 ms
    assert(write_blocks(200, 8) == ESP_OK && is_stored(200, 8));
    // One write can end in two waits. Waiting 5 s in all restarts the
    // Cardputer (its watchdog).
    static_assert(2 * CARD_BUSY_MS < 5000, "the watchdog would step in");
    printf("  -> Pass\n");
}

static void test_a_stuck_card_is_started_again(void) {
    printf("Running test_a_stuck_card_is_started_again...\n");
    for(Stuck stuck : {Stuck::SaysIllegal, Stuck::SaysNothing}) {
        start_fresh();
        card.stuck = stuck;
        give_up_mid_write(CARD_BUSY_MS + 500);
        vTaskDelay(1000);
        assert(!card.busy());
        // Without help it stays stuck.
        assert(!takes_a_command());
        assert(card.starts == 0);

        unstick_card();
        assert(card.starts > 0 && takes_a_command());
        assert(write_blocks(200, 8) == ESP_OK && is_stored(200, 8));
        assert(card.starts_while_busy == 0);
    }
    printf("  -> Pass\n");
}

// A card is asked before every recording, so nearly always when all is well.
static void test_a_healthy_card_is_left_alone(void) {
    printf("Running test_a_healthy_card_is_left_alone...\n");
    start_fresh();
    for(int i = 0; i < 3; i++) {
        unstick_card();
        assert(was_asked("13") && card.starts == 0);
        card.commands.clear();
        assert(write_blocks(200 + 8 * i, 8) == ESP_OK && is_stored(200 + 8 * i, 8));
        card.commands.clear();
    }
    printf("  -> Pass\n");
}

static void test_a_busy_card_is_left_alone(void) {
    printf("Running test_a_busy_card_is_left_alone...\n");
    start_fresh();
    give_up_mid_write(CARD_BUSY_MS + 5000);
    assert(card.busy());
    unstick_card();
    assert(card.starts == 0 && card.starts_while_busy == 0);
    // Once it is done, the next try gets it going again.
    while(card.busy()) vTaskDelay(1000);
    unstick_card();
    assert(card.starts > 0);
    assert(write_blocks(200, 8) == ESP_OK && is_stored(200, 8));
    printf("  -> Pass\n");
}

static void test_a_dead_card_stays_a_failure(void) {
    printf("Running test_a_dead_card_stays_a_failure...\n");
    start_fresh();
    give_up_mid_write(CARD_BUSY_MS + 500);
    card.dead = true;
    for(int i = 0; i < 5; i++) {
        vTaskDelay(1000);
        unstick_card();
        assert(write_blocks(200, 8) != ESP_OK);
    }
    printf("  -> Pass\n");
}

int main(void) {
    for(size_t i = 0; i < sizeof(sent); i++) sent[i] = (uint8_t)(i * 13 + i / BLOCK);
    test_writes_arrive();
    test_an_error_after_the_write_is_noticed();
    test_later_status_questions_are_asked();
    test_never_asks_how_many_blocks_arrived();
    test_a_slow_card_is_waited_for();
    test_a_stuck_card_is_started_again();
    test_a_healthy_card_is_left_alone();
    test_a_busy_card_is_left_alone();
    test_a_dead_card_stays_a_failure();
    printf("\nAll card_driver host tests passed!\n");
    return 0;
}
