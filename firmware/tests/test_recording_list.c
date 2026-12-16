// Host tests for the Wi-Fi Files list (cardputer/src/recording_list.c): a list
// with recordings missing never passes for a whole one.

#include <assert.h>
#include <dirent.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

// ── A pretend folder ────────────────────────────────────────────────────

typedef struct {
    const char* name;
    long long   size;
    bool        folder;
} Entry;

static struct {
    const Entry* entry;
    int  count;
    // The trouble: calls from number `bad_from` on fail, `bad_count` of them.
    long calls, bad_from, bad_count;
    int  bad_spot;  // reading this entry of the folder always fails, or -1
    bool no_memory;
    int  open, at;  // how many open folders, and the next entry
    int  blocks;    // pieces of memory not freed yet
    int  waits;
    struct dirent given;
} dir;

static void dir_reset(const Entry* e, int count) {
    memset(&dir, 0, sizeof(dir));
    dir.entry = e;
    dir.count = count;
    dir.bad_from = -1;
    dir.bad_spot = -1;
}

static bool goes_wrong(void) {
    long n = dir.calls++;
    // As the standard allows, a call that works may leave anything here.
    errno = ENOTTY;
    if(dir.bad_from < 0 || n < dir.bad_from || n >= dir.bad_from + dir.bad_count) return false;
    errno = EIO;
    return true;
}

static DIR* dir_opendir(const char* path) {
    assert(strcmp(path, "/sd/biomapping") == 0 && dir.open == 0);
    if(goes_wrong()) return NULL;
    dir.open++;
    dir.at = 0;
    return (DIR*)&dir;
}

static struct dirent* dir_readdir(DIR* d) {
    assert(d == (DIR*)&dir && dir.open == 1);
    int before = errno;
    if(goes_wrong()) return NULL;
    if(dir.at == dir.bad_spot) {
        errno = EIO;
        return NULL;
    }
    errno = before;  // reading on and reaching the end both leave it alone
    if(dir.at == dir.count) return NULL;
    snprintf(dir.given.d_name, sizeof(dir.given.d_name), "%s", dir.entry[dir.at++].name);
    return &dir.given;
}

static int dir_closedir(DIR* d) {
    assert(d == (DIR*)&dir && dir.open == 1);
    dir.open--;
    return 0;
}

static int dir_stat(const char* path, struct stat* st) {
    if(goes_wrong()) return -1;
    const char* name = strrchr(path, '/') + 1;
    for(int i = 0; i < dir.count; i++) {
        if(strcmp(dir.entry[i].name, name) != 0) continue;
        memset(st, 0, sizeof(*st));
        st->st_mode = dir.entry[i].folder ? S_IFDIR : S_IFREG;
        st->st_size = dir.entry[i].size;
        return 0;
    }
    assert(!"asked about a file that isn't there");
    return -1;
}

static void* dir_malloc(size_t n) {
    assert(n > 0);
    if(dir.no_memory) return NULL;
    dir.blocks++;
    return malloc(n);
}

static void dir_free(void* p) {
    if(p) dir.blocks--;
    free(p);
}

static int dir_usleep(unsigned us) {
    assert(us == 50000 && dir.open == 0 && dir.blocks == 0);
    dir.waits++;
    return 0;
}

#define opendir       dir_opendir
#define readdir       dir_readdir
#define closedir      dir_closedir
#define stat(path, s) dir_stat(path, s)
#define malloc        dir_malloc
#define free          dir_free
#define usleep        dir_usleep
#include "cardputer/src/recording_list.c"
#undef opendir
#undef readdir
#undef closedir
#undef stat
#undef malloc
#undef free
#undef usleep

// ── The tests ───────────────────────────────────────────────────────────

#define FOLDER "/sd/biomapping"
#define ALL    SIZE_MAX
#define COUNT(a) ((int)(sizeof(a) / sizeof((a)[0])))

// What a real card has: recordings in no order, and other files.
static const Entry CARD[] = {
    {"biomap.settings", 32, false},
    {"biomap_0009_2026-12-11_10-00-00.csv", 900, false},
    {"._biomap_0009_2026-12-11_10-00-00.csv", 4096, false},
    {"biomap_2026-11-19_14-32-05.csv", 100, false},
    {"biomap_0011_nodate.csv", 1100, false},
    {"biomap.cal", 40, false},
    {"old.csv", 0, true},
    {"battery_0001.csv", 10, false},
    {"biomap_0010_2026-12-11_12-00-00.CSV", 1000, false},
    {"huge.csv", 0x80000000LL, false},
};
enum { CARD_RECORDINGS = 5, CARD_BYTES = 900 + 100 + 1100 + 10 + 1000 };

static void check_whole(const RecordingList* l) {
    assert(l->state == RecordingListWhole);
    assert(l->count == CARD_RECORDINGS && l->found == CARD_RECORDINGS && l->bytes == CARD_BYTES);
    assert(strcmp(l->items[0].name, "biomap_0011_nodate.csv") == 0 && l->items[0].size == 1100);
    assert(strcmp(l->items[1].name, "biomap_0010_2026-12-11_12-00-00.CSV") == 0);
    assert(strcmp(l->items[2].name, "biomap_0009_2026-12-11_10-00-00.csv") == 0);
    assert(strcmp(l->items[3].name, "biomap_2026-11-19_14-32-05.csv") == 0);
    assert(strcmp(l->items[4].name, "battery_0001.csv") == 0);
    assert(l->items[2].dos_date == (((2026 - 1980) << 9) | (12 << 5) | 11));
}

static void done(RecordingList* l) {
    recording_list_free(l);
    recording_list_free(l);  // twice is harmless
    assert(dir.blocks == 0 && dir.open == 0);
}

static void test_a_whole_folder(void) {
    printf("Running test_a_whole_folder...\n");
    RecordingList l;
    dir_reset(CARD, COUNT(CARD));
    recording_list_read(&l, FOLDER, ALL);
    check_whole(&l);
    done(&l);

    recording_list_read(&l, FOLDER, 0);  // only count
    assert(l.state == RecordingListWhole && l.count == 0 && !l.items);
    assert(l.found == CARD_RECORDINGS && l.bytes == CARD_BYTES);
    done(&l);

    dir_reset(CARD, 1);  // no recordings
    recording_list_read(&l, FOLDER, ALL);
    assert(l.state == RecordingListWhole && l.count == 0 && l.found == 0);
    assert(dir.waits == 0);
    done(&l);
    printf("  -> Pass\n");
}

// Every call fails in turn, for every length of time: the list is whole, or
// says it isn't. One failed call is made good.
static void test_a_short_list_says_so(void) {
    printf("Running test_a_short_list_says_so...\n");
    int cases = 0, unreadable = 0;
    for(int only_count = 0; only_count < 2; only_count++) {
        for(long count = 1; count <= 80; count++) {
            for(long from = 0;; from++) {
                dir_reset(CARD, COUNT(CARD));
                dir.bad_from = from;
                dir.bad_count = count;
                RecordingList l;
                recording_list_read(&l, FOLDER, only_count ? 0 : ALL);
                if(count == 1) assert(l.state == RecordingListWhole);
                if(l.state == RecordingListWhole) {
                    if(only_count) assert(l.found == CARD_RECORDINGS && l.bytes == CARD_BYTES);
                    else check_whole(&l);
                } else {
                    assert(l.state == RecordingListUnreadable);
                    assert(dir.waits == RECORDING_LIST_TRIES - 1);
                    unreadable++;
                }
                done(&l);
                cases++;
                if(dir.calls <= from) break;
            }
        }
    }
    assert(unreadable > 1000);
    printf("  %d cases, %d unreadable\n  -> Pass\n", cases, unreadable);
}

// The folder always breaks off at the same place: the list has what comes
// before it, and says there may be more. Also when nothing comes before it, or
// when only the end is missing.
static void test_a_bad_spot_in_the_folder(void) {
    printf("Running test_a_bad_spot_in_the_folder...\n");
    size_t want = 0;
    for(int spot = 0; spot <= COUNT(CARD); spot++) {
        if(spot > 0) {
            const Entry* e = &CARD[spot - 1];
            want += wifi_files_name_valid(e->name) && !e->folder && e->size < 0x80000000LL;
        }
        for(int only_count = 0; only_count < 2; only_count++) {
            dir_reset(CARD, COUNT(CARD));
            dir.bad_spot = spot;
            RecordingList l;
            recording_list_read(&l, FOLDER, only_count ? 0 : ALL);
            assert(l.state == RecordingListUnreadable);
            assert(l.found == want && l.count == (only_count ? 0 : want));
            done(&l);
        }
    }
    assert(want == CARD_RECORDINGS);
    printf("  -> Pass\n");
}

static void test_the_newest_when_there_are_too_many(void) {
    printf("Running test_the_newest_when_there_are_too_many...\n");
    enum { N = 300 };
    static char names[N][48];
    static Entry many[N];
    for(int i = 0; i < N; i++) {
        int number = (i * 77) % N + 1;  // each once, in no order
        snprintf(names[i], sizeof(names[i]), "biomap_%04d_nodate.csv", number);
        many[i] = (Entry){names[i], number, false};
    }
    for(size_t max = 1; max <= N + 1; max += (max < 5 || max > N - 3) ? 1 : 37) {
        dir_reset(many, N);
        RecordingList l;
        recording_list_read(&l, FOLDER, max);
        size_t want = max < N ? max : N;
        assert(l.state == RecordingListWhole && l.count == want && l.found == N);
        assert(l.bytes == N * (N + 1) / 2);
        for(size_t i = 0; i < want; i++) assert(l.items[i].size == N - i);
        done(&l);
    }
    printf("  -> Pass\n");
}

static void test_no_memory(void) {
    printf("Running test_no_memory...\n");
    RecordingList l;
    dir_reset(CARD, COUNT(CARD));
    dir.no_memory = true;
    recording_list_read(&l, FOLDER, ALL);
    assert(l.state == RecordingListNoMemory && l.count == 0 && !l.items && dir.waits == 0);
    done(&l);
    printf("  -> Pass\n");
}

// The page's list, read back by Python in run_tests.sh.
static void test_json(void) {
    printf("Running test_json...\n");
    FILE* f = fopen("build/test_recording_list.json", "w");
    assert(f);
    for(int i = 0; i < 4; i++) {
        dir_reset(CARD, i == 3 ? 0 : COUNT(CARD));
        RecordingList l;
        recording_list_read(&l, FOLDER, i == 1 ? 2 : ALL);
        if(i == 2) l.state = RecordingListUnreadable;
        static char text[2000];
        memset(text, '#', sizeof(text));
        size_t len = recording_list_json(&l, "scary-\"cozy\"", "Cardputer 1.0.0", i - 1, NULL);
        assert(len < sizeof(text));
        assert(recording_list_json(&l, "scary-\"cozy\"", "Cardputer 1.0.0", i - 1, text) == len);
        assert(text[len - 1] == '}' && text[len] == '#');  // not one byte more
        // The page offers "Download all" and "Delete all" only if this is false.
        text[len] = '\0';
        assert(strstr(text, i == 2 ? "\"incomplete\":true," : "\"incomplete\":false,"));
        fprintf(f, "%.*s\n", (int)len, text);
        done(&l);
    }
    fclose(f);
    printf("  -> Pass\n");
}

int main(void) {
    test_a_whole_folder();
    test_a_short_list_says_so();
    test_a_bad_spot_in_the_folder();
    test_the_newest_when_there_are_too_many();
    test_no_memory();
    test_json();
    printf("All recording list tests passed!\n");
    return 0;
}
