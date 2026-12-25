// em_scan_cal.c — EM Scanner Hardware Faraday Calibration Data & Persistence.

#include "em_scan_cal.h"
#include "core/biomap_format.h"
#include <math.h>
#include <string.h>

// Order matches em_scan_freq_hz/em_scan_freq_label in em_scan_rf.c:
// 815, 868, 915 MHz.
//
// Ceilings tuned from real sealed-box readings in Faraday box testing,
// with ~1.5dB margin above the observed floor (-91.5 dBm observed -> -90.0 dBm ceiling).
const float em_scan_cal_max_floor_dbm[EM_SCAN_NUM_FREQS] = {
    -90.0f, -90.0f, -90.0f, // 815/868/915 MHz
};

uint32_t em_scan_cal_compute_crc(const EmScanCal* cal) {
    if(!cal) return 0;
    return ~biomap_crc32_update(0xFFFFFFFFu, cal, offsetof(EmScanCal, crc32));
}

bool em_scan_cal_stats_valid(
    const float noise_floor_dbm[EM_SCAN_NUM_FREQS],
    const float noise_std_dev_db[EM_SCAN_NUM_FREQS]) {
    if(!noise_floor_dbm || !noise_std_dev_db) return false;
    for(int i = 0; i < EM_SCAN_NUM_FREQS; i++) {
        float floor = noise_floor_dbm[i];
        if(isnan(floor) || floor < EM_SCAN_CAL_MIN_FLOOR_DBM || floor > em_scan_cal_max_floor_dbm[i]) {
            return false;
        }
        float std_dev = noise_std_dev_db[i];
        if(isnan(std_dev) || std_dev < 0.0f || std_dev >= EM_SCAN_CAL_MAX_STD_DEV_DB) {
            return false;
        }
    }
    return true;
}

bool em_scan_cal_validate(const EmScanCal* cal) {
    if(!cal) return false;
    if(cal->magic != EM_SCAN_CAL_MAGIC) return false;
    if(cal->version != EM_SCAN_CAL_VERSION) return false;
    if(cal->crc32 != em_scan_cal_compute_crc(cal)) return false;
    return em_scan_cal_stats_valid(cal->noise_floor_dbm, cal->noise_std_dev_db);
}

bool em_scan_cal_load(EmScanCal* cal, Storage* storage) {
    if(!cal || !storage) return false;
    memset(cal, 0, sizeof(EmScanCal));

    File* file = storage_file_alloc(storage);
    if(!file) return false;

    bool success = false;
    if(storage_file_open(file, EM_SCAN_CAL_PATH, FSAM_READ, FSOM_OPEN_EXISTING)) {
        size_t bytes_read = storage_file_read(file, cal, sizeof(EmScanCal));
        if(bytes_read == sizeof(EmScanCal)) {
            success = em_scan_cal_validate(cal);
        }
        storage_file_close(file);
    }
    storage_file_free(file);
    return success;
}

bool em_scan_cal_save(const EmScanCal* cal, Storage* storage) {
    if(!cal || !storage) return false;
    EmScanCal temp_cal = *cal;
    temp_cal.magic = EM_SCAN_CAL_MAGIC;
    temp_cal.version = EM_SCAN_CAL_VERSION;
    temp_cal.crc32 = em_scan_cal_compute_crc(&temp_cal);

    if(!em_scan_cal_validate(&temp_cal)) return false;

    storage_common_mkdir(storage, EM_SCAN_CAL_DIR);

    File* file = storage_file_alloc(storage);
    if(!file) return false;

    bool opened = storage_file_open(file, EM_SCAN_CAL_PATH_TMP, FSAM_WRITE, FSOM_CREATE_ALWAYS);
    bool success = false;
    if(opened) {
        size_t written = storage_file_write(file, &temp_cal, sizeof(EmScanCal));
        bool synced = (written == sizeof(EmScanCal)) && storage_file_sync(file);
        bool closed = storage_file_close(file);
        success = synced && closed;
    }
    storage_file_free(file);

    if(success) {
        FS_Error err = storage_common_rename(storage, EM_SCAN_CAL_PATH_TMP, EM_SCAN_CAL_PATH);
        success = (err == FSE_OK);
    } else if(opened) {
        storage_common_remove(storage, EM_SCAN_CAL_PATH_TMP);
    }
    return success;
}

void em_scan_cal_reset(Storage* storage) {
    if(!storage) return;
    storage_common_remove(storage, EM_SCAN_CAL_PATH);
    storage_common_remove(storage, EM_SCAN_CAL_PATH_TMP);
}

static void sort_floats(float* arr, uint32_t n) {
    for(uint32_t i = 1; i < n; i++) {
        float key = arr[i];
        int32_t j = (int32_t)i - 1;
        while(j >= 0 && arr[j] > key) {
            arr[j + 1] = arr[j];
            j--;
        }
        arr[j + 1] = key;
    }
}

void em_scan_cal_compute_stats(
    const float samples[][EM_SCAN_NUM_FREQS],
    uint32_t count,
    float noise_floor_dbm[EM_SCAN_NUM_FREQS],
    float noise_std_dev_db[EM_SCAN_NUM_FREQS])
{
    if(!samples || !noise_floor_dbm || !noise_std_dev_db) return;

    if(count == 0) {
        for(int b = 0; b < EM_SCAN_NUM_FREQS; b++) {
            noise_floor_dbm[b] = EM_SCAN_CAL_MIN_FLOOR_DBM;
            noise_std_dev_db[b] = 0.0f;
        }
        return;
    }

    float band_vals[EM_SCAN_CAL_MAX_SAMPLES];
    uint32_t n = (count > EM_SCAN_CAL_MAX_SAMPLES) ? EM_SCAN_CAL_MAX_SAMPLES : count;

    for(int b = 0; b < EM_SCAN_NUM_FREQS; b++) {
        float sum = 0.0f;
        for(uint32_t i = 0; i < n; i++) {
            band_vals[i] = samples[i][b];
            sum += samples[i][b];
        }

        // Calculate mean & standard deviation
        float mean = sum / (float)n;
        float variance_sum = 0.0f;
        for(uint32_t i = 0; i < n; i++) {
            float diff = samples[i][b] - mean;
            variance_sum += diff * diff;
        }
        noise_std_dev_db[b] = sqrtf(variance_sum / (float)n);

        // Calculate 10th percentile noise floor
        sort_floats(band_vals, n);
        uint32_t p10_idx = n / 10;
        if(p10_idx >= n) p10_idx = n - 1;
        // Only clamp the low end (sanity bound against a garbage/absent
        // reading). Do NOT clamp to the per-band ceiling here — the whole
        // point of that ceiling is to catch a floor that's too high
        // (unshielded), and clamping it away before callers ever compare
        // against it would make that check unreachable.
        float floor = band_vals[p10_idx];
        if(floor < EM_SCAN_CAL_MIN_FLOOR_DBM) floor = EM_SCAN_CAL_MIN_FLOOR_DBM;
        noise_floor_dbm[b] = floor;
    }
}
