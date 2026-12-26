// emit_contract_artifacts.c — emit real compiled firmware wire/CSV artifacts
// into build/contract/ so the visualiser (JS) and collector (Python) can verify
// they parse the exact bytes the firmware produces, instead of regex-scraping C.
//
// Usage: ./build/emit_contract_artifacts [out_dir]
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "core/biomap_config.h"
#include "core/biomap_format.h"
#include "core/sd_logger.h"

typedef struct {
    const char* out_path;
    FILE*       fp;
    uint32_t    tick_ms;
} FilePlat;

static SdOpenResult fp_open_new(void* ctx, const char* name) {
    (void)name;
    FilePlat* p = ctx;
    p->fp = fopen(p->out_path, "wb+");
    return p->fp ? SdOpenOk : SdOpenFailed;
}

static size_t fp_write(void* ctx, const void* data, size_t len) {
    FilePlat* p = ctx;
    return fwrite(data, 1, len, p->fp);
}

static bool fp_sync(void* ctx) {
    FilePlat* p = ctx;
    return fflush(p->fp) == 0;
}

static bool fp_seek(void* ctx, uint32_t pos) {
    FilePlat* p = ctx;
    return fseek(p->fp, (long)pos, SEEK_SET) == 0;
}

static bool fp_truncate(void* ctx) {
    FilePlat* p = ctx;
    if(fflush(p->fp) != 0) return false;
    long pos = ftell(p->fp);
    if(pos < 0) return false;
    return ftruncate(fileno(p->fp), (off_t)pos) == 0;
}

static void fp_close(void* ctx) {
    FilePlat* p = ctx;
    if(p->fp) {
        fclose(p->fp);
        p->fp = NULL;
    }
}

static bool fp_remove(void* ctx, const char* name) {
    (void)name;
    FilePlat* p = ctx;
    return remove(p->out_path) == 0;
}

static uint32_t fp_now_ms(void* ctx) {
    FilePlat* p = ctx;
    p->tick_ms += 10;
    return p->tick_ms;
}

static SdLogger* make_logger(FilePlat* p, const char* out_path) {
    *p = (FilePlat){.out_path = out_path, .fp = NULL, .tick_ms = 1000};
    SdPlatform plat = {
        .ctx = p,
        .open_new = fp_open_new,
        .write = fp_write,
        .sync = fp_sync,
        .seek = fp_seek,
        .truncate = fp_truncate,
        .close = fp_close,
        .remove = fp_remove,
        .now_ms = fp_now_ms,
    };
    return sd_logger_create(&plat, 0);
}

static void write_bytes(const char* path, const uint8_t* data, size_t len) {
    FILE* fp = fopen(path, "wb");
    if(!fp) {
        fprintf(stderr, "failed to open %s: %s\n", path, strerror(errno));
        exit(1);
    }
    if(fwrite(data, 1, len, fp) != len || fclose(fp) != 0) {
        fprintf(stderr, "failed to write %s\n", path);
        exit(1);
    }
}

static void join_path(char* out, size_t cap, const char* dir, const char* file) {
    int n = snprintf(out, cap, "%s/%s", dir, file);
    if(n < 0 || (size_t)n >= cap) {
        fprintf(stderr, "path too long\n");
        exit(1);
    }
}

static void append_row_checked(SdLogger* logger, const char* row, int len) {
    if(len <= 0 || !sd_logger_batch_append(logger, row, (size_t)len)) {
        fprintf(stderr, "failed to append row\n");
        exit(1);
    }
}

int main(int argc, char** argv) {
    const char* out_dir = argc > 1 ? argv[1] : "build/contract";
    if(mkdir(out_dir, 0755) != 0 && errno != EEXIST) {
        fprintf(stderr, "failed to mkdir %s: %s\n", out_dir, strerror(errno));
        return 1;
    }

    char path[512];
    char row[BIOMAP_ROW_MAX];
    char header[512];

    // 1. BLE 49-byte wire packets (valid + invalid with stale non-zero coords).
    {
        uint8_t pkt[BT_STREAM_PACKET_SIZE];
        GpsPosition valid = {
            .valid = true,
            .lat = 51.5074,
            .lon = -0.1278,
            .hdop = 1.2f,
            .pdop = 1.8f,
            .hacc = 2.4f,
            .speed_kts = 2.75f,
            .course_deg = 183.5f,
            .sats = 9,
            .fix_type = 3,
        };
        bt_stream_pack_packet(pkt, 12345, &valid, 4321.5f);
        join_path(path, sizeof(path), out_dir, "ble_valid.bin");
        write_bytes(path, pkt, sizeof(pkt));

        GpsPosition invalid = {
            .valid = false,
            .lat = 51.5,
            .lon = -0.12,
            .hdop = GPS_UNKNOWN_DOP,
            .pdop = GPS_UNKNOWN_DOP,
            .hacc = 99.9f,
            .speed_kts = NAN,
            .course_deg = NAN,
            .sats = 0,
            .fix_type = 1,
        };
        bt_stream_pack_packet(pkt, 12645, &invalid, 1500.0f);
        join_path(path, sizeof(path), out_dir, "ble_invalid.bin");
        write_bytes(path, pkt, sizeof(pkt));
    }

    // 2. GPS + GSR CSV (3 rows, middle row fix-absent).
    {
        FilePlat fp;
        join_path(path, sizeof(path), out_dir, "gps_gsr.csv");
        SdLogger* logger = make_logger(&fp, path);
        int hn = snprintf(header, sizeof(header),
                          "# RecordingStartTime:1700000000\n"
                          "# DeviceName:Flipper\n"
                          "# Mode:GPS + GSR\n"
                          "%s",
                          BIOMAP_CSV_COLS_GPS_GSR_PROD);
        if(hn < 0 || (size_t)hn >= sizeof(header)) return 1;
        if(!sd_logger_start(logger, header, "2026-11-19_14-32-05")) return 1;
        GpsPosition fix1 = {
            .valid = true, .lat = 51.5074000, .lon = -0.1278000,
            .hdop = 0.9f, .pdop = 1.4f, .hacc = 2.4f,
            .speed_kts = 2.50f, .course_deg = 180.0f, .sats = 10, .fix_type = 3,
        };
        GpsPosition no_fix = {.valid = false};
        GpsPosition fix2 = {
            .valid = true, .lat = 51.5075000, .lon = -0.1277000,
            .hdop = 1.1f, .pdop = 1.6f, .hacc = 2.8f,
            .speed_kts = 2.60f, .course_deg = 182.5f, .sats = 10, .fix_type = 3,
        };
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &fix1, 0.0, 4200.0f, NULL, NULL, NULL));
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &no_fix, 0.1, 4210.0f, NULL, NULL, NULL));
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &fix2, 0.2, 4220.0f, NULL, NULL, NULL));
        sd_logger_stop(logger, 1700000001);
        sd_logger_destroy(logger);
    }

    // 3. GPS + GSR + RF CSV.
    {
        FilePlat fp;
        join_path(path, sizeof(path), out_dir, "gps_gsr_rf.csv");
        SdLogger* logger = make_logger(&fp, path);
        int hn = snprintf(header, sizeof(header),
                          "# RecordingStartTime:1700000000\n"
                          "# DeviceName:Flipper\n"
                          "# Mode:GPS + GSR + RF\n"
                          "# Band Floors (dBm): 815:-102.0, 868:-100.5, 915:-99.0\n"
                          "%s",
                          BIOMAP_CSV_COLS_GPS_GSR_RF_PROD);
        if(hn < 0 || (size_t)hn >= sizeof(header)) return 1;
        if(!sd_logger_start(logger, header, "2026-11-19_14-35-00")) return 1;
        GpsPosition fix = {
            .valid = true, .lat = 51.5074000, .lon = -0.1278000,
            .hdop = 0.9f, .pdop = 1.4f, .hacc = 2.4f,
            .speed_kts = 2.50f, .course_deg = 180.0f, .sats = 10, .fix_type = 3,
        };
        const float rf0[RF_BAND_COUNT] = {-85.5f, -72.0f, -90.5f};
        const float rf1[RF_BAND_COUNT] = {-80.0f, -68.5f, -88.0f};
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &fix, 0.0, 5000.0f, rf0, NULL, NULL));
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &fix, 0.1, 5050.0f, rf1, NULL, NULL));
        sd_logger_stop(logger, 1700000001);
        sd_logger_destroy(logger);
    }

    // 4. GSR Only CSV.
    {
        FilePlat fp;
        join_path(path, sizeof(path), out_dir, "gsr_only.csv");
        SdLogger* logger = make_logger(&fp, path);
        int hn = snprintf(header, sizeof(header),
                          "# RecordingStartTime:1700000000\n"
                          "# DeviceName:Flipper\n"
                          "# Mode:GSR Only\n"
                          "%s",
                          BIOMAP_CSV_COLS_GSR_ONLY_PROD);
        if(hn < 0 || (size_t)hn >= sizeof(header)) return 1;
        if(!sd_logger_start(logger, header, "2026-11-19_14-40-00")) return 1;
        append_row_checked(logger, row, biomap_format_gsr_row(row, sizeof(row), false, 0.0, 3100.0f, NULL, NULL));
        append_row_checked(logger, row, biomap_format_gsr_row(row, sizeof(row), false, 0.1, 3150.0f, NULL, NULL));
        sd_logger_stop(logger, 1700000001);
        sd_logger_destroy(logger);
    }

    // 5. Cardputer GPS + GSR + Motion CSV (matches build_header() splice).
    {
        FilePlat fp;
        join_path(path, sizeof(path), out_dir, "cardputer_motion.csv");
        SdLogger* logger = make_logger(&fp, path);
        const char* prod = BIOMAP_CSV_COLS_GPS_GSR_PROD;
        size_t base_len = strlen(prod) - 1; // strip trailing '\n'
        int hn = snprintf(header, sizeof(header),
                          "# RecordingStartTime:1700000000\n"
                          "# DeviceName:Cardputer\n"
                          "# Mode:GPS + GSR\n"
                          "%.*s%s\n",
                          (int)base_len, prod, BIOMAP_CSV_COLS_MOTION);
        if(hn < 0 || (size_t)hn >= sizeof(header)) return 1;
        if(!sd_logger_start(logger, header, "2026-11-19_14-45-00")) return 1;
        GpsPosition fix = {
            .valid = true, .lat = 51.5074000, .lon = -0.1278000,
            .hdop = 0.9f, .pdop = 1.4f, .hacc = 2.4f,
            .speed_kts = 2.50f, .course_deg = 180.0f, .sats = 10, .fix_type = 3,
        };
        MotionRow m0 = {.acc_mg = {-12.0f, 34.0f, -1027.0f}, .gyr_dps = {0.25f, -1.50f, 12.75f}};
        MotionRow m_empty = {.acc_mg = {NAN, NAN, NAN}, .gyr_dps = {NAN, NAN, NAN}};
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &fix, 0.0, 4200.0f, NULL, &m0, NULL));
        append_row_checked(logger, row, biomap_format_gps_row(row, sizeof(row), false, &fix, 0.1, 4250.0f, NULL, &m_empty, NULL));
        sd_logger_stop(logger, 1700000001);
        sd_logger_destroy(logger);
    }

    printf("  emitted 6 contract artifacts into %s\n", out_dir);
    return 0;
}
