#pragma once

// A pretend SD card and file system for the tests of the Cardputer's
// recording file (test_card_file.c, test_card_writer.c). It copies how the
// real file system (FatFs, inside ESP-IDF) behaves around a failed write,
// which is what the recovery has to get right:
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
// The card can also get stuck, as a real one does when the driver gives up
// in the middle of several blocks: it then refuses everything until the test
// clears `stuck`.
//
// It holds one file at a time: creating one under another name replaces it.
// A test builds card_file.c into itself, with its file calls pointed here.

#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

#define BLOCK 512u
#define CARD_BYTES (9u * 1024u * 1024u)
#define THE_FD 7

static struct {
    // On the card.
    uint8_t  data[CARD_BYTES];
    uint32_t saved_size;  // as the card's list of files has it
    bool     exists;
    char     path[96];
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
    bool (*bad_now)(void);  // if set: trouble also while this says so
    bool     bad_arrives;
    int      bad_opens;  // this many opens of an existing file fail first
    int      bad_seeks;  // and this many seeks
    int      closed_unsaved;  // closed with good bytes still only in memory
    bool     bad_sticks;  // the trouble also leaves the card stuck
    bool     stuck;
    void (*on_block)(bool bad);  // called during every block write, if set
} fs;

static void fs_reset(void) {
    memset(&fs, 0, sizeof(fs));
    memset(fs.data, 0xEE, sizeof(fs.data));  // old, deleted recordings
    fs.room = CARD_BYTES;
    fs.bad_from = -1;
}

// One write to the card: says whether it worked, and whether the bytes got
// there.
static bool card_takes(bool* arrives) {
    long n = fs.block_writes++;
    bool was_stuck = fs.stuck;
    bool bad = was_stuck || (fs.bad_from >= 0 && n >= fs.bad_from && n < fs.bad_from + fs.bad_count) ||
               (fs.bad_now && fs.bad_now());
    if(fs.on_block) fs.on_block(bad);
    if(bad && fs.bad_sticks) fs.stuck = true;
    *arrives = !bad || (fs.bad_arrives && !was_stuck);
    return !bad;
}

static bool block_write(uint32_t block, const uint8_t* d) {
    bool arrives;
    bool ok = card_takes(&arrives);
    if(arrives) memcpy(fs.data + block * BLOCK, d, BLOCK);
    return ok;
}

static bool write_list(void) {
    if(!fs.list_dirty) return true;
    bool arrives;
    bool ok = card_takes(&arrives);
    if(arrives) fs.saved_size = fs.list_size;
    if(ok) fs.list_dirty = false;
    return ok;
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
    assert(!fs.is_open);
    if(fs.stuck) {
        errno = EIO;
        return -1;
    }
    bool same = fs.exists && strcmp(path, fs.path) == 0;
    if(flags & O_CREAT) {
        assert(flags & O_EXCL);
        if(same) {
            errno = EEXIST;
            return -1;
        }
        fs.exists = true;
        assert(strlen(path) < sizeof(fs.path));
        strcpy(fs.path, path);
        fs.saved_size = fs.list_size = 0;
    } else if(!same || fs.bad_opens > 0 || !write_list()) {
        if(fs.bad_opens > 0) fs.bad_opens--;
        errno = same ? EIO : ENOENT;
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
