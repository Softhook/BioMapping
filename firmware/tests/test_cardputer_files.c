// Host tests for the Cardputer's file names, Wi-Fi Files and card queue:
//   cardputer/src/wifi_files_rules.c  CSV filename checks, natural sort, QR,
//                                     JSON escape, DOS timestamps, Apple probes
//   cardputer/src/zip_stream.c        single-pass ZIP streamer and CRC-32
//   cardputer/src/write_queue.c       the bytes waiting for the SD card
//   core/device_name.c                the device's two-word name

#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cardputer/src/wifi_files_rules.h"
#include "cardputer/src/zip_stream.h"
#include "cardputer/src/write_queue.h"
#include "cardputer/src/battery_rules.h"
#include "core/biomap_config.h"
#include "core/device_name.h"
#include "core/eff_short_wordlist.h"

// ── Wi-Fi Files rules & streaming ZIP ───────────────────────────────────

static void test_wifi_filename_validation(void) {
    assert(wifi_files_name_valid("biomap_2026-11-21_14-32-05.csv"));
    assert(wifi_files_name_valid("biomap_2026-11-21_14-32-05_2.CSV"));
    assert(wifi_files_name_valid("a.csv"));

    // Rejected: settings, calibration, hidden/macOS AppleDouble, traversal, non-CSV.
    assert(!wifi_files_name_valid(NULL));
    assert(!wifi_files_name_valid(""));
    assert(!wifi_files_name_valid(".csv"));
    assert(!wifi_files_name_valid("._biomap_2026-11-21_14-32-05.csv"));
    assert(!wifi_files_name_valid("biomap.settings"));
    assert(!wifi_files_name_valid("biomap.cal"));
    assert(!wifi_files_name_valid("wifi.txt"));
    assert(!wifi_files_name_valid("../biomap.csv"));
    assert(!wifi_files_name_valid("sub/biomap.csv"));
    assert(!wifi_files_name_valid("sub\\biomap.csv"));
    assert(!wifi_files_name_valid("foo..bar.csv"));
    assert(!wifi_files_name_valid("bad\"name.csv"));
    assert(!wifi_files_name_valid("bad<name>.csv"));
    assert(!wifi_files_name_valid("line\nbreak.csv"));
    // Name >= WIFI_FILES_MAX_NAME must be rejected.
    char long_name[WIFI_FILES_MAX_NAME + 8];
    memset(long_name, 'a', sizeof(long_name));
    memcpy(long_name + WIFI_FILES_MAX_NAME - 4, ".csv", 5);
    assert(!wifi_files_name_valid(long_name));
    printf("  CSV filename validation: ok\n");
}

static void test_wifi_option_validation(void) {
    int value = -1;
    static const struct {
        const char* name;
        WifiFilesOption option;
    } OPTIONS[] = {
        {"large_ui", WifiFilesOptionLargeUi},
        {"gps_profile", WifiFilesOptionGpsProfile},
        {"super_s", WifiFilesOptionSuperS},
        {"auto_zoom", WifiFilesOptionAutoZoom},
        {"backlight", WifiFilesOptionBacklight},
        {"screen_timeout", WifiFilesOptionScreenTimeout},
        {"sound", WifiFilesOptionSound},
        {"debug_fields", WifiFilesOptionDebugFields},
        {"battery_log", WifiFilesOptionBatteryLog},
        {"intro", WifiFilesOptionIntro},
    };
    for(size_t i = 0; i < sizeof(OPTIONS) / sizeof(OPTIONS[0]); i++) {
        assert(wifi_files_option_from_name(OPTIONS[i].name) == OPTIONS[i].option);
    }
    assert(wifi_files_option_from_name("missing") == WifiFilesOptionUnknown);
    assert(wifi_files_option_from_name(NULL) == WifiFilesOptionUnknown);

    for(int i = 0; i <= 1; i++) {
        char digit[2] = {(char)('0' + i), '\0'};
        assert(wifi_files_option_parse_value(WifiFilesOptionLargeUi, digit, &value));
        assert(value == i);
    }
    assert(wifi_files_option_parse_value(WifiFilesOptionSound, "true", &value) && value == 1);
    assert(wifi_files_option_parse_value(WifiFilesOptionSound, "off", &value) && value == 0);
    assert(!wifi_files_option_parse_value(WifiFilesOptionSound, "yes", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionSound, "", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionUnknown, "1", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionLargeUi, "1", NULL));

    assert(wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "0", &value) &&
           value == GpsNavModelPedestrian);
    assert(wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "6", &value) &&
           value == GpsNavModelFlight);
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "7", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "-1", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "1x", &value));
    assert(!wifi_files_option_parse_value(WifiFilesOptionGpsProfile, "999999999999", &value));

    assert(wifi_files_option_parse_value(WifiFilesOptionScreenTimeout, "0", &value) &&
           value == ScreenTimeout20s);
    assert(wifi_files_option_parse_value(WifiFilesOptionScreenTimeout, "2", &value) &&
           value == ScreenTimeoutOff);
    assert(!wifi_files_option_parse_value(WifiFilesOptionScreenTimeout, "3", &value));
    printf("  web option names and values: ok\n");
}

static int cmp_newest_first(const void* a, const void* b) {
    return wifi_files_name_compare(*(const char* const*)b, *(const char* const*)a);
}

static void test_wifi_name_order(void) {
    // Same second: the first file has no suffix, then _2, _3 ... _10.
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-05.csv",
                                   "biomap_2026-11-21_14-32-05_2.csv") < 0);
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-05_9.csv",
                                   "biomap_2026-11-21_14-32-05_10.csv") < 0);
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-05_10.csv",
                                   "biomap_2026-11-21_14-32-05_10.csv") == 0);
    assert(wifi_files_name_compare("biomap_2026-11-21_14-32-06.csv",
                                   "biomap_2026-11-21_14-32-05_10.csv") > 0);
    assert(wifi_files_name_compare("biomap_2026-12-01_00-00-00.csv",
                                   "biomap_2026-11-30_23-59-59.csv") > 0);

    const char* names[] = {
        "biomap_2026-11-21_14-32-05_10.csv", "biomap_2026-11-20_09-00-00.csv",
        "biomap_2026-11-21_14-32-05.csv",    "biomap_2026-11-21_14-32-05_9.csv",
        "biomap_2026-11-21_14-32-05_2.csv",  "biomap_2026-11-21_15-00-00.csv",
    };
    const char* want[] = {
        "biomap_2026-11-21_15-00-00.csv",    "biomap_2026-11-21_14-32-05_10.csv",
        "biomap_2026-11-21_14-32-05_9.csv",  "biomap_2026-11-21_14-32-05_2.csv",
        "biomap_2026-11-21_14-32-05.csv",    "biomap_2026-11-20_09-00-00.csv",
    };
    qsort(names, 6, sizeof(names[0]), cmp_newest_first);
    for(int i = 0; i < 6; i++) assert(strcmp(names[i], want[i]) == 0);

    // Recording numbers: read from the front, '-' after the digits means an
    // old dated name with no number.
    assert(wifi_files_name_number("biomap_0042_2026-11-21_14-32-05.csv") == 42);
    assert(wifi_files_name_number("biomap_0043_nodate.csv") == 43);
    assert(wifi_files_name_number("biomap_12345_nodate_2.csv") == 12345);
    assert(wifi_files_name_number("biomap_2026-11-21_14-32-05.csv") == 0);
    assert(wifi_files_name_number("biomap_1970-01-01_00-00-03.csv") == 0);
    assert(wifi_files_name_number("biomap_nodate.csv") == 0);
    assert(wifi_files_name_number("walk_0042_x.csv") == 0);
    assert(wifi_files_name_number(NULL) == 0);

    // Mixed dated, undated and old names: the number decides; old names sit
    // below every numbered one.
    const char* mixed[] = {
        "biomap_0009_nodate.csv",           "biomap_2026-11-21_14-32-05.csv",
        "biomap_0011_2026-11-22_09-00-00.csv", "biomap_0010_2026-11-21_18-00-00.csv",
        "biomap_1970-01-01_00-00-03.csv",   "biomap_0012_nodate.csv",
    };
    const char* mixed_want[] = {
        "biomap_0012_nodate.csv",           "biomap_0011_2026-11-22_09-00-00.csv",
        "biomap_0010_2026-11-21_18-00-00.csv", "biomap_0009_nodate.csv",
        "biomap_2026-11-21_14-32-05.csv",   "biomap_1970-01-01_00-00-03.csv",
    };
    qsort(mixed, 6, sizeof(mixed[0]), cmp_newest_first);
    for(int i = 0; i < 6; i++) assert(strcmp(mixed[i], mixed_want[i]) == 0);
    // More than four digits once past 9999 still sorts as a number.
    assert(wifi_files_name_compare("biomap_10000_nodate.csv", "biomap_9999_nodate.csv") > 0);

    // ZIP date: found after the number; "nodate" falls back to 1980-01-01.
    uint16_t dd = 0, dtm = 0;
    wifi_files_dos_datetime_from_name("biomap_0042_2026-11-21_14-32-06.csv", &dd, &dtm);
    assert(dd == (uint16_t)(((2026 - 1980) << 9) | (11 << 5) | 21));
    assert(dtm == (uint16_t)((14 << 11) | (32 << 5) | 3));
    wifi_files_dos_datetime_from_name("biomap_0043_nodate.csv", &dd, &dtm);
    assert(dd == (uint16_t)((1 << 5) | 1) && dtm == 0);
    printf("  Newest-first name order (numbers, nodate, _10 after _9): ok\n");
}

// Apple's sign-in check is answered "Success" only for a device whose
// pop-up has opened, so the pop-up still opens on joining.
static void test_wifi_apple_sign_in(void) {
    // Apple's page names, on any address.
    assert(wifi_files_is_apple_probe("captive.apple.com", "/hotspot-detect.html"));
    assert(wifi_files_is_apple_probe(NULL, "/hotspot-detect.html"));
    assert(wifi_files_is_apple_probe("", "/library/test/success.html"));
    // Any page on an address Apple devices check, in any letter case.
    assert(wifi_files_is_apple_probe("captive.apple.com", "/"));
    assert(wifi_files_is_apple_probe("www.thinkdifferent.us", "/a1b2c/d3e4/f5g6.html"));
    assert(wifi_files_is_apple_probe("WWW.AppleIPhoneCell.com", "/x.html"));
    assert(wifi_files_is_apple_probe("www.apple.com:80", "/"));
    // Not Apple's check: our own page, other devices' checks, look-alikes.
    assert(!wifi_files_is_apple_probe("192.168.4.1", "/"));
    assert(!wifi_files_is_apple_probe("connectivitycheck.gstatic.com", "/generate_204"));
    assert(!wifi_files_is_apple_probe("www.msftconnecttest.com", "/connecttest.txt"));
    assert(!wifi_files_is_apple_probe("captive.apple.com.evil.net", "/"));
    assert(!wifi_files_is_apple_probe("apple.com", "/"));
    assert(!wifi_files_is_apple_probe("192.168.4.1", "/hotspot-detect.html/x"));
    assert(!wifi_files_is_apple_probe(NULL, NULL));

    // User agents as logged from a Mac on 2026-11-22.
    assert(wifi_files_client_kind("CaptiveNetworkSupport-491.120.4 wispr") ==
           WifiFilesClientAppleCheck);
    assert(wifi_files_client_kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                                  "AppleWebKit/605.1.15 (KHTML, like Gecko)") ==
           WifiFilesClientApplePopup);
    assert(wifi_files_client_kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                                  "AppleWebKit/537.36 (KHTML, like Gecko) "
                                  "Chrome/131.0.0.0 Safari/537.36") == WifiFilesClientBrowser);
    assert(wifi_files_client_kind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
                                  "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148") ==
           WifiFilesClientApplePopup);
    assert(wifi_files_client_kind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
                                  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 "
                                  "Mobile/15E148 Safari/604.1") == WifiFilesClientBrowser);
    assert(wifi_files_client_kind("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
                                  "(KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile") ==
           WifiFilesClientBrowser);
    assert(wifi_files_client_kind("") == WifiFilesClientBrowser);
    assert(wifi_files_client_kind(NULL) == WifiFilesClientBrowser);

    WifiFilesReleased r;
    wifi_files_released_clear(&r);
    const uint32_t mac_ip = 0x0204A8C0u;  // 192.168.4.2
    assert(!wifi_files_released_has(&r, mac_ip));
    wifi_files_released_add(&r, mac_ip);
    wifi_files_released_add(&r, mac_ip);  // twice: kept once
    assert(wifi_files_released_has(&r, mac_ip) && r.count == 1);
    wifi_files_released_add(&r, 0);  // no address: ignored
    assert(r.count == 1);

    // Full: the oldest makes way, the newest are all kept.
    for(uint32_t i = 0; i < WIFI_FILES_MAX_RELEASED; i++) wifi_files_released_add(&r, 100 + i);
    assert(!wifi_files_released_has(&r, mac_ip));
    for(uint32_t i = 0; i < WIFI_FILES_MAX_RELEASED; i++) assert(wifi_files_released_has(&r, 100 + i));
    assert(r.count == WIFI_FILES_MAX_RELEASED);

    wifi_files_released_clear(&r);  // hotspot off: everyone gets the pop-up again
    assert(!wifi_files_released_has(&r, 100));
    printf("  Apple sign-in check, released devices: ok\n");
}

static int word_index(const char* word, size_t len) {
    for(int i = 0; i < EFF_SHORT_WORDLIST_COUNT; i++) {
        if(strlen(eff_short_wordlist[i]) == len &&
           strncmp(word, eff_short_wordlist[i], len) == 0) {
            return i;
        }
    }
    return -1;
}

// Splits a name into its two words, trying every dash ("yo-yo" has its own).
static bool split_name(const char* name, int* first, int* second) {
    size_t len = strlen(name);
    for(size_t i = 0; i < len; i++) {
        if(name[i] != '-') continue;
        *first = word_index(name, i);
        *second = word_index(name + i + 1, len - i - 1);
        if(*first >= 0 && *second >= 0) return true;
    }
    return false;
}

static void test_device_name(void) {
    char name[DEVICE_NAME_MAX];

    // Two real Cardputers (their "# HardwareAddress" lines). Changing the
    // word list or the shuffle renames every Cardputer, so it has to fail
    // here first.
    const uint8_t a[6] = {0x70, 0xAF, 0x09, 0xDF, 0x3E, 0x5C};
    device_name_format(a, name, sizeof(name));
    assert(strcmp(name, "scary-cozy") == 0);
    const uint8_t b[6] = {0x70, 0xAF, 0x09, 0xDF, 0x2C, 0x6C};
    device_name_format(b, name, sizeof(name));
    assert(strcmp(name, "pager-bony") == 0);
    // The next address up shares neither word.
    const uint8_t c[6] = {0x70, 0xAF, 0x09, 0xDF, 0x3E, 0x5D};
    device_name_format(c, name, sizeof(name));
    assert(strcmp(name, "debt-omen") == 0);
    device_name_format(NULL, name, sizeof(name));  // all zeros
    assert(strcmp(name, "lure-fruit") == 0);

    // Over 200,000 addresses: the name always fits, is two words from the
    // list, and every word turns up both first and second.
    static bool first_used[EFF_SHORT_WORDLIST_COUNT];
    static bool second_used[EFF_SHORT_WORDLIST_COUNT];
    for(uint32_t n = 0; n < 200000; n++) {
        const uint8_t mac[6] = {0x70, 0xAF, 0x09, (uint8_t)(n >> 16),
                                (uint8_t)(n >> 8), (uint8_t)n};
        device_name_format(mac, name, sizeof(name));
        assert(strlen(name) < DEVICE_NAME_MAX);
        int w1 = -1, w2 = -1;
        assert(split_name(name, &w1, &w2));
        first_used[w1] = true;
        second_used[w2] = true;
    }
    for(int i = 0; i < EFF_SHORT_WORDLIST_COUNT; i++) {
        assert(first_used[i] && second_used[i]);
    }

    // A buffer that is too small is cut short but always NUL-terminated.
    char tiny[8];
    device_name_format(a, tiny, sizeof(tiny));
    assert(strcmp(tiny, "scary-c") == 0);
    printf("  device name: ok\n");
}

static void test_wifi_qr_size_json(void) {
    char buf[96];
    char qr[96];
    wifi_files_format_wifi_qr("scary-cozy", NULL, qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:nopass;S:scary-cozy;;") == 0);
    wifi_files_format_wifi_qr("scary-cozy", "", qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:nopass;S:scary-cozy;;") == 0);

    // With a password the QR code asks for a WPA network.
    wifi_files_format_wifi_qr("scary-cozy", "k7mp2xqa9d", qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:WPA;S:scary-cozy;P:k7mp2xqa9d;;") == 0);

    // Special characters in SSID and password are escaped per Wi-Fi QR spec.
    wifi_files_format_wifi_qr("A;B:C,D\\E", NULL, qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:nopass;S:A\\;B\\:C\\,D\\\\E;;") == 0);
    wifi_files_format_wifi_qr("S", "p;w", qr, sizeof(qr));
    assert(strcmp(qr, "WIFI:T:WPA;S:S;P:p\\;w;;") == 0);

    // A buffer that is too small is cut short but always NUL-terminated.
    char tiny[12];
    wifi_files_format_wifi_qr("scary-cozy", "k7mp2xqa9d", tiny, sizeof(tiny));
    assert(strlen(tiny) < sizeof(tiny));

    wifi_files_format_size(0, buf, sizeof(buf));
    assert(strcmp(buf, "0 B") == 0);
    wifi_files_format_size(512, buf, sizeof(buf));
    assert(strcmp(buf, "512 B") == 0);
    wifi_files_format_size(1536, buf, sizeof(buf));
    assert(strcmp(buf, "1.5 KB") == 0);
    wifi_files_format_size(2 * 1024 * 1024 + 512 * 1024, buf, sizeof(buf));
    assert(strcmp(buf, "2.5 MB") == 0);

    wifi_files_json_escape("a\"b\\c\n", buf, sizeof(buf));
    assert(strcmp(buf, "a\\\"b\\\\c\\u000a") == 0);
    // Too little room: it stops before an escape rather than cutting it in
    // half, which would break the whole list on the phone.
    char small[4];
    assert(wifi_files_json_escape("ab\"c", small, sizeof(small)) == 2);
    assert(strcmp(small, "ab") == 0);
    char small2[8];
    assert(wifi_files_json_escape("ab\nc", small2, sizeof(small2)) == 2);
    assert(strcmp(small2, "ab") == 0);

    uint16_t d = 0, t = 0;
    wifi_files_dos_datetime_from_name("biomap_2026-11-21_14-32-06.csv", &d, &t);
    assert(d == (((2026u - 1980u) << 9) | (11u << 5) | 21u));
    assert(t == ((14u << 11) | (32u << 5) | (6u >> 1)));

    // 1970 (GPS clock not set) and impossible dates fall back to 1980-01-01 00:00:00.
    wifi_files_dos_datetime_from_name("biomap_1970-01-01_00-00-00.csv", &d, &t);
    assert(d == ((1u << 5) | 1u) && t == 0u);
    wifi_files_dos_datetime_from_name("biomap_2026-02-30_12-00-00.csv", &d, &t);
    assert(d == ((1u << 5) | 1u) && t == 0u);
    wifi_files_dos_datetime_from_name("biomap_2024-02-29_12-00-00.csv", &d, &t);
    assert(d == (((2024u - 1980u) << 9) | (2u << 5) | 29u));
    printf("  QR, size, JSON escape, DOS datetime: ok\n");
}

typedef struct {
    uint8_t* data;
    size_t   len;
    size_t   cap;
} MemSink;

static bool mem_sink_write(void* ctx, const uint8_t* data, size_t len) {
    MemSink* s = (MemSink*)ctx;
    if(s->len + len > s->cap) return false;
    memcpy(s->data + s->len, data, len);
    s->len += len;
    return true;
}

static uint16_t rd_le16(const uint8_t* p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static uint32_t rd_le32(const uint8_t* p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void test_zip_stream_empty_and_multi(void) {
    uint8_t out[4096];
    MemSink sink = {out, 0, sizeof(out)};
    ZipStreamEntry entries[4];
    ZipStream zs;

    // 1. Empty archive = 22-byte EOCD.
    assert(zip_stream_calc_total_size(NULL, 0) == 22);
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    assert(zip_stream_finish(&zs));
    assert(sink.len == 22 && zs.bytes_written == 22);
    assert(rd_le32(out) == 0x06054B50u);
    assert(rd_le16(out + 8) == 0 && rd_le16(out + 10) == 0);

    // 2. Two files with known payloads ("123456789" has standard CRC-32 0xCBF43926).
    const char* f1_name = "biomap_2026-11-21_14-32-06.csv";
    const char* f1_data = "123456789";
    const char* f2_name = "empty.csv";
    memset(entries, 0, sizeof(entries));
    strcpy(entries[0].name, f1_name);
    entries[0].size = 9;
    strcpy(entries[1].name, f2_name);
    entries[1].size = 0;

    uint64_t expected_total = zip_stream_calc_total_size(entries, 2);
    assert(zip_stream_fits_zip32(expected_total, 2));
    // Guard against WebServer's 32-bit CONTENT_LENGTH_UNKNOWN / _NOT_SET sentinels.
    assert(zip_stream_fits_zip32(0x7FFFFFFFULL, 1));
    assert(!zip_stream_fits_zip32(0x80000000ULL, 1));
    assert(!zip_stream_fits_zip32(0xFFFFFFFEULL, 1));
    assert(!zip_stream_fits_zip32(0xFFFFFFFFULL, 1));

    sink.len = 0;
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    uint16_t d = 0, t = 0;
    wifi_files_dos_datetime_from_name(f1_name, &d, &t);

    // Stream file 1 in two chunks to test incremental CRC-32.
    assert(zip_stream_begin_file(&zs, f1_name, 9, d, t));
    assert(zip_stream_write_data(&zs, (const uint8_t*)f1_data, 4));
    assert(zip_stream_write_data(&zs, (const uint8_t*)f1_data + 4, 5));
    // Reject extra bytes past expected_size.
    assert(!zip_stream_write_data(&zs, (const uint8_t*)"X", 1));
    assert(zip_stream_end_file(&zs));

    // Stream empty file 2.
    assert(zip_stream_begin_file(&zs, f2_name, 0, 0x0021u, 0x0000u));
    assert(zip_stream_end_file(&zs));

    assert(zip_stream_finish(&zs));
    assert(sink.len == (size_t)expected_total);
    assert(zs.bytes_written == (uint32_t)expected_total);

    // Check Local File Header 1 + payload + Data Descriptor 1.
    size_t n1 = strlen(f1_name);
    assert(rd_le32(out + 0) == 0x04034B50u);
    assert(rd_le16(out + 6) == 0x0808u);  // bit 3 + UTF-8
    assert(rd_le16(out + 26) == n1);
    assert(memcmp(out + 30, f1_name, n1) == 0);
    assert(memcmp(out + 30 + n1, f1_data, 9) == 0);
    size_t dd1 = 30 + n1 + 9;
    assert(rd_le32(out + dd1) == 0x08074B50u);
    assert(rd_le32(out + dd1 + 4) == 0xCBF43926u);  // standard CRC-32("123456789")
    assert(rd_le32(out + dd1 + 8) == 9u);
    assert(rd_le32(out + dd1 + 12) == 9u);

    // Check EOCD points cleanly to Central Directory with 2 entries.
    size_t eocd = sink.len - 22;
    assert(rd_le32(out + eocd) == 0x06054B50u);
    assert(rd_le16(out + eocd + 8) == 2 && rd_le16(out + eocd + 10) == 2);
    uint32_t cd_size = rd_le32(out + eocd + 12);
    uint32_t cd_off = rd_le32(out + eocd + 16);
    assert(cd_off + cd_size == eocd);
    assert(rd_le32(out + cd_off) == 0x02014B50u);
    assert(rd_le32(out + cd_off + 16) == 0xCBF43926u);
    assert(rd_le32(out + cd_off + 42) == 0u);  // local_header_offset of file 1

    // Short-write guard: ending a file before expected_size bytes fails.
    sink.len = 0;
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    assert(zip_stream_begin_file(&zs, "short.csv", 10, 0x0021u, 0));
    assert(zip_stream_write_data(&zs, (const uint8_t*)"1234", 4));
    assert(!zip_stream_end_file(&zs));

    // Write the 2-file ZIP to build/test_zip_stream.zip so run_tests.sh can
    // also cross-check it with Python's standard zipfile module if desired.
    sink.len = 0;
    zip_stream_init(&zs, mem_sink_write, &sink, entries, 4);
    assert(zip_stream_begin_file(&zs, f1_name, 9, d, t));
    assert(zip_stream_write_data(&zs, (const uint8_t*)f1_data, 9));
    assert(zip_stream_end_file(&zs));
    assert(zip_stream_begin_file(&zs, f2_name, 0, 0x0021u, 0));
    assert(zip_stream_end_file(&zs));
    assert(zip_stream_finish(&zs));
    FILE* fp = fopen("build/test_zip_stream.zip", "wb");
    if(fp) {
        assert(fwrite(out, 1, sink.len, fp) == sink.len);
        fclose(fp);
    }
    printf("  Store-mode streaming ZIP (exact length, CRC-32, EOCD): ok\n");
}

// ── Write queue ─────────────────────────────────────────────────────────

// Bytes come out in the order they went in, across the end of the memory,
// whatever sizes they are put in and written out in.
static void test_write_queue_order(void) {
    uint8_t mem[100];
    WriteQueue q;
    write_queue_init(&q, mem, sizeof(mem));
    unsigned seed = 1;
    uint8_t next_in = 0, next_out = 0;
    size_t total_in = 0, total_out = 0;
    for(int round = 0; round < 5000; round++) {
        seed = seed * 1103515245u + 12345u;
        uint8_t chunk[60];
        size_t n = (seed >> 16) % sizeof(chunk);
        for(size_t i = 0; i < n; i++) chunk[i] = (uint8_t)(next_in + i);
        size_t took = write_queue_put(&q, chunk, n);
        assert(took <= n && q.count <= sizeof(mem));
        next_in = (uint8_t)(next_in + took);
        total_in += took;
        // Write out some of it, one piece at a time.
        size_t want = (seed >> 8) % 80;
        while(want > 0) {
            const uint8_t* p;
            size_t m = write_queue_peek(&q, &p);
            if(m == 0) break;
            assert(p >= mem && p + m <= mem + sizeof(mem));  // never past the end
            if(m > want) m = want;
            for(size_t i = 0; i < m; i++) assert(p[i] == (uint8_t)(next_out + i));
            next_out = (uint8_t)(next_out + m);
            total_out += m;
            write_queue_drop(&q, m);
            want -= m;
        }
        assert(total_in - total_out == q.count);
    }
    assert(total_in > 10000);
    printf("  order kept across the end of the memory: ok\n");
}

static void test_write_queue_full_and_clear(void) {
    uint8_t mem[16];
    WriteQueue q;
    write_queue_init(&q, mem, sizeof(mem));
    const char* text = "abcdefghijklmnopqrstuvwxyz";
    assert(write_queue_put(&q, text, 10) == 10);
    assert(write_queue_put(&q, text + 10, 10) == 6);  // only what fits
    assert(write_queue_put(&q, text, 1) == 0);
    const uint8_t* p;
    assert(write_queue_peek(&q, &p) == 16 && memcmp(p, text, 16) == 0);
    write_queue_drop(&q, 12);
    assert(write_queue_put(&q, "XYZ", 3) == 3);  // lands at the start
    assert(write_queue_peek(&q, &p) == 4 && memcmp(p, "mnop", 4) == 0);
    write_queue_drop(&q, 4);
    assert(write_queue_peek(&q, &p) == 3 && memcmp(p, "XYZ", 3) == 0);
    write_queue_drop(&q, 99);  // no more than is waiting
    assert(q.count == 0 && write_queue_peek(&q, &p) == 0);
    write_queue_put(&q, text, 5);
    write_queue_clear(&q);
    assert(q.count == 0 && write_queue_peek(&q, &p) == 0);
    printf("  full queue takes only what fits; drop and clear: ok\n");
}

int main(void) {
    printf("Wi-Fi Files & ZIP stream:\n");
    test_wifi_filename_validation();
    test_wifi_option_validation();
    test_wifi_name_order();
    test_device_name();
    test_wifi_qr_size_json();
    test_wifi_apple_sign_in();
    test_zip_stream_empty_and_multi();
    printf("Write queue:\n");
    test_write_queue_order();
    test_write_queue_full_and_clear();
    printf("All Cardputer files tests passed.\n");
    return 0;
}
