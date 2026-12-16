// Host tests for how the Cardputer keeps its settings and GSR calibration
// (cardputer/src/settings_store.c): whatever the card does, and whenever the
// power goes, the user's own values are still there afterwards.

#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

// ── A pretend card with a few small files ───────────────────────────────
// Like the real file system (FatFs), it has no half measures for the caller:
// a call that fails says only that, not what it did. So each test runs with
// failed calls doing nothing, all of their work, or part of it. Written bytes
// stay in memory until fsync or close. After a save that failed, the next one
// says "done" without doing anything.

typedef enum { DidNothing, DidAll, DidPart, EFFECTS } Effect;

#define FOREVER 1000000

static struct {
    struct {
        char    path[64];
        bool    exists;
        uint8_t data[64];
        size_t  size;
    } file[4];
    // The trouble: calls from number `bad_from` on fail, `bad_count` of them.
    long   calls, bad_from, bad_count;
    Effect effect;
    const char* never_reads;  // a file the card can't read, whatever it is asked
    // The open file.
    int     open;  // its number, or -1
    bool    writing, unsaved, broken;
    size_t  at, size;
    uint8_t mem[64];
    int     waits;
} fs;

static void fs_reset(void) {
    memset(&fs, 0, sizeof(fs));
    fs.bad_from = -1;
    fs.open = -1;
}

static void trouble(long from, long count, Effect effect) {
    fs.calls = 0;
    fs.bad_from = from;
    fs.bad_count = count;
    fs.effect = effect;
}

static void no_trouble(void) { trouble(-1, 0, DidNothing); }

static bool goes_wrong(void) {
    long n = fs.calls++;
    return fs.bad_from >= 0 && n >= fs.bad_from && n < fs.bad_from + fs.bad_count;
}

static int fail(int why) {
    errno = why;
    return -1;
}

static int find(const char* path) {
    for(int i = 0; i < 4; i++) {
        if(fs.file[i].exists && strcmp(fs.file[i].path, path) == 0) return i;
    }
    return -1;
}

static int fs_open(const char* path, int flags, ...) {
    assert(fs.open < 0);  // the one before was closed
    bool wrong = goes_wrong();
    int i = find(path);
    if(flags == O_RDONLY) {
        if(wrong) return fail(EIO);
        if(i < 0) return fail(ENOENT);
    } else {
        assert(flags == (O_WRONLY | O_CREAT | O_TRUNC));
        if(wrong && fs.effect == DidNothing) return fail(EIO);
        for(int k = 0; i < 0; k++) {
            assert(k < 4);
            if(!fs.file[k].exists) i = k;
        }
        assert(strlen(path) < sizeof(fs.file[i].path));
        strcpy(fs.file[i].path, path);
        fs.file[i].exists = true;
        fs.file[i].size = 0;
        if(wrong) return fail(EIO);
    }
    fs.open = i;
    fs.writing = flags != O_RDONLY;
    fs.unsaved = fs.broken = false;
    fs.at = 0;
    fs.size = fs.file[i].size;
    memcpy(fs.mem, fs.file[i].data, sizeof(fs.mem));
    return 10 + i;
}

static ssize_t fs_read(int fd, void* out, size_t len) {
    assert(fd == 10 + fs.open && !fs.writing);
    bool unreadable = fs.never_reads && strcmp(fs.file[fs.open].path, fs.never_reads) == 0;
    if(goes_wrong() || unreadable) fs.broken = true;
    if(fs.broken) return fail(EIO);
    size_t n = fs.size - fs.at;
    if(n > len) n = len;
    if(n > 13) n = 13;  // may give less than asked
    memcpy(out, fs.mem + fs.at, n);
    fs.at += n;
    return (ssize_t)n;
}

static ssize_t fs_write(int fd, const void* data, size_t len) {
    assert(fd == 10 + fs.open && fs.writing && fs.at + len <= sizeof(fs.mem));
    bool wrong = goes_wrong();
    if(fs.broken) return fail(EIO);
    size_t n = wrong ? (fs.effect == DidNothing ? 0 : fs.effect == DidPart ? len / 2 : len) : len;
    memcpy(fs.mem + fs.at, data, n);
    fs.at += n;
    if(fs.at > fs.size) fs.size = fs.at;
    fs.unsaved = true;
    if(wrong) {
        fs.broken = true;
        return fail(EIO);
    }
    return (ssize_t)n;
}

static int fs_fsync(int fd) {
    assert(fd == 10 + fs.open && fs.writing);
    if(!fs.unsaved) return 0;
    bool wrong = goes_wrong();
    fs.unsaved = false;
    if(wrong && fs.effect == DidNothing) return fail(EIO);
    memcpy(fs.file[fs.open].data, fs.mem, sizeof(fs.mem));
    fs.file[fs.open].size = fs.size;
    if(wrong && fs.effect == DidPart) {
        memset(fs.file[fs.open].data + fs.size / 2, 0xEE, sizeof(fs.mem) - fs.size / 2);
    }
    return wrong ? fail(EIO) : 0;
}

static int fs_close(int fd) {
    assert(fd == 10 + fs.open);
    int r = fs.writing ? fs_fsync(fd) : 0;
    fs.open = -1;
    return r;
}

static int fs_unlink(const char* path) {
    bool wrong = goes_wrong();
    if(wrong && fs.effect == DidNothing) return fail(EIO);
    int i = find(path);
    if(i >= 0) fs.file[i].exists = false;
    if(wrong) return fail(EIO);
    return i >= 0 ? 0 : fail(ENOENT);
}

static int fs_usleep(unsigned us) {
    assert(us == 50000 && fs.open < 0);
    fs.waits++;
    return 0;
}

#define open   fs_open
#define read   fs_read
#define write  fs_write
#define fsync  fs_fsync
#define close  fs_close
#define unlink fs_unlink
#define usleep fs_usleep
#include "cardputer/src/settings_store.c"
#undef open
#undef read
#undef write
#undef fsync
#undef close
#undef unlink
#undef usleep

// ── A pretend Cardputer ─────────────────────────────────────────────────

#define FILE_SETTINGS  "/sd/biomapping/biomap.settings"
#define SPARE_SETTINGS "/sd/biomapping/biomap.settings.tmp"
#define FILE_CAL       "/sd/biomapping/biomap.cal"
#define SPARE_CAL      "/sd/biomapping/biomap.cal.tmp"

static char last_log[160];
static void keep_log(const char* line) { snprintf(last_log, sizeof(last_log), "%s", line); }

static SettingsStore store;
static BioMapSettings in_use;
static float gain;  // of the calibration in use, 0 if none

static BioMapSettings defaults(void) {
    return biomap_settings_make(true, true, true, GpsNavModelPedestrian, true, false);
}

// Every option the other way.
static BioMapSettings mine(void) {
    return biomap_settings_make(false, false, false, GpsNavModelCount - 1, false, true);
}

static bool same(BioMapSettings a, BioMapSettings b) {
    return a.zoom_enabled == b.zoom_enabled && a.backlight_on == b.backlight_on &&
           a.sound_enabled == b.sound_enabled && a.nav_model == b.nav_model &&
           a.super_s == b.super_s && a.debug_fields_enabled == b.debug_fields_enabled;
}

static void power_on(void) {
    fs.open = -1;
    in_use = defaults();
    gain = 0;
    last_log[0] = '\0';
    settings_store_init(&store, "/sd/biomapping", &in_use, keep_log);
}

// As settings_cardputer_load() does, at power-on and later.
static SettingsStoreResult read_settings(void) { return settings_store_load(&store, &in_use); }

static SettingsStoreResult read_cal(void) {
    BioMapCalibration c;
    SettingsStoreResult r = settings_store_load_cal(&store, &c);
    if(r == SettingsStoreRead) gain = c.gain;
    return r;
}

static bool save_cal(float new_gain) {
    static const float noise[CAL_POINTS] = {0.5f, 0.6f, 0.7f};
    BioMapCalibration c = biomap_calibration_make(new_gain, 3.0f, 1765000000u, 0.9999f, noise);
    return settings_store_save_cal(&store, &c);
}

// The calibration after a restart with a card that works.
static float gain_after_restart(void) {
    no_trouble();
    power_on();
    SettingsStoreResult r = read_cal();
    assert(r != SettingsStoreFailed);
    return gain;
}

// ── The tests ───────────────────────────────────────────────────────────

static void test_kept_over_a_restart(void) {
    printf("Running test_kept_over_a_restart...\n");
    fs_reset();
    power_on();
    assert(read_settings() == SettingsStoreNothing && read_cal() == SettingsStoreNothing);
    assert(same(in_use, defaults()) && last_log[0] == '\0');
    in_use = mine();
    assert(settings_store_save(&store, &in_use) && save_cal(1.05f));
    assert(find(SPARE_SETTINGS) < 0 && find(SPARE_CAL) < 0);
    power_on();
    assert(read_settings() == SettingsStoreRead && read_cal() == SettingsStoreRead);
    assert(same(in_use, mine()) && gain == 1.05f);
    // Read once only.
    long calls = fs.calls;
    assert(read_settings() == SettingsStoreNothing && read_cal() == SettingsStoreNothing);
    assert(fs.calls == calls && fs.waits == 0);
    printf("  -> Pass\n");
}

// Trouble of every length, from every card call on, whatever the failed calls
// did: a save that says it worked did, and one that failed leaves the old
// calibration or the new one. One failed call never shows at all.
static void test_a_save_in_trouble_never_loses_both(void) {
    printf("Running test_a_save_in_trouble_never_loses_both...\n");
    int cases = 0, failed = 0;
    for(int effect = 0; effect < EFFECTS; effect++) {
        for(long count = 1; count <= 40; count++) {
            if(count == 40) count = FOREVER;
            for(long from = 0;; from++) {
                fs_reset();
                power_on();
                assert(save_cal(1.05f));
                trouble(from, count, effect);
                bool ok = save_cal(1.06f);
                bool reached = fs.calls > from;
                if(count == 1) assert(ok);
                float g = gain_after_restart();
                assert(ok ? g == 1.06f : (g == 1.05f || g == 1.06f));
                cases++;
                failed += !ok;
                if(!reached) break;
            }
        }
    }
    assert(failed > 100);
    printf("  %d cases, %d saves failed\n  -> Pass\n", cases, failed);
}

// The same, then a second save with trouble of its own, with or without a
// restart in between.
static void test_two_saves_in_trouble(void) {
    printf("Running test_two_saves_in_trouble...\n");
    static const long lengths[] = {1, 2, 3, 5, 9, 14, FOREVER};
    const int n = (int)(sizeof(lengths) / sizeof(lengths[0]));
    int cases = 0;
    for(int effects = 0; effects < EFFECTS * EFFECTS; effects++) {
        for(int lens = 0; lens < n * n * 2; lens++) {
            for(long from1 = 0; from1 < 12; from1++) {
                for(long from2 = 0; from2 < 14; from2++) {
                    fs_reset();
                    power_on();
                    assert(save_cal(1.05f));
                    trouble(from1, lengths[lens / 2 % n], effects % EFFECTS);
                    bool ok1 = save_cal(1.06f);
                    if(lens % 2) {
                        float g = gain_after_restart();
                        assert(g > 0);
                    }
                    trouble(from2, lengths[lens / 2 / n], effects / EFFECTS);
                    bool ok2 = save_cal(1.07f);
                    float g = gain_after_restart();
                    if(ok2) {
                        assert(g == 1.07f);
                    } else if(ok1) {
                        assert(g == 1.06f || g == 1.07f);
                    } else {
                        assert(g == 1.05f || g == 1.06f || g == 1.07f);
                    }
                    cases++;
                }
            }
        }
    }
    printf("  %d cases\n  -> Pass\n", cases);
}

// The power goes at every moment of a save, and again at every moment of the
// start after it.
static void test_power_cuts(void) {
    printf("Running test_power_cuts...\n");
    int cases = 0;
    for(int effects = 0; effects < EFFECTS * EFFECTS; effects++) {
        for(long cut1 = 0; cut1 < 14; cut1++) {
            for(long cut2 = 0; cut2 < 14; cut2++) {
                fs_reset();
                power_on();
                assert(save_cal(1.05f));
                trouble(cut1, FOREVER, effects % EFFECTS);
                (void)save_cal(1.06f);
                power_on();
                trouble(cut2, FOREVER, effects / EFFECTS);
                (void)read_cal();
                float g = gain_after_restart();
                assert(g == 1.05f || g == 1.06f);
                assert(save_cal(1.07f) && gain_after_restart() == 1.07f);
                assert(find(SPARE_CAL) < 0);
                cases++;
            }
        }
    }
    printf("  %d cases\n  -> Pass\n", cases);
}

// Trouble at power-on, then one option changed: the others keep the user's
// values, and the changed one sticks.
static void test_trouble_at_power_on_keeps_the_other_options(void) {
    printf("Running test_trouble_at_power_on_keeps_the_other_options...\n");
    int unread = 0;
    for(long from = 0; from < 12; from++) {
        for(long count = 1; count <= 20; count++) {
            fs_reset();
            power_on();
            in_use = mine();
            assert(settings_store_save(&store, &in_use));
            power_on();
            trouble(from, count, DidNothing);
            SettingsStoreResult r = read_settings();
            if(count < SETTINGS_STORE_TRIES) assert(r == SettingsStoreRead);
            no_trouble();
            BioMapSettings want = mine();
            if(r == SettingsStoreFailed) {
                unread++;
                assert(same(in_use, defaults()) && strstr(last_log, "couldn't read the settings"));
                in_use.sound_enabled = false;  // same as the card's
                in_use.zoom_enabled = false;
            } else {
                in_use.super_s = want.super_s = true;
            }
            assert(settings_store_save(&store, &in_use));
            assert(same(in_use, want));
            power_on();
            assert(read_settings() == SettingsStoreRead && same(in_use, want));
        }
    }
    assert(unread > 5);
    printf("  -> Pass\n");
}

// The card only starts some time after power-on.
static void test_read_later(void) {
    printf("Running test_read_later...\n");
    fs_reset();
    power_on();
    in_use = mine();
    assert(settings_store_save(&store, &in_use) && save_cal(1.05f));

    power_on();
    trouble(0, FOREVER, DidNothing);
    assert(read_settings() == SettingsStoreFailed && read_cal() == SettingsStoreFailed);
    in_use.nav_model = (GpsNavModelPedestrian + 1) % (GpsNavModelCount - 1);  // neither's
    BioMapSettings want = mine();
    want.nav_model = in_use.nav_model;
    assert(!settings_store_save(&store, &in_use));  // still no card
    no_trouble();
    assert(read_settings() == SettingsStoreRead && read_cal() == SettingsStoreRead);
    assert(same(in_use, want) && gain == 1.05f);

    // Calibrated meanwhile: the new one counts, and isn't read over.
    power_on();
    assert(save_cal(1.08f));
    assert(read_cal() == SettingsStoreNothing);
    assert(gain_after_restart() == 1.08f);
    printf("  -> Pass\n");
}

// A file with a bad spot can't be read, ever. It doesn't stop new values from
// being kept.
static void test_a_file_that_never_reads(void) {
    printf("Running test_a_file_that_never_reads...\n");
    fs_reset();
    power_on();
    in_use = mine();
    assert(settings_store_save(&store, &in_use) && save_cal(1.05f));
    power_on();
    fs.never_reads = FILE_SETTINGS;
    assert(read_settings() == SettingsStoreFailed);
    in_use.sound_enabled = false;
    BioMapSettings want = in_use;
    assert(settings_store_save(&store, &in_use) && same(in_use, want));
    fs.never_reads = NULL;  // the new bytes went to another place on the card
    power_on();
    assert(read_settings() == SettingsStoreRead && same(in_use, want));
    printf("  -> Pass\n");
}

static void test_damaged_files(void) {
    printf("Running test_damaged_files...\n");
    for(int damage = 0; damage < 4; damage++) {
        fs_reset();
        power_on();
        in_use = mine();
        assert(settings_store_save(&store, &in_use) && save_cal(1.05f));
        int s = find(FILE_SETTINGS), c = find(FILE_CAL);
        switch(damage) {
        case 0: fs.file[s].size = fs.file[c].size = 0; break;
        case 1: fs.file[s].size--, fs.file[c].size--; break;
        case 2: fs.file[s].data[8] ^= 1, fs.file[c].data[8] ^= 1; break;
        case 3: fs.file[s].data[4]++, fs.file[c].data[4]++; break;  // another version's
        }
        power_on();
        assert(read_settings() == SettingsStoreNothing && same(in_use, defaults()));
        assert(strstr(last_log, "settings file ignored: "));
        assert(read_cal() == SettingsStoreNothing && gain == 0);
        assert(strstr(last_log, damage < 2 ? "calibration file ignored: cut short"
                                           : "calibration file ignored: "));
        in_use.sound_enabled = false;
        BioMapSettings want = in_use;
        assert(settings_store_save(&store, &in_use) && save_cal(1.06f));
        power_on();
        assert(read_settings() == SettingsStoreRead && same(in_use, want));
        assert(gain_after_restart() == 1.06f);
    }
    printf("  -> Pass\n");
}

// Deleting the calibration: gone, or still there and said so. Never an older
// one back from a spare that a save couldn't delete.
static void test_delete_calibration(void) {
    printf("Running test_delete_calibration...\n");
    int failed = 0;
    for(int effect = 0; effect < EFFECTS; effect++) {
        for(long count = 1; count <= 8; count++) {
            for(int spare = 0; spare < 2; spare++) {
                for(long from = 0; from < 8; from++) {
                    fs_reset();
                    power_on();
                    assert(save_cal(1.05f));
                    if(spare) {
                        BioMapCalibration old = biomap_calibration_make(
                            1.02f, 0, 0, 0, (const float[CAL_POINTS]){0, 0, 0});
                        assert(biomap_calibration_check(&old) == CalRecordOk && !fs.file[3].exists);
                        strcpy(fs.file[3].path, SPARE_CAL);
                        memcpy(fs.file[3].data, &old, sizeof(old));
                        fs.file[3].size = sizeof(old);
                        fs.file[3].exists = true;
                    }
                    trouble(from, count, effect);
                    bool ok = settings_store_delete_cal(&store);
                    if(count == 1) assert(ok);
                    float g = gain_after_restart();
                    assert(g == 0 || (!ok && g == 1.05f));
                    failed += !ok;
                }
            }
        }
    }
    assert(failed > 10);
    fs_reset();
    power_on();
    assert(settings_store_delete_cal(&store));  // none to begin with
    printf("  -> Pass\n");
}

int main(void) {
    test_kept_over_a_restart();
    test_a_save_in_trouble_never_loses_both();
    test_two_saves_in_trouble();
    test_power_cuts();
    test_trouble_at_power_on_keeps_the_other_options();
    test_read_later();
    test_a_file_that_never_reads();
    test_damaged_files();
    test_delete_calibration();
    printf("All settings store tests passed!\n");
    return 0;
}
