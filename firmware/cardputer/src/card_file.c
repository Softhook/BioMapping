#include "card_file.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

static bool seek_to(int fd, uint32_t pos) {
    return lseek(fd, (off_t)pos, SEEK_SET) == (off_t)pos;
}

// True when the file can be used, after opening it again if it has to be.
// False leaves everything as it is, for the next call to try.
static bool ready(CardFile* f) {
    if(!f->broken) return f->fd >= 0;
    if(f->fd >= 0) {
        // Saving still works on a file that refuses writes. It puts the last
        // part-block of the good data on the card; until it has, closing the
        // file would lose that.
        if(fsync(f->fd) != 0) return false;
        close(f->fd);
        f->fd = -1;
    }
    int fd = open(f->path, O_WRONLY);
    if(fd < 0) return false;
    if(!seek_to(fd, f->pos)) {
        close(fd);
        return false;
    }
    f->fd = fd;
    f->broken = false;
    f->unsaved = false;
    f->reopens++;
    return true;
}

bool card_file_open_new(CardFile* f, const char* path) {
    *f = (CardFile)CARD_FILE_CLOSED;
    int n = snprintf(f->path, sizeof(f->path), "%s", path);
    if(n < 0 || (size_t)n >= sizeof(f->path)) {
        errno = ENAMETOOLONG;
        return false;
    }
    // O_EXCL: the card refuses a name that already exists.
    f->fd = open(f->path, O_WRONLY | O_CREAT | O_EXCL, 0666);
    return f->fd >= 0;
}

size_t card_file_write(CardFile* f, const void* data, size_t len) {
    if(!ready(f)) return 0;
    const uint8_t* p = data;
    size_t done = 0;
    // write() may take less than asked; carry on until it stops taking any.
    while(done < len) {
        ssize_t n = write(f->fd, p + done, len - done);
        if(n > 0) {
            done += (size_t)n;
            continue;
        }
        if(n == 0 || errno == ENOSPC) break;  // the card is full
        // Some of these bytes may be in the file system's memory and not on
        // the card, and nothing says how many. Count none of them.
        f->broken = true;
        return 0;
    }
    f->pos += (uint32_t)done;
    return done;
}

bool card_file_sync(CardFile* f) {
    if(!ready(f)) return false;
    if(fsync(f->fd) == 0) return true;
    // Not `broken`: the file still takes writes after this, and the save
    // that follows one puts the length right. Having to open it again first
    // would make that write fail too while the card is in trouble. The end
    // of a recording does need to know (card_file_make_sure()).
    f->unsaved = true;
    return false;
}

bool card_file_make_sure(CardFile* f) {
    // After a failed save the card's list of files may still have the old
    // length, and a second fsync() would say "done" without writing it, as
    // long as nothing was written or cut off in between. Opening the file
    // again does write it.
    if(f->unsaved) f->broken = true;
    return ready(f);
}

bool card_file_seek(CardFile* f, uint32_t pos) {
    if(!ready(f)) return false;
    if(!seek_to(f->fd, pos)) {
        f->broken = true;
        return false;
    }
    f->pos = pos;
    return true;
}

bool card_file_truncate(CardFile* f) {
    if(!card_file_make_sure(f)) return false;
    if(ftruncate(f->fd, (off_t)f->pos) == 0 && fsync(f->fd) == 0) return true;
    f->broken = true;  // also when only the save failed
    return false;
}

void card_file_close(CardFile* f) {
    if(f->fd >= 0) close(f->fd);
    *f = (CardFile)CARD_FILE_CLOSED;
}
