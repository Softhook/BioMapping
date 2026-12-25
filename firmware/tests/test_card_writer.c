// Host tests for getting a recording onto the Cardputer's SD card
// (cardputer/src/card_writer.c): whole recordings through the shared logger,
// with a pretend card that is slow, fails, gets stuck or dies.
//
// On the Cardputer the main loop and the card-writing task run on two cores
// at once. Here they are two threads, but only one runs at a time, on a
// pretend clock. They can change over wherever it could matter: around every
// lock, at every wait and during every block that goes to the card. Which
// one goes next comes from a random number with a known start, so every case
// takes its own order and always the same one. If both wait for each other
// for ever, the test stops.

#include <assert.h>
#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "core/biomap_format.h"
#include "core/sd_logger.h"
#include "pretend_card.h"

// ── Two threads taking turns ────────────────────────────────────────────

enum { LOOP, TASK };  // the main loop, the card-writing task
#define FOREVER UINT32_MAX

static struct {
    pthread_mutex_t mutex;
    pthread_cond_t  turn[2];
    int      running;
    bool     there[2];
    uint32_t sleeps_until[2];  // 0: awake
    bool     wants_lock[2];
    int      lock_owner;       // -1: free
    bool     woken, stop;      // for the task
    uint32_t now;
    uint32_t random;
    uint32_t task_share;  // how often the task goes next when both could, of 16
    int      changes;
} sim = {.mutex = PTHREAD_MUTEX_INITIALIZER,
         .turn = {PTHREAD_COND_INITIALIZER, PTHREAD_COND_INITIALIZER}};

static uint32_t next_random(void) {
    sim.random ^= sim.random << 13;
    sim.random ^= sim.random >> 17;
    sim.random ^= sim.random << 5;
    return sim.random;
}

static bool can_run(int t) {
    if(!sim.there[t]) return false;
    if(sim.sleeps_until[t] != 0) {
        bool up = sim.now >= sim.sleeps_until[t] || (t == TASK && sim.woken);
        if(!up) return false;
    }
    return !sim.wants_lock[t] || sim.lock_owner < 0;
}

static void wait_for_turn(int me) {
    while(sim.running != me) pthread_cond_wait(&sim.turn[me], &sim.mutex);
}

// Lets the other thread go if it is its turn. With both asleep, the clock
// moves on to the first one to wake.
static void change_over(void) {
    int me = sim.running;
    if(!can_run(LOOP) && !can_run(TASK)) {
        uint32_t first = FOREVER;
        for(int t = 0; t < 2; t++) {
            if(sim.there[t] && !sim.wants_lock[t] && sim.sleeps_until[t] < first) {
                first = sim.sleeps_until[t];
            }
        }
        assert(first != FOREVER);  // both wait for ever
        sim.now = first;
    }
    int next = can_run(LOOP) ? LOOP : TASK;
    if(can_run(LOOP) && can_run(TASK)) next = next_random() % 16 < sim.task_share ? TASK : LOOP;
    if(next == me) return;
    sim.changes++;
    sim.running = next;
    pthread_cond_signal(&sim.turn[next]);
    if(sim.there[me]) wait_for_turn(me);
}

static void sleep_until(uint32_t when) {
    int me = sim.running;
    sim.sleeps_until[me] = when;
    do change_over(); while(!can_run(me));
    sim.sleeps_until[me] = 0;
}

static void p_lock(void* ctx) {
    (void)ctx;
    int me = sim.running;
    assert(sim.lock_owner != me);
    change_over();
    sim.wants_lock[me] = true;
    while(sim.lock_owner >= 0) change_over();
    sim.wants_lock[me] = false;
    sim.lock_owner = me;
    change_over();
}

static void p_unlock(void* ctx) {
    (void)ctx;
    assert(sim.lock_owner == sim.running);
    sim.lock_owner = -1;
    change_over();
}

static void p_wake(void* ctx) {
    (void)ctx;
    sim.woken = true;
    change_over();
}

static void p_wait(void* ctx, uint32_t ms) {
    (void)ctx;
    sleep_until(sim.now + ms);
}

static uint32_t p_now(void* ctx) {
    (void)ctx;
    return sim.now;
}

// ── The card, used by one thread at a time ──────────────────────────────

static struct {
    bool     in_use;
    uint32_t bad_since, bad_until;  // trouble between these two times
    uint32_t bad_ms;      // how long a block that fails takes
    long     slow_every;  // every so many blocks one takes slow_ms (0: none)
    uint32_t slow_ms;
    int      questions;   // times the card was asked whether it is stuck
    int      warnings, reopened;  // lines in the log
} card;

static bool bad_now(void) {
    return sim.now >= card.bad_since && sim.now < card.bad_until;
}

static void card_begin(void) {
    assert(!card.in_use);  // the other thread is in the middle of something
    assert(sim.lock_owner != sim.running);  // would hold up the other thread
    card.in_use = true;
}

static void on_block(bool bad) {
    uint32_t ms = bad ? card.bad_ms : 0;
    if(card.slow_every > 0 && fs.block_writes % card.slow_every == 0) ms += card.slow_ms;
    if(ms > 0) sleep_until(sim.now + ms);
    else change_over();
}

#define ON_CARD(type, call) \
    card_begin();           \
    type r = call;          \
    card.in_use = false;    \
    return r

static int c_open(const char* path, int flags, ...) { ON_CARD(int, fs_open(path, flags, 0666)); }
static ssize_t c_write(int fd, const void* d, size_t n) {
    // Whole blocks have to start on a 4-byte boundary, or the driver borrows
    // 8 KB to copy them to.
    size_t part = (BLOCK - fs.at % BLOCK) % BLOCK;
    if(sim.there[TASK] && n >= part + BLOCK) assert(((uintptr_t)d + part) % 4 == 0);
    ON_CARD(ssize_t, fs_write(fd, d, n));
}
static int c_fsync(int fd) { ON_CARD(int, fs_fsync(fd)); }
static off_t c_lseek(int fd, off_t pos, int from) { ON_CARD(off_t, fs_lseek(fd, pos, from)); }
static int c_ftruncate(int fd, off_t len) { ON_CARD(int, fs_ftruncate(fd, len)); }
static int c_close(int fd) { ON_CARD(int, fs_close(fd)); }

static int c_unlink(const char* path) {
    card_begin();
    card.in_use = false;
    assert(!fs.is_open);
    bool here = fs.exists && strcmp(path, fs.path) == 0;
    if(fs.stuck || !here) {
        errno = fs.stuck ? EIO : ENOENT;
        return -1;
    }
    fs.exists = false;
    return 0;
}

static void p_unstick(void* ctx) {
    (void)ctx;
    card_begin();
    card.in_use = false;
    card.questions++;
    // Starting it again only works once the trouble is over.
    long n = fs.block_writes;
    if(n >= fs.bad_from && n < fs.bad_from + fs.bad_count) fs.block_writes++;
    else if(!bad_now()) fs.stuck = false;
}

static void p_log(void* ctx, SdLogLevel level, const char* line) {
    (void)ctx;
    if(level != SdLogInfo) card.warnings++;
    if(strstr(line, "opened the file again")) card.reopened++;
    if(getenv("SHOW_LOG")) printf("    %7u ms  %s\n", (unsigned)sim.now, line);
}

// card_file.c and card_writer.c are built into this file, with their file
// calls going to the pretend card.
#define open      c_open
#define write     c_write
#define fsync     c_fsync
#define lseek     c_lseek
#define ftruncate c_ftruncate
#define close     c_close
#define unlink    c_unlink
#include "cardputer/src/card_file.c"
#undef open
#undef write  // SdPlatform has functions with these two names
#undef close
#include "cardputer/src/card_writer.c"
#undef fsync
#undef lseek
#undef ftruncate
#undef unlink

// ── The session around it ───────────────────────────────────────────────

static CardWriter writer;

// The loop of writer_task() in cardputer/src/sd_cardputer.cpp.
static void* task_main(void* arg) {
    (void)arg;
    pthread_mutex_lock(&sim.mutex);
    wait_for_turn(TASK);
    while(!sim.stop) {
        bool retrying = card_writer_retrying(&writer);
        sleep_until(retrying ? sim.now + CARD_WRITER_RETRY_MS : FOREVER);
        sim.woken = false;
        card_writer_work(&writer);
    }
    sim.there[TASK] = false;
    change_over();
    pthread_mutex_unlock(&sim.mutex);
    return NULL;
}

typedef struct {
    long     from;   // the first block write that fails, counted from the
    bool     at_start;  // end of the start, or from its beginning; -1: none
    long     count;  // how many fail
    bool     arrives, sticks;
    uint32_t bad_ms;
    uint32_t bad_at_ms, bad_for_ms;  // trouble by the clock, from the first row
    long     slow_every;
    uint32_t slow_ms;
    uint32_t room;   // 0: plenty
    bool     direct;  // no memory for the queue
    uint32_t seed;
    int      rows;
} Case;

typedef struct {
    bool     started;
    bool     said_whole;  // the session would play its normal stop sound
    uint32_t held_ms;     // the longest the card held up the rows
    uint32_t stop_ms;
    uint32_t peak_ms;
    long     start_blocks, blocks;
    int      lost_rows, failed_saves;
} Result;

static char   expected[256 * 1024];  // what the file should hold, up to "# End"
static size_t expected_len;

static const char HEADER[] =
    "# A header as long as a real one, which is more than one block.\n"
    "# ..........................................................................................\n"
    "# ..........................................................................................\n"
    "# ..........................................................................................\n"
    "# ..........................................................................................\n"
    "# ..........................................................................................\n"
    "# ..........................................................................................\n"
    "time_s,gsr_ns,lat,lon,x\n";

// One recording, the way core/biomap_session.c makes it: ten rows a second,
// a save every ten seconds, and at the stop two goes at the last save
// (flush_before_stop()).
static void record(SdLogger* l, const Case* c, const char* name, Result* r) {
    if(c->from >= 0 && c->at_start) fs.bad_from = fs.block_writes + c->from;
    long before = fs.block_writes;
    r->started = sd_logger_start(l, HEADER, name);
    r->start_blocks = fs.block_writes - before;
    if(!r->started) return;
    if(c->from >= 0 && !c->at_start) fs.bad_from = fs.block_writes + c->from;
    before = fs.block_writes;

    expected_len = (size_t)snprintf(expected, sizeof(expected), "# Integrity: crc32 v1\n%s", HEADER);
    uint32_t due = sim.now;
    card.bad_since = sim.now + c->bad_at_ms;
    card.bad_until = card.bad_since + c->bad_for_ms;
    for(int row = 1; row <= c->rows; row++) {
        due += 100;
        if(sim.now < due) sleep_until(due);
        uint32_t t0 = sim.now;
        char text[80];
        int n = snprintf(text, sizeof(text), "%d.%d,12345.67,51.5000000,-0.1000000,%06d\n",
                         row / 10, row % 10, row * 7);
        if(sd_logger_batch_append(l, text, (size_t)n)) {
            memcpy(expected + expected_len, text, (size_t)n + 1);
            expected_len += (size_t)n;
        } else {
            r->lost_rows++;
        }
        if(row % 100 == 0 && sd_logger_batch_flush(l) < 0) r->failed_saves++;
        if(sim.now - t0 > r->held_ms) r->held_ms = sim.now - t0;
    }
    uint32_t t0 = sim.now;
    r->said_whole = card_writer_last_save(&writer, l) >= 0 || card_writer_last_save(&writer, l) >= 0;
    sd_logger_stop(l, 0);
    r->stop_ms = sim.now - t0;
    r->blocks = fs.block_writes - before;
    r->peak_ms = card_writer_peak_ms(&writer);
    assert(!fs.is_open);
}

static const CardWriterPlatform PLATFORM = {
    .lock = p_lock, .unlock = p_unlock, .wake = p_wake, .wait_ms = p_wait,
    .now_ms = p_now, .unstick = p_unstick, .log = p_log,
};
static _Alignas(8) uint8_t queue[16 * 1024];  // as on the Cardputer
static SdPlatform sd;  // the functions the logger writes through

// Everything new: the card, the clock and, unless writing directly, the task.
static SdLogger* power_on(const Case* c, pthread_t* task) {
    fs_reset();
    fs.bad_count = c->count;
    fs.bad_arrives = c->arrives;
    fs.bad_sticks = c->sticks;
    fs.on_block = on_block;
    fs.bad_now = bad_now;
    if(c->room) fs.room = c->room;
    memset(&card, 0, sizeof(card));
    card.bad_ms = c->bad_ms;
    card.slow_every = c->slow_every;
    card.slow_ms = c->slow_ms;

    pthread_mutex_lock(&sim.mutex);
    sim.running = LOOP;
    sim.there[LOOP] = true;
    sim.there[TASK] = false;
    sim.sleeps_until[LOOP] = sim.sleeps_until[TASK] = 0;
    sim.wants_lock[LOOP] = sim.wants_lock[TASK] = false;
    sim.lock_owner = -1;
    sim.woken = sim.stop = false;
    sim.now = 1000;
    sim.random = c->seed * 2654435761u + 1u;
    static const uint32_t SHARES[] = {8, 1, 15, 4};
    sim.task_share = SHARES[c->seed % 4];

    card_writer_init(&writer, &PLATFORM, "/sd/biomapping");
    card_writer_set_queue(&writer, c->direct ? NULL : queue, sizeof(queue));
    sd = card_writer_sd_platform(&writer);
    SdLogger* l = sd_logger_create(&sd, BLOCK);
    if(!c->direct) {
        int err = pthread_create(task, NULL, task_main, NULL);
        assert(err == 0);
        sim.there[TASK] = true;
    }
    return l;
}

static void power_off(const Case* c, SdLogger* l, pthread_t* task) {
    sd_logger_destroy(l);
    if(!c->direct) {
        sim.stop = sim.woken = true;
        while(sim.there[TASK]) p_wait(NULL, 1);
    }
    pthread_mutex_unlock(&sim.mutex);
    if(!c->direct) pthread_join(*task, NULL);
}

static Result one_recording(const Case* c) {
    pthread_t task;
    Result r = {0};
    SdLogger* l = power_on(c, &task);
    record(l, c, "x.csv", &r);
    power_off(c, l, &task);
    return r;
}

// The file holds every row that was taken, in order.
static bool rows_are_there(void) {
    return fs.exists && fs.saved_size >= expected_len && memcmp(fs.data, expected, expected_len) == 0;
}

// The file holds every row, then a right "# End" line, then nothing.
static bool file_is_whole(int rows) {
    if(!rows_are_there()) return false;
    char end[256];
    size_t len = fs.saved_size - expected_len;
    if(len >= sizeof(end)) return false;
    memcpy(end, fs.data + expected_len, len);
    end[len] = '\0';
    unsigned long got_rows, bytes, crc;
    if(sscanf(end, "# End rows:%lu bytes:%lu crc32:%lx", &got_rows, &bytes, &crc) != 3) return false;
    return (int)got_rows == rows && bytes == expected_len &&
           (uint32_t)~biomap_crc32_update(0xFFFFFFFFu, expected, expected_len) == (uint32_t)crc &&
           strchr(end, '\n') == end + len - 1;
}

// ── The tests ───────────────────────────────────────────────────────────

static int problems;

// Prints the first few of each test.
static void problem(const char* what, const Case* c, const Result* r) {
    static const char* last = NULL;
    static int shown = 0;
    if(what != last) shown = 0;
    last = what;
    problems++;
    if(shown++ < 4) {
        printf("  PROBLEM: %s\n    from %ld%s, %ld long, %s%s%s, failing takes %u ms, seed %u, %d rows"
               " (started %d, said whole %d, stop took %u ms, held %u ms, file %u of %u bytes)\n",
               what, c->from, c->at_start ? " of the start" : "", c->count, c->direct ? "direct" : "queued",
               c->sticks ? ", sticks" : "", c->arrives ? ", arrives" : "", (unsigned)c->bad_ms,
               (unsigned)c->seed, c->rows, r->started, r->said_whole, (unsigned)r->stop_ms,
               (unsigned)r->held_ms, (unsigned)fs.saved_size, (unsigned)expected_len);
    }
}

// Different lengths, so the end falls all over a block.
static int rows_for(uint32_t seed) {
    return 210 + (int)(seed * 7 % 90);
}

// How many blocks this recording writes when nothing is wrong.
static long blocks_of(Case c) {
    c.from = -1;
    Result r = one_recording(&c);
    return r.blocks;
}

static void test_nothing_wrong(void) {
    printf("Running test_nothing_wrong...\n");
    for(uint32_t seed = 0; seed < 60; seed++) {
        Case c = {.from = -1, .seed = seed, .rows = rows_for(seed), .direct = seed % 2};
        pthread_t task;
        SdLogger* l = power_on(&c, &task);
        for(int file = 0; file < 2; file++) {
            Result r = {0};
            record(l, &c, file ? "b.csv" : "a.csv", &r);
            if(!r.started || !r.said_whole || !file_is_whole(c.rows)) problem("not whole", &c, &r);
            assert(card.warnings == 0 && writer.file.reopens == 0 && r.failed_saves == 0);
            assert(r.held_ms == 0 && r.stop_ms < 50 && r.peak_ms == 0);
        }
        assert(card.questions == 2);  // only before each recording
        power_off(&c, l, &task);
    }
}

// Trouble of 1 to 3 block writes, starting at every block of the recording.
static void test_short_trouble(void) {
    printf("Running test_short_trouble...\n");
    int cases = 0, changes = sim.changes;
    for(int kind = 0; kind < 16; kind++) {
        Case c = {.direct = kind & 1, .sticks = kind & 2, .arrives = kind & 4, .bad_ms = kind & 8 ? 2000 : 0};
        for(c.count = 1; c.count <= 3; c.count++) {
            c.rows = rows_for((uint32_t)(kind * 3 + c.count));
            long blocks = blocks_of(c);
            for(c.from = 0; c.from < blocks; c.from++) {
                c.seed = (uint32_t)cases++;
                Result r = one_recording(&c);
                if(!r.started || r.lost_rows || !r.said_whole || !file_is_whole(c.rows)) {
                    problem("not whole after a short trouble", &c, &r);
                }
                if(!c.direct && r.held_ms > 0) problem("the card held up the rows", &c, &r);
            }
        }
    }
    printf("  %d recordings, %d change-overs\n", cases, sim.changes - changes);
}

// Trouble of up to 25 s that is over 5 s after the stop at the latest.
static void test_long_trouble(void) {
    printf("Running test_long_trouble...\n");
    const uint32_t cases = 600;
    for(uint32_t seed = 0; seed < cases; seed++) {
        Case c = {.from = -1, .seed = seed, .rows = rows_for(seed), .direct = seed % 3 == 0,
                  .sticks = seed % 2, .arrives = seed % 5 == 0, .bad_ms = seed % 7 == 0 ? 2000 : 0};
        uint32_t end = (uint32_t)c.rows * 100 + seed * 37 % 5000;
        c.bad_for_ms = 100 + seed * 7919 % 25000;
        if(c.bad_for_ms > end) c.bad_for_ms = end;
        c.bad_at_ms = seed % 2 ? end - c.bad_for_ms : seed * 104729 % (end - c.bad_for_ms + 1);
        Result r = one_recording(&c);
        if(!r.started || r.lost_rows || !r.said_whole || !file_is_whole(c.rows)) {
            problem("not whole after a long trouble", &c, &r);
        }
        if(!c.direct && r.held_ms > 0) problem("the card held up the rows", &c, &r);
    }
    printf("  %u recordings\n", (unsigned)cases);
}

// Trouble while a recording starts. It may refuse to start, but then the
// next one must, once the trouble is over.
static void test_trouble_at_the_start(void) {
    printf("Running test_trouble_at_the_start...\n");
    int cases = 0, refused = 0;
    for(int kind = 0; kind < 8; kind++) {
        Case c = {.direct = kind & 1, .sticks = kind & 2, .arrives = kind & 4, .at_start = true};
        for(c.count = 1; c.count <= 4; c.count++) {
            long start_blocks = 1;
            for(c.from = 0; c.from < start_blocks; c.from++) {
                for(int again = 0; again < 4; again++) {
                    c.seed = (uint32_t)cases++;
                    c.rows = rows_for(c.seed);
                    pthread_t task;
                    Result r = {0};
                    SdLogger* l = power_on(&c, &task);
                    record(l, &c, "a.csv", &r);
                    if(r.start_blocks > start_blocks) start_blocks = r.start_blocks;
                    if(!r.started) {
                        refused++;
                        Case fine = c;
                        fine.from = -1;
                        fs.bad_from = -1;
                        record(l, &fine, "b.csv", &r);
                        if(!r.started) problem("no recording starts any more", &c, &r);
                    }
                    if(r.started && (r.lost_rows || !r.said_whole || !file_is_whole(c.rows))) {
                        problem("not whole after trouble at the start", &c, &r);
                    }
                    power_off(&c, l, &task);
                }
            }
        }
    }
    assert(refused > 0);
    printf("  %d recordings, %d refused to start at first\n", cases, refused);
}

// The card dies for good, at every block. The stop must end, in a time
// someone will wait for, and must only say all is well if every row is there.
static void test_dead_card(void) {
    printf("Running test_dead_card...\n");
    int cases = 0, said_whole = 0;
    uint32_t longest = 0;
    for(int kind = 0; kind < 8; kind++) {
        Case c = {.direct = kind & 1, .sticks = kind & 2, .arrives = kind & 4, .count = 1000000000};
        c.rows = rows_for((uint32_t)kind);
        long blocks = blocks_of(c);
        for(c.from = 0; c.from <= blocks; c.from++) {
            c.seed = (uint32_t)cases++;
            Result r = one_recording(&c);
            // Two saves follow a death this early: the session must hear of it.
            if(c.from < 5 && r.failed_saves == 0) problem("the failure wasn't passed on", &c, &r);
            if(r.said_whole && !rows_are_there()) problem("said all is well, but rows are missing", &c, &r);
            if(!c.direct && r.held_ms > 0) problem("the card held up the rows", &c, &r);
            if(r.stop_ms > longest) longest = r.stop_ms;
            said_whole += r.said_whole;
        }
    }
    assert(longest < 16100);
    printf("  %d recordings, %d said to be whole; longest stop %u ms\n", cases, said_whole, (unsigned)longest);
}

// Blocks that take most of a second, now and then, but work.
static void test_slow_card(void) {
    printf("Running test_slow_card...\n");
    for(uint32_t seed = 0; seed < 60; seed++) {
        Case c = {.from = -1, .seed = seed, .rows = 600, .slow_every = 5 + seed % 23, .slow_ms = 900};
        Result r = one_recording(&c);
        if(!r.started || r.lost_rows || !r.said_whole || !file_is_whole(c.rows)) problem("not whole", &c, &r);
        if(r.held_ms > 0) problem("the card held up the rows", &c, &r);
        assert(r.peak_ms >= 900);
    }
}

// A full card: what fitted stays, with no old data behind it, and the stop
// says the recording is incomplete.
static void test_full_card(void) {
    printf("Running test_full_card...\n");
    for(uint32_t seed = 0; seed < 60; seed++) {
        Case c = {.from = -1, .seed = seed, .rows = 300, .room = (4 + seed % 15) * BLOCK, .direct = seed % 2};
        Result r = one_recording(&c);
        assert(r.started);
        bool good = fs.saved_size == c.room && memcmp(fs.data, expected, fs.saved_size) == 0;
        if(r.said_whole || !good) problem("wrong on a full card", &c, &r);
    }
}

// With no memory for the queue the rows do wait for the card, but only for
// one try, also in a recording that follows another.
static void test_direct_tries_once_while_recording(void) {
    printf("Running test_direct_tries_once_while_recording...\n");
    Case c = {.from = -1, .rows = 250, .direct = true};
    pthread_t task;
    Result r = {0};
    SdLogger* l = power_on(&c, &task);
    record(l, &c, "a.csv", &r);
    assert(r.said_whole);
    c.bad_at_ms = 5000;
    c.bad_for_ms = 10000;
    record(l, &c, "b.csv", &r);
    assert(r.failed_saves == 1 && r.held_ms == 0 && r.said_whole && file_is_whole(c.rows));
    power_off(&c, l, &task);
}

// One call at a time, for what the shared logger never does or never sees.
static void test_single_calls(void) {
    printf("Running test_single_calls...\n");
    char text[1500];
    for(size_t i = 0; i < sizeof(text); i++) text[i] = (char)('a' + i * 7 % 26);
    for(uint32_t seed = 0; seed < 40; seed++) {
        Case c = {.from = -1, .count = 1, .sticks = true, .seed = seed};
        pthread_t task;
        SdLogger* l = power_on(&c, &task);

        // The first save says yes only once the bytes are on the card.
        assert(sd.open_new(sd.ctx, "a.csv") == SdOpenOk);
        assert(sd.write(sd.ctx, text, 100) == 100 && sd.sync(sd.ctx));
        assert(fs.saved_size == 100 && memcmp(fs.data, text, 100) == 0);

        // A failed save is passed on once. It left the card stuck, which is
        // put right before the next write, not after that has failed too.
        fs.bad_from = fs.block_writes;
        assert(sd.write(sd.ctx, text + 100, 100) == 100);
        p_wait(NULL, 10);
        assert(!sd.sync(sd.ctx) && fs.stuck);
        assert(sd.write(sd.ctx, text + 200, 100) == 100);
        p_wait(NULL, 10);
        assert(sd.sync(sd.ctx) && fs.saved_size == 300 && card.reopened == 0);

        // Moving waits for the queue.
        assert(sd.write(sd.ctx, text + 300, 1000) == 1000);
        assert(sd.seek(sd.ctx, 1200) && writer.file.pos == 1200 && writer.q.count == 0);
        assert(sd.truncate(sd.ctx) && fs.saved_size == 1200 && memcmp(fs.data, text, 1200) == 0);

        // A failed save at the very end isn't held against the next file.
        fs.bad_from = fs.block_writes;
        assert(sd.write(sd.ctx, text, 100) == 100);
        sd.close(sd.ctx);
        assert(sd.open_new(sd.ctx, "b.csv") == SdOpenOk);
        assert(sd.write(sd.ctx, text, 100) == 100 && sd.sync(sd.ctx));

        // Closing in the middle of a try waits for that try.
        fs.bad_sticks = false;
        card.bad_ms = 2000;
        card.bad_since = sim.now;
        card.bad_until = FOREVER;
        assert(sd.write(sd.ctx, text, sizeof(text)) == sizeof(text));
        p_wait(NULL, 3500);
        assert(writer.busy && writer.write_fails == 1);
        sd.close(sd.ctx);
        assert(!writer.busy && writer.q.count == 0 && !fs.is_open);
        assert(!card_writer_retrying(&writer));
        p_wait(NULL, 5000);
        power_off(&c, l, &task);
    }
}

int main(void) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    test_nothing_wrong();
    test_short_trouble();
    test_long_trouble();
    test_trouble_at_the_start();
    test_dead_card();
    test_slow_card();
    test_full_card();
    test_direct_tries_once_while_recording();
    test_single_calls();
    if(problems > 0) {
        printf("\n%d problems\n", problems);
        return 1;
    }
    printf("\nAll card_writer host tests passed!\n");
    return 0;
}
