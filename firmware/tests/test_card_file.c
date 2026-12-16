// Host tests for the Cardputer's recording file (cardputer/src/card_file.c):
// a card write that fails must not cost a recording.
//
// The pretend file system below copies how the real one (FatFs, inside
// ESP-IDF) behaves around a failed write, which is what the recovery has to
// get right:
//   - the open file remembers the error, and refuses every later write, seek
//     and truncate, while saving (fsync) still works;
//   - bytes that don't fill a whole block wait in memory, and the write that
//     left them there has already said they were taken;
//   - if that write then failed part-way, saving doesn't know about them and
//     leaves them out;
//   - closing the file forgets them, saved or not;
//   - the file's length is in the card's list of files. If writing that list
//     fails, saving again says "done" without writing it; only opening a file
//     or saving something new does. Cutting the file off where it already
//     ends is nothing new.
// card_file.c is built into this file, with its file calls pointed here.

#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

#include "core/biomap_format.h"
#include "core/sd_logger.h"

#define BLOCK 512u
#define CARD_BYTES (9u * 1024u * 1024u)
#define THE_FD 7

static struct {
    // On the card.
    uint8_t  data[CARD_BYTES];
    uint32_t saved_size;  // as the card's list of files has it
    bool     exists;
    uint32_t room;  // the card is full past this many bytes
    // The open file.
    bool     is_open, remembers_error, modified, dirty;
    uint32_t at, size, block;  // block: which one `part` holds
    uint8_t  part[BLOCK];
    // The list of files, in memory until written.
    uint32_t list_size;
    bool     list_dirty;
    // The trouble: block writes from number `bad_from` on fail, `bad_count`
    // of them. `bad_arrives`: the bytes reach the card all the same (it was
    // only too slow to say so).
    long     block_writes, bad_from, bad_count;
    bool     bad_arrives;
    int      bad_opens;  // this many opens of an existing file fail first
    int      bad_seeks;  // and this many seeks
    int      closed_unsaved;  // closed with good bytes still only in memory
} fs;

static void fs_reset(void) {
    memset(&fs, 0, sizeof(fs));
    memset(fs.data, 0xEE, sizeof(fs.data));  // old, deleted recordings
    fs.room = CARD_BYTES;
    fs.bad_from = -1;
}

static bool next_write_is_bad(void) {
    long n = fs.block_writes++;
    return fs.bad_from >= 0 && n >= fs.bad_from && n < fs.bad_from + fs.bad_count;
}

static bool block_write(uint32_t block, const uint8_t* d) {
    bool bad = next_write_is_bad();
    if(!bad || fs.bad_arrives) memcpy(fs.data + block * BLOCK, d, BLOCK);
    return !bad;
}

static bool write_list(void) {
    if(!fs.list_dirty) return true;
    bool bad = next_write_is_bad();
    if(!bad || fs.bad_arrives) fs.saved_size = fs.list_size;
    if(!bad) fs.list_dirty = false;
    return !bad;
}

static bool write_part(void) {
    if(!fs.dirty) return true;
    if(!block_write(fs.block, fs.part)) return false;
    fs.dirty = false;
    return true;
}

static int refuse(void) {
    fs.remembers_error = true;
    errno = EIO;
    return -1;
}

static int fs_open(const char* path, int flags, ...) {
    (void)path;
    assert(!fs.is_open);
    if(flags & O_CREAT) {
        assert(flags & O_EXCL);
        if(fs.exists) {
            errno = EEXIST;
            return -1;
        }
        fs.exists = true;
        fs.saved_size = fs.list_size = 0;
    } else if(!fs.exists || fs.bad_opens > 0 || !write_list()) {
        if(fs.bad_opens > 0) fs.bad_opens--;
        errno = fs.exists ? EIO : ENOENT;
        return -1;
    }
    fs.is_open = true;
    fs.remembers_error = fs.modified = fs.dirty = false;
    fs.at = 0;
    fs.size = fs.list_size;
    fs.block = UINT32_MAX;
    return THE_FD;
}

static ssize_t fs_write(int fd, const void* data, size_t len) {
    assert(fd == THE_FD && fs.is_open);
    if(fs.remembers_error) return refuse();
    const uint8_t* p = data;
    size_t done = 0;
    while(done < len && fs.at < fs.room) {
        size_t n;
        if(fs.at % BLOCK == 0 && !write_part()) return refuse(), done ? (ssize_t)done : -1;
        if(fs.at % BLOCK == 0 && len - done >= BLOCK) {
            if(!block_write(fs.at / BLOCK, p + done)) return refuse(), done ? (ssize_t)done : -1;
            n = BLOCK;
        } else {
            if(fs.block != fs.at / BLOCK) {
                fs.block = fs.at / BLOCK;
                memcpy(fs.part, fs.data + fs.block * BLOCK, BLOCK);
            }
            n = BLOCK - fs.at % BLOCK;
            if(n > len - done) n = len - done;
            memcpy(fs.part + fs.at % BLOCK, p + done, n);
            fs.dirty = true;
        }
        done += n;
        fs.at += (uint32_t)n;
        if(fs.at > fs.size) fs.size = fs.at;
    }
    fs.modified = true;  // only a write that got to its end sets this
    if(done == 0 && len > 0) {
        errno = ENOSPC;
        return -1;
    }
    return (ssize_t)done;
}

static int fs_fsync(int fd) {
    assert(fd == THE_FD && fs.is_open);
    if(!fs.modified) return 0;
    if(write_part()) {
        fs.list_size = fs.size;
        fs.list_dirty = true;
        fs.modified = false;
        if(write_list()) return 0;
    }
    errno = EIO;
    return -1;
}

static off_t fs_lseek(int fd, off_t pos, int whence) {
    assert(fd == THE_FD && fs.is_open && whence == SEEK_SET && pos <= (off_t)CARD_BYTES);
    if(fs.remembers_error) return refuse();
    if(fs.bad_seeks > 0) {
        fs.bad_seeks--;
        return refuse();
    }
    if((uint32_t)pos / BLOCK != fs.block) {
        if(!write_part()) return refuse();
        fs.block = UINT32_MAX;
    }
    fs.at = (uint32_t)pos;
    if(fs.at > fs.size) {
        fs.size = fs.at;  // moving past the end makes the file longer
        fs.modified = true;
    }
    return pos;
}

static int fs_ftruncate(int fd, off_t len) {
    assert(fd == THE_FD && fs.is_open && len == (off_t)fs.at);
    if(fs.remembers_error) return refuse();
    if(fs.at == fs.size) return 0;  // nothing to cut off
    fs.size = (uint32_t)len;
    fs.modified = true;
    if(!write_part()) return refuse();
    return 0;
}

static int fs_close(int fd) {
    assert(fd == THE_FD && fs.is_open);
    int r = fs_fsync(fd);
    if(r != 0) fs.closed_unsaved++;
    fs.is_open = false;
    return r;
}

#define open      fs_open
#define write     fs_write
#define fsync     fs_fsync
#define lseek     fs_lseek
#define ftruncate fs_ftruncate
#define close     fs_close
#include "cardputer/src/card_file.c"
#undef open
#undef write
#undef fsync
#undef lseek
#undef ftruncate
#undef close

// ── The pretend file system does what it says above ─────────────────────

static void test_a_failed_write_is_remembered(void) {
    printf("Running test_a_failed_write_is_remembered...\n");
    static uint8_t bytes[2000];
    fs_reset();
    int fd = fs_open("x", O_WRONLY | O_CREAT | O_EXCL, 0666);
    assert(fs_write(fd, bytes, 100) == 100);
    fs.bad_from = fs.block_writes;
    fs.bad_count = 1;
    assert(fs_write(fd, bytes, 2000) == 412);  // up to the end of block 0, only in memory
    assert(fs_write(fd, bytes, 10) == -1 && errno == EIO);
    assert(fs_lseek(fd, 0, SEEK_SET) == -1);
    assert(fs_ftruncate(fd, 512) == -1);
    assert(fs_fsync(fd) == 0 && fs.saved_size == 512);
    fs_close(fd);
    printf("  -> Pass\n");
}

// ── card_file.c ─────────────────────────────────────────────────────────

static uint8_t sent[64 * 1024];

static void fill_sent(void) {
    for(size_t i = 0; i < sizeof(sent); i++) sent[i] = (uint8_t)(i * 31 + (i >> 8) * 7);
}

// Sends sent[from..to), trying again whenever the card takes less, as the
// card-writing task does. Returns how many tries it took.
static int send_all(CardFile* f, size_t from, size_t to) {
    int tries = 0;
    while(from < to) {
        assert(++tries < 100);
        uint32_t before = f->pos;
        size_t n = card_file_write(f, sent + from, to - from);
        assert(f->pos == before + n);
        from += n;
    }
    return tries;
}

// Every place the trouble can start, for several lengths of trouble, with
// the failed bytes reaching the card or not: the file always ends up whole.
static void test_any_failed_write_is_made_good(void) {
    printf("Running test_any_failed_write_is_made_good...\n");
    // Sizes that end in the middle of a block, on its edge, and past it.
    static const size_t cuts[] = {0, 100, 163, 512, 1024, 5000, 5001, 9216, 17000, 17100, 20000};
    const int pieces = (int)(sizeof(cuts) / sizeof(cuts[0])) - 1;
    int cases = 0, reopened = 0;
    for(int sync_every = 1; sync_every <= 3; sync_every++) {
        for(long count = 1; count <= 6; count++) {
            for(int arrives = 0; arrives < 2; arrives++) {
                for(long from = 0;; from++) {
                    fs_reset();
                    fs.bad_from = from;
                    fs.bad_count = count;
                    fs.bad_arrives = arrives;
                    CardFile f;
                    assert(card_file_open_new(&f, "/sd/x.csv"));
                    for(int i = 0; i < pieces; i++) {
                        send_all(&f, cuts[i], cuts[i + 1]);
                        if((i + 1) % sync_every == 0) {
                            for(int t = 0; !card_file_sync(&f); t++) assert(t < 20);
                        }
                    }
                    for(int t = 0; !card_file_truncate(&f); t++) assert(t < 20);
                    assert(fs.saved_size == cuts[pieces]);  // without a save after it
                    reopened += (int)f.reopens;
                    card_file_close(&f);
                    assert(fs.closed_unsaved == 0);
                    assert(fs.saved_size == cuts[pieces]);
                    assert(memcmp(fs.data, sent, cuts[pieces]) == 0);
                    cases++;
                    if(fs.block_writes <= from) break;  // the trouble came after the end
                }
            }
        }
    }
    assert(reopened > 100);
    printf("  %d cases, file opened again %d times\n  -> Pass\n", cases, reopened);
}

// The bytes an earlier write left in memory must be saved before the file is
// closed: until that works, the file stays open.
static void test_not_closed_until_saved(void) {
    printf("Running test_not_closed_until_saved...\n");
    fs_reset();
    CardFile f;
    assert(card_file_open_new(&f, "/sd/x.csv"));
    assert(card_file_write(&f, sent, 100) == 100);
    fs.bad_from = fs.block_writes;
    fs.bad_count = 3;
    for(int i = 0; i < 3; i++) {
        assert(card_file_write(&f, sent + 100, 900) == 0);
        assert(f.pos == 100 && fs.is_open && f.reopens == 0);
    }
    assert(card_file_write(&f, sent + 100, 900) == 900);
    assert(f.reopens == 1 && f.pos == 1000);
    card_file_close(&f);
    assert(fs.saved_size == 1000 && memcmp(fs.data, sent, 1000) == 0);
    printf("  -> Pass\n");
}

// A save can fail at the card's list of files, after the bytes are on the
// card. When no reserved space is left to cut off, the trim must still get
// the new length onto the card.
static void test_trim_makes_a_failed_save_good(void) {
    printf("Running test_trim_makes_a_failed_save_good...\n");
    for(int again = 0; again < 2; again++) {        // a second save, which says "done"
        for(long trouble = 1; trouble <= 3; trouble++) {
            fs_reset();
            CardFile f;
            assert(card_file_open_new(&f, "/sd/x.csv"));
            assert(card_file_write(&f, sent, 1000) == 1000 && card_file_sync(&f));
            assert(card_file_write(&f, sent + 1000, 700) == 700);
            fs.bad_from = fs.block_writes + 1;  // the last part-block, then the list
            fs.bad_count = trouble;
            assert(!card_file_sync(&f) && fs.saved_size == 1000);
            if(again) assert(card_file_sync(&f) && fs.saved_size == 1000);
            int tries = 1;
            while(!card_file_truncate(&f)) assert(++tries < 5);
            assert(tries == trouble);
            assert(fs.saved_size == 1700);
            card_file_close(&f);
            assert(fs.saved_size == 1700 && memcmp(fs.data, sent, 1700) == 0);
        }
    }
    printf("  -> Pass\n");
}

static void test_opening_again_can_fail(void) {
    printf("Running test_opening_again_can_fail...\n");
    fs_reset();
    CardFile f;
    assert(card_file_open_new(&f, "/sd/x.csv"));
    assert(card_file_write(&f, sent, 700) == 700);
    fs.bad_from = fs.block_writes;
    fs.bad_count = 1;
    fs.bad_opens = 2;
    fs.bad_seeks = 2;
    assert(card_file_write(&f, sent + 700, 900) == 0);
    for(int i = 0; i < 4; i++) {
        assert(i % 2 ? !card_file_sync(&f) : card_file_write(&f, sent + 700, 900) == 0);
        assert(!fs.is_open && f.pos == 700);
    }
    assert(card_file_write(&f, sent + 700, 900) == 900);
    card_file_close(&f);
    assert(fs.saved_size == 1600 && memcmp(fs.data, sent, 1600) == 0);
    printf("  -> Pass\n");
}

// A full card isn't a fault: what fitted is kept, and nothing is reopened.
static void test_card_full(void) {
    printf("Running test_card_full...\n");
    fs_reset();
    fs.room = 2048;
    CardFile f;
    assert(card_file_open_new(&f, "/sd/x.csv"));
    assert(card_file_write(&f, sent, 1500) == 1500);
    assert(card_file_write(&f, sent + 1500, 1500) == 548);
    assert(card_file_write(&f, sent + 2048, 952) == 0);
    assert(f.pos == 2048 && !f.broken && f.reopens == 0);
    assert(card_file_truncate(&f));
    card_file_close(&f);
    assert(fs.saved_size == 2048 && memcmp(fs.data, sent, 2048) == 0);
    printf("  -> Pass\n");
}

static void test_never_opens_over_a_file(void) {
    printf("Running test_never_opens_over_a_file...\n");
    fs_reset();
    CardFile f;
    assert(card_file_open_new(&f, "/sd/x.csv"));
    assert(card_file_write(&f, sent, 600) == 600);
    card_file_close(&f);
    CardFile g;
    assert(!card_file_open_new(&g, "/sd/x.csv") && errno == EEXIST);
    assert(card_file_write(&g, sent, 10) == 0 && !card_file_sync(&g) && !card_file_truncate(&g));
    card_file_close(&g);
    assert(fs.saved_size == 600 && memcmp(fs.data, sent, 600) == 0);
    char longest[200];
    memset(longest, 'a', sizeof(longest));
    longest[sizeof(longest) - 1] = '\0';
    assert(!card_file_open_new(&g, longest) && errno == ENAMETOOLONG);
    printf("  -> Pass\n");
}

// ── A whole recording, through the shared logger ────────────────────────

static uint32_t now_ms;

static SdOpenResult log_open(void* ctx, const char* name) {
    if(card_file_open_new(ctx, name)) return SdOpenOk;
    return errno == EEXIST ? SdOpenNameTaken : SdOpenFailed;
}
static size_t   log_write(void* ctx, const void* d, size_t n) { return card_file_write(ctx, d, n); }
static bool     log_sync(void* ctx) { return card_file_sync(ctx); }
static bool     log_seek(void* ctx, uint32_t pos) { return card_file_seek(ctx, pos); }
// Tries again as plat_truncate() in cardputer/src/sd_cardputer.cpp does.
static bool log_truncate(void* ctx) {
    for(int tries = 0; tries < 5; tries++) {
        if(card_file_truncate(ctx)) return true;
    }
    return false;
}
static void     log_close(void* ctx) { card_file_close(ctx); }
static uint32_t log_now(void* ctx) { (void)ctx; return now_ms; }

// Two minutes of rows with a save every 10 s, then the stop, as the session
// does it (flush_before_stop() in core/biomap_session.c): everything left is
// saved, with one more try if that fails. `bad_from` counts from the start
// of the recording itself. Returns how often the file was opened again, and
// leaves the result in fs.data.
static uint32_t record(long bad_from, long bad_count) {
    fs_reset();
    CardFile file = CARD_FILE_CLOSED;
    SdPlatform p = {.ctx = &file, .open_new = log_open, .write = log_write, .sync = log_sync,
                    .seek = log_seek, .truncate = log_truncate, .close = log_close, .now_ms = log_now};
    SdLogger* l = sd_logger_create(&p, BLOCK);
    assert(sd_logger_start(l, "time_s,gsr_ns\n", "test"));
    if(bad_from >= 0) fs.bad_from = fs.block_writes + bad_from;
    fs.bad_count = bad_count;
    for(int row = 1; row <= 1200; row++) {
        char text[80];
        int n = snprintf(text, sizeof(text), "%d.%d,12345.67,51.5000000,-0.1000000,%06d\n",
                         row / 10, row % 10, row * 7);
        assert(sd_logger_batch_append(l, text, (size_t)n));  // false: a row lost
        now_ms += 100;
        if(row % 100 == 0) sd_logger_batch_flush(l);
    }
    if(sd_logger_batch_flush_all(l) < 0) sd_logger_batch_flush_all(l);
    uint32_t reopens = file.reopens;
    sd_logger_stop(l, 0);
    sd_logger_destroy(l);
    assert(!fs.is_open);
    return reopens;
}

// Reads the file as the visualiser does: the "# End" line must be the last
// one, and its byte count and checksum must fit what comes before it.
// Returns its row count.
static unsigned long check_end_line(void) {
    static char text[CARD_BYTES + 1];
    memcpy(text, fs.data, fs.saved_size);
    text[fs.saved_size] = '\0';
    char* end = strstr(text, "# End rows:");
    assert(end);
    unsigned long rows, bytes, crc;
    assert(sscanf(end, "# End rows:%lu bytes:%lu crc32:%lx", &rows, &bytes, &crc) == 3);
    assert(bytes == (unsigned long)(end - text));
    assert((uint32_t)~biomap_crc32_update(0xFFFFFFFFu, text, bytes) == (uint32_t)crc);
    assert(strchr(end, '\n') == text + fs.saved_size - 1);
    return rows;
}

// Trouble starting at every block the recording writes, 1 to 3 writes long.
static void test_a_recording_survives_failed_writes(void) {
    printf("Running test_a_recording_survives_failed_writes...\n");
    assert(record(-1, 0) == 0);
    assert(check_end_line() == 1200);
    const long blocks = fs.block_writes;

    int recordings = 0, reopened = 0;
    for(long from = 0; from < blocks; from++) {
        for(long count = 1; count <= 3; count++) {
            if(record(from, count) > 0) reopened++;
            assert(check_end_line() == 1200);
            recordings++;
        }
    }
    assert(reopened > recordings / 2);
    printf("  %d recordings, all whole; %d had to open the file again\n", recordings, reopened);
    printf("  -> Pass\n");
}

int main(void) {
    fill_sent();
    test_a_failed_write_is_remembered();
    test_any_failed_write_is_made_good();
    test_not_closed_until_saved();
    test_trim_makes_a_failed_save_good();
    test_opening_again_can_fail();
    test_card_full();
    test_never_opens_over_a_file();
    test_a_recording_survives_failed_writes();
    printf("\nAll card_file host tests passed!\n");
    return 0;
}
