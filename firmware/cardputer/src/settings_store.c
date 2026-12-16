#include "settings_store.h"

#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

// The two kinds of record, which are kept in the same way.
typedef struct {
    const char* what;  // for the log
    const char* file;
    size_t size;
    const char* (*fault)(const void* record);  // NULL if the record is good
} Kind;

typedef union {
    BioMapSettings settings;
    BioMapCalibration cal;
} AnyRecord;

static const char* settings_fault(const void* record) {
    return biomap_settings_valid(record) ? NULL : "damaged, or from another version";
}

static const char* cal_fault(const void* record) {
    CalRecordStatus status = biomap_calibration_check(record);
    return status == CalRecordOk ? NULL : biomap_calibration_status_text(status);
}

static const Kind SETTINGS = {"settings", "biomap.settings", sizeof(BioMapSettings), settings_fault};
static const Kind CALIBRATION = {"calibration", "biomap.cal", sizeof(BioMapCalibration), cal_fault};

typedef struct {
    char file[96];
    char spare[96];
} Paths;

static Paths paths_of(const SettingsStore* s, const Kind* k) {
    Paths p;
    snprintf(p.file, sizeof(p.file), "%s/%s", s->dir, k->file);
    snprintf(p.spare, sizeof(p.spare), "%s/%s.tmp", s->dir, k->file);
    return p;
}

static void wait_to_retry(void) {
    usleep(SETTINGS_STORE_RETRY_MS * 1000u);
}

// ── One record in one file ──────────────────────────────────────────────

typedef enum {
    FileGood,
    FileMissing,
    FileBad,      // read, but not a record we can use
    FileUnread,   // the card couldn't be read
} FileState;

// `why` is set with FileBad.
static FileState read_once(const char* path, const Kind* k, AnyRecord* out, const char** why) {
    int fd = open(path, O_RDONLY);
    if(fd < 0) return errno == ENOENT ? FileMissing : FileUnread;
    uint8_t* p = (uint8_t*)out;
    size_t got = 0;
    ssize_t n = 1;
    while(got < k->size && n > 0) {
        n = read(fd, p + got, k->size - got);
        if(n > 0) got += (size_t)n;
    }
    close(fd);
    if(n < 0) return FileUnread;
    *why = got < k->size ? "cut short" : k->fault(out);
    return *why ? FileBad : FileGood;
}

static FileState read_record(const char* path, const Kind* k, AnyRecord* out, const char** why) {
    FileState state = read_once(path, k, out, why);
    for(int i = 1; i < SETTINGS_STORE_TRIES && state == FileUnread; i++) {
        wait_to_retry();
        state = read_once(path, k, out, why);
    }
    return state;
}

static bool write_record(const char* path, const Kind* k, const void* record) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0666);
    if(fd < 0) return false;
    const uint8_t* p = record;
    size_t done = 0;
    while(done < k->size) {
        ssize_t n = write(fd, p + done, k->size - done);
        if(n <= 0) break;
        done += (size_t)n;
    }
    bool ok = done == k->size && fsync(fd) == 0;
    return close(fd) == 0 && ok;
}

static bool delete_file(const char* path) {
    return unlink(path) == 0 || errno == ENOENT;
}

// ── A record and its spare ──────────────────────────────────────────────

static bool save_once(const Paths* p, const Kind* k, const void* record) {
    AnyRecord held;
    const char* why = NULL;
    FileState file = read_once(p->file, k, &held, &why);
    FileState spare = FileMissing;
    if(file != FileGood) spare = read_once(p->spare, k, &held, &why);
    // Either one may be the only good copy, so neither can be written over.
    if(file == FileUnread && spare == FileUnread) return false;
    // A spare that can't be read may still be the only good copy.
    bool leave_spare = spare == FileGood || spare == FileUnread;
    if(!leave_spare && !write_record(p->spare, k, record)) return false;
    if(!write_record(p->file, k, record)) return false;
    // A spare that stays behind does no harm: it is only read when the file
    // isn't good, and the next save writes over it.
    (void)delete_file(p->spare);
    return true;
}

static bool save(SettingsStore* s, const Kind* k, const void* record) {
    Paths p = paths_of(s, k);
    for(int i = 0; i < SETTINGS_STORE_TRIES; i++) {
        if(i > 0) wait_to_retry();
        if(save_once(&p, k, record)) return true;
    }
    char line[80];
    snprintf(line, sizeof(line), "error: the card didn't take the %s", k->what);
    s->log(line);
    return false;
}

static SettingsStoreResult load(SettingsStore* s, const Kind* k, AnyRecord* out) {
    Paths p = paths_of(s, k);
    char line[128];
    const char* why = NULL;
    const char* spare_why = NULL;
    FileState file = read_record(p.file, k, out, &why);
    if(file == FileGood) return SettingsStoreRead;
    FileState spare = FileUnread;
    if(file != FileUnread) spare = read_record(p.spare, k, out, &spare_why);
    if(file == FileUnread || spare == FileUnread) {
        snprintf(line, sizeof(line), "warning: couldn't read the %s from the card; will try again", k->what);
        s->log(line);
        return SettingsStoreFailed;
    }
    if(spare == FileGood) {
        // The last save was cut short. Finish it; if that fails, the spare is
        // still there for the next time.
        if(write_record(p.file, k, out)) (void)delete_file(p.spare);
        snprintf(line, sizeof(line), "recovered the %s from an interrupted save", k->what);
        s->log(line);
        return SettingsStoreRead;
    }
    if(file == FileBad) {
        snprintf(line, sizeof(line), "warning: %s file ignored: %s", k->what, why);
        s->log(line);
    }
    return SettingsStoreNothing;
}

// ── The settings ────────────────────────────────────────────────────────

void settings_store_init(SettingsStore* s, const char* dir, const BioMapSettings* defaults,
                         void (*log)(const char* line)) {
    *s = (SettingsStore){.dir = dir, .log = log, .defaults = *defaults};
}

// Each option: the one in use if it was changed from its default, otherwise
// the card's.
static void take_unchanged(BioMapSettings* in_use, const BioMapSettings* defaults,
                           const BioMapSettings* card) {
#define TAKE(option) \
    if(in_use->option == defaults->option) in_use->option = card->option
    TAKE(zoom_enabled);
    TAKE(backlight_on);
    TAKE(sound_enabled);
    TAKE(nav_model);
    TAKE(super_s);
    TAKE(debug_fields_enabled);
#undef TAKE
}

SettingsStoreResult settings_store_load(SettingsStore* s, BioMapSettings* in_use) {
    if(s->settings_known) return SettingsStoreNothing;
    AnyRecord card;
    SettingsStoreResult r = load(s, &SETTINGS, &card);
    if(r == SettingsStoreRead) take_unchanged(in_use, &s->defaults, &card.settings);
    if(r != SettingsStoreFailed) s->settings_known = true;
    return r;
}

bool settings_store_save(SettingsStore* s, BioMapSettings* in_use) {
    (void)settings_store_load(s, in_use);
    BioMapSettings record = biomap_settings_make(
        in_use->zoom_enabled, in_use->backlight_on, in_use->sound_enabled,
        (GpsNavModel)in_use->nav_model, in_use->super_s, in_use->debug_fields_enabled);
    if(!save(s, &SETTINGS, &record)) return false;
    s->settings_known = true;
    return true;
}

// ── The calibration ─────────────────────────────────────────────────────

SettingsStoreResult settings_store_load_cal(SettingsStore* s, BioMapCalibration* out) {
    if(s->cal_known) return SettingsStoreNothing;
    AnyRecord card;
    SettingsStoreResult r = load(s, &CALIBRATION, &card);
    if(r == SettingsStoreRead) *out = card.cal;
    if(r != SettingsStoreFailed) s->cal_known = true;
    return r;
}

bool settings_store_save_cal(SettingsStore* s, const BioMapCalibration* cal) {
    if(!save(s, &CALIBRATION, cal)) return false;
    s->cal_known = true;
    return true;
}

bool settings_store_delete_cal(SettingsStore* s) {
    Paths p = paths_of(s, &CALIBRATION);
    for(int i = 0; i < SETTINGS_STORE_TRIES; i++) {
        if(i > 0) wait_to_retry();
        // The spare first: alone, it would count as a calibration.
        if(delete_file(p.spare) && delete_file(p.file)) {
            s->cal_known = true;
            return true;
        }
    }
    s->log("error: the calibration is still on the card");
    return false;
}
