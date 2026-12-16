// Host tests for the Cardputer's recording file (cardputer/src/card_file.c):
// a card write that fails must not cost a recording. Whole recordings, with
// the queue and the retries, are in test_card_writer.c.

#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

#include "pretend_card.h"

// card_file.c is built into this file, with its file calls going to the
// pretend card.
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
            assert(fs.saved_size == 1700 && !f.unsaved);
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

int main(void) {
    fill_sent();
    test_a_failed_write_is_remembered();
    test_any_failed_write_is_made_good();
    test_not_closed_until_saved();
    test_trim_makes_a_failed_save_good();
    test_opening_again_can_fail();
    test_card_full();
    test_never_opens_over_a_file();
    printf("\nAll card_file host tests passed!\n");
    return 0;
}
