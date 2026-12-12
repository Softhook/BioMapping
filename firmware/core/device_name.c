#include "device_name.h"

#include <stdio.h>

#include "eff_short_wordlist.h"

void device_name_format(const uint8_t mac[6], char* out, size_t out_sz) {
    if(!out || out_sz == 0) return;

    uint64_t x = 0;
    if(mac) {
        for(int i = 0; i < 6; i++) x = (x << 8) | mac[i];
    }
    // Shuffle the address before picking words. Cardputers from one batch
    // have addresses only a little apart, and without this they would share
    // their second word. (The mixing step of the splitmix64 generator: every
    // bit of the address changes about half the bits of the result.)
    x += 0x9E3779B97F4A7C15ull;
    x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull;
    x = (x ^ (x >> 27)) * 0x94D049BB133111EBull;
    x ^= x >> 31;

    snprintf(out, out_sz, "%s-%s", eff_short_wordlist[x % EFF_SHORT_WORDLIST_COUNT],
             eff_short_wordlist[(x / EFF_SHORT_WORDLIST_COUNT) % EFF_SHORT_WORDLIST_COUNT]);
}
