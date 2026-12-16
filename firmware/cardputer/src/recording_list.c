#include "recording_list.h"

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "wifi_files_rules.h"

// The next file in the folder, or NULL at the end. Sets *failed when the end
// isn't the real one: the card couldn't be read.
static const char* next_name(DIR* d, bool* failed) {
    errno = 0;
    struct dirent* e = readdir(d);
    if(e) return e->d_name;
    if(errno != 0) *failed = true;
    return NULL;
}

static void fill(ZipStreamEntry* e, const char* name, uint32_t size) {
    memset(e, 0, sizeof(*e));
    snprintf(e->name, sizeof(e->name), "%s", name);
    e->size = size;
    wifi_files_dos_datetime_from_name(e->name, &e->dos_date, &e->dos_time);
}

static int newest_first(const void* a, const void* b) {
    return wifi_files_name_compare(((const ZipStreamEntry*)b)->name,
                                   ((const ZipStreamEntry*)a)->name);
}

static size_t oldest(const ZipStreamEntry* items, size_t count) {
    size_t at = 0;
    for(size_t i = 1; i < count; i++) {
        if(wifi_files_name_compare(items[i].name, items[at].name) < 0) at = i;
    }
    return at;
}

// How many items to make room for. Sets *failed if the folder couldn't be
// read to its end.
static size_t count_names(const char* dir, bool* failed) {
    DIR* d = opendir(dir);
    if(!d) {
        *failed = true;
        return 0;
    }
    size_t n = 0;
    for(const char* name; (name = next_name(d, failed)) != NULL;) {
        if(wifi_files_name_valid(name)) n++;
    }
    closedir(d);
    return n;
}

// Reads the folder once into `l`, which has room for `room` items.
static void read_folder(RecordingList* l, const char* dir, size_t room, bool* failed) {
    DIR* d = opendir(dir);
    if(!d) {
        *failed = true;
        return;
    }
    size_t oldest_at = 0;
    bool oldest_known = false;
    for(const char* name; (name = next_name(d, failed)) != NULL;) {
        if(!wifi_files_name_valid(name)) continue;
        char path[128];
        int n = snprintf(path, sizeof(path), "%s/%s", dir, name);
        struct stat st;
        if(n < 0 || (size_t)n >= sizeof(path) || stat(path, &st) != 0) {
            *failed = true;  // it is there, but we can't say more
            continue;
        }
        // Sizes are 32-bit numbers with a sign on the Cardputer: 2 GB and
        // over comes out negative.
        if(!S_ISREG(st.st_mode) || st.st_size < 0 || (uint64_t)st.st_size > 0x7FFFFFFFu) continue;

        l->found++;
        l->bytes += (uint64_t)st.st_size;
        if(room == 0) continue;
        if(l->count < room) {
            fill(&l->items[l->count++], name, (uint32_t)st.st_size);
            continue;
        }
        // Full: a newer one takes the place of the oldest.
        if(!oldest_known) {
            oldest_at = oldest(l->items, l->count);
            oldest_known = true;
        }
        if(wifi_files_name_compare(name, l->items[oldest_at].name) > 0) {
            fill(&l->items[oldest_at], name, (uint32_t)st.st_size);
            oldest_known = false;
        }
    }
    closedir(d);
}

static void read_once(RecordingList* l, const char* dir, size_t max_items) {
    *l = (RecordingList){.state = RecordingListWhole};
    bool failed = false;
    size_t room = 0;
    if(max_items > 0) {
        room = count_names(dir, &failed);
        if(room > max_items) room = max_items;
        if(room > 0) {
            l->items = malloc(room * sizeof(ZipStreamEntry));
            if(!l->items) {
                l->state = RecordingListNoMemory;
                return;
            }
        }
    }
    read_folder(l, dir, room, &failed);
    if(failed) l->state = RecordingListUnreadable;
}

void recording_list_read(RecordingList* l, const char* dir, size_t max_items) {
    read_once(l, dir, max_items);
    for(int i = 1; i < RECORDING_LIST_TRIES && l->state == RecordingListUnreadable; i++) {
        recording_list_free(l);
        usleep(RECORDING_LIST_RETRY_MS * 1000u);
        read_once(l, dir, max_items);
    }
    if(l->count > 1) qsort(l->items, l->count, sizeof(ZipStreamEntry), newest_first);
}

void recording_list_free(RecordingList* l) {
    free(l->items);
    l->items = NULL;
    l->count = 0;
}

// ── The web page's list ─────────────────────────────────────────────────

typedef struct {
    char*  out;  // NULL: only count
    size_t len;
} Text;

static void put(Text* t, const char* s) {
    size_t n = strlen(s);
    if(t->out) memcpy(t->out + t->len, s, n);
    t->len += n;
}

static void put_quoted(Text* t, const char* s) {
    char escaped[WIFI_FILES_MAX_NAME * 2];
    wifi_files_json_escape(s, escaped, sizeof(escaped));
    put(t, "\"");
    put(t, escaped);
    put(t, "\"");
}

static void put_number(Text* t, long long n) {
    char digits[24];
    snprintf(digits, sizeof(digits), "%lld", n);
    put(t, digits);
}

size_t recording_list_json(const RecordingList* l, const char* ssid, const char* firmware,
                           int battery_pct, char* out) {
    Text t = {.out = out};
    put(&t, "{\"ssid\":");
    put_quoted(&t, ssid);
    put(&t, ",\"firmware\":");
    put_quoted(&t, firmware);
    put(&t, ",\"battery\":");
    put_number(&t, battery_pct);
    put(&t, ",\"truncated\":");
    put(&t, l->found > l->count ? "true" : "false");
    put(&t, ",\"incomplete\":");
    put(&t, l->state == RecordingListWhole ? "false" : "true");
    put(&t, ",\"total\":");
    put_number(&t, (long long)l->found);
    put(&t, ",\"files\":[");
    for(size_t i = 0; i < l->count; i++) {
        put(&t, i ? ",{\"name\":" : "{\"name\":");
        put_quoted(&t, l->items[i].name);
        put(&t, ",\"size\":");
        put_number(&t, l->items[i].size);
        put(&t, "}");
    }
    put(&t, "]}");
    return t.len;
}
