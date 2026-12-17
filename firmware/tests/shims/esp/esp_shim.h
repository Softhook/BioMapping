#pragma once
// Just enough of ESP-IDF for its SD card driver (vendor/esp_sd/) to be built
// on a computer. Every other header in this folder only includes this one.
// tests/test_card_driver.cpp has the rest: the SPI calls, the CS pin and the
// checksum.

#include <assert.h>
#include <inttypes.h>
#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/param.h>

#ifdef __cplusplus
extern "C" {
#endif

// ── Errors and log lines ───────────────────────────────────────────────

typedef int esp_err_t;
#define ESP_IDF_VERSION_VAL(major, minor, patch) (((major) << 16) | ((minor) << 8) | (patch))
#define ESP_IDF_VERSION ESP_IDF_VERSION_VAL(5, 5, 5)
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NO_MEM 0x101
#define ESP_ERR_INVALID_ARG 0x102
#define ESP_ERR_INVALID_STATE 0x103
#define ESP_ERR_INVALID_SIZE 0x104
#define ESP_ERR_NOT_FOUND 0x105
#define ESP_ERR_NOT_SUPPORTED 0x106
#define ESP_ERR_TIMEOUT 0x107
#define ESP_ERR_INVALID_RESPONSE 0x108
#define ESP_ERR_INVALID_CRC 0x109

static inline const char* esp_err_to_name(esp_err_t e) {
    static char name[16];
    snprintf(name, sizeof(name), "0x%x", (unsigned)e);
    return name;
}

// The driver's log lines are dropped: the tests make it fail on purpose.
#define ESP_LOGE(tag, ...) ((void)(tag))
#define ESP_LOGW(tag, ...) ((void)(tag))
#define ESP_LOGI(tag, ...) ((void)(tag))
#define ESP_LOGD(tag, ...) ((void)(tag))
#define ESP_LOGV(tag, ...) ((void)(tag))
#define ESP_LOG_BUFFER_HEX(tag, data, len)
#define ESP_LOG_BUFFER_HEXDUMP(tag, data, len, level)

#define ESP_GOTO_ON_ERROR(x, label, tag, ...) do { ret = (x); if(ret != ESP_OK) goto label; } while(0)
#define ESP_GOTO_ON_FALSE(ok, err, label, tag, ...) do { if(!(ok)) { ret = (err); goto label; } } while(0)
#define ESP_RETURN_ON_ERROR(x, tag, ...) do { esp_err_t err_ = (x); if(err_ != ESP_OK) return err_; } while(0)
#define ESP_RETURN_ON_FALSE(ok, err, tag, ...) do { if(!(ok)) return (err); } while(0)

// ── Compiler and memory ────────────────────────────────────────────────

#define BIT(n) (1u << (n))
#define BIT64(n) (1ULL << (n))
#define IRAM_ATTR
#define WORD_ALIGNED_ATTR __attribute__((aligned(4)))
#ifndef likely
#define likely(x) (x)
#define unlikely(x) (x)
#endif
#ifndef __containerof
#define __containerof(ptr, type, member) ((type*)((char*)(ptr) - offsetof(type, member)))
#endif

#define MALLOC_CAP_8BIT 4
#define MALLOC_CAP_DMA 8
#define MALLOC_CAP_INTERNAL 16
static inline void* heap_caps_malloc(size_t n, int caps) { (void)caps; return malloc(n); }
static inline void* heap_caps_calloc(size_t count, size_t n, int caps) { (void)caps; return calloc(count, n); }
static inline void* heap_caps_aligned_alloc(size_t align, size_t n, int caps) { (void)align; (void)caps; return malloc(n); }
static inline size_t heap_caps_get_allocated_size(void* p) { (void)p; return 512; }

typedef struct {
    int    extra_heap_caps;
    size_t dma_alignment_bytes;
} esp_dma_mem_info_t;
static inline bool esp_dma_is_buffer_alignment_satisfied(const void* p, size_t n, esp_dma_mem_info_t i) { (void)p; (void)n; (void)i; return true; }
static inline bool esp_ptr_in_dram(const void* p) { (void)p; return true; }
static inline bool esp_ptr_dma_capable(const void* p) { (void)p; return true; }
static inline bool esp_ptr_external_ram(const void* p) { (void)p; return false; }

#define SOC_SPI_PERIPH_NUM 3
#define SOC_SDMMC_PSRAM_DMA_CAPABLE 0
#define SOC_SDMMC_HOST_SUPPORTED 1

// ── Time: a pretend clock that only waiting and SPI traffic move on ────

extern int64_t g_now_us;
static inline int64_t esp_timer_get_time(void) { return g_now_us; }

typedef uint32_t TickType_t;
typedef int BaseType_t;
typedef void* SemaphoreHandle_t;
#define portMAX_DELAY 0xffffffffu
#define portTICK_PERIOD_MS 1
#define portYIELD_FROM_ISR()
#define pdMS_TO_TICKS(ms) (ms)
#define pdTRUE 1
#define pdFALSE 0
static inline void vTaskDelay(TickType_t ticks) { g_now_us += (int64_t)ticks * 1000; }
static inline SemaphoreHandle_t xSemaphoreCreateBinary(void) { return malloc(1); }
static inline void vSemaphoreDelete(SemaphoreHandle_t s) { free(s); }
static inline BaseType_t xSemaphoreTake(SemaphoreHandle_t s, TickType_t t) { (void)s; (void)t; return pdTRUE; }
static inline BaseType_t xSemaphoreGiveFromISR(SemaphoreHandle_t s, BaseType_t* woken) { (void)s; (void)woken; return pdTRUE; }

typedef int shim_lock_t;
#define _lock_t shim_lock_t
#define _lock_acquire(lock) ((void)(lock))
#define _lock_release(lock) ((void)(lock))

// ── Pins ───────────────────────────────────────────────────────────────

typedef int gpio_num_t;
#define GPIO_NUM_NC (-1)
#define GPIO_NUM_13 13
#define GPIO_NUM_MAX 49
typedef struct {
    uint64_t pin_bit_mask;
    int      mode, pull_up_en, pull_down_en, intr_type;
} gpio_config_t;
enum { GPIO_INTR_DISABLE, GPIO_INTR_LOW_LEVEL, GPIO_MODE_INPUT, GPIO_MODE_OUTPUT };
esp_err_t gpio_set_level(gpio_num_t pin, uint32_t level);
static inline int gpio_get_level(gpio_num_t pin) { (void)pin; return 1; }
static inline esp_err_t gpio_config(const gpio_config_t* c) { (void)c; return ESP_OK; }
static inline esp_err_t gpio_intr_disable(gpio_num_t pin) { (void)pin; return ESP_OK; }
static inline esp_err_t gpio_intr_enable(gpio_num_t pin) { (void)pin; return ESP_OK; }
static inline esp_err_t gpio_reset_pin(gpio_num_t pin) { (void)pin; return ESP_OK; }
static inline esp_err_t gpio_isr_handler_add(gpio_num_t pin, void (*isr)(void*), void* arg) { (void)pin; (void)isr; (void)arg; return ESP_OK; }
static inline esp_err_t gpio_isr_handler_remove(gpio_num_t pin) { (void)pin; return ESP_OK; }

// ── SPI ────────────────────────────────────────────────────────────────

typedef int spi_host_device_t;
#define SPI1_HOST 0
#define SPI2_HOST 1
#define SPI3_HOST 2
#define SPI_DMA_CH_AUTO 3
#define SPI_TRANS_USE_RXDATA (1 << 2)
#define SPI_TRANS_USE_TXDATA (1 << 3)
typedef struct shim_spi* spi_device_handle_t;
typedef struct {
    uint32_t flags;
    size_t   length;  // in bits
    size_t   rxlength;
    union { const void* tx_buffer; uint8_t tx_data[4]; };
    union { void* rx_buffer; uint8_t rx_data[4]; };
} spi_transaction_t;
typedef struct {
    int      clock_speed_hz, mode, spics_io_num, queue_size;
    uint16_t duty_cycle_pos;
} spi_device_interface_config_t;
esp_err_t spi_device_polling_transmit(spi_device_handle_t dev, spi_transaction_t* t);
esp_err_t spi_device_transmit(spi_device_handle_t dev, spi_transaction_t* t);
static inline esp_err_t spi_device_acquire_bus(spi_device_handle_t dev, TickType_t wait) { (void)dev; (void)wait; return ESP_OK; }
static inline void spi_device_release_bus(spi_device_handle_t dev) { (void)dev; }
static inline esp_err_t spi_bus_add_device(int host, const spi_device_interface_config_t* c, spi_device_handle_t* dev) { (void)host; (void)c; *dev = (spi_device_handle_t)malloc(1); return ESP_OK; }
static inline esp_err_t spi_bus_remove_device(spi_device_handle_t dev) { free(dev); return ESP_OK; }
static inline esp_err_t spi_device_get_actual_freq(spi_device_handle_t dev, int* khz) { (void)dev; *khz = 20000; return ESP_OK; }

uint16_t esp_rom_crc16_be(uint16_t crc, const uint8_t* data, uint32_t len);

#ifdef __cplusplus
}
#endif
