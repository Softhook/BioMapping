#include "armed_start.h"

bool armed_start_gps_ready(ArmedStart* a, bool locked, float hacc_m, uint32_t now_ms) {
    if(locked && !a->locked) a->locked_ms = now_ms;
    a->locked = locked;
    if(!locked) return false;
    return hacc_m <= ARMED_START_HACC_M || now_ms - a->locked_ms >= ARMED_START_SETTLE_MS;
}

ArmedStartKey armed_start_enter(ArmedStart* a, bool ready) {
    if(ready) {
        a->armed = false;
        return ArmedStartNow;
    }
    a->armed = !a->armed;
    return a->armed ? ArmedStartArmed : ArmedStartCancelled;
}

ArmedStartEvent armed_start_poll(ArmedStart* a, bool ready, bool recording) {
    if(recording) {
        // No sound may play during a recording (rule 3 in
        // core/biomap_cues.h), and once a walk has started the fanfare on
        // its own means nothing.
        a->armed = false;
        a->fanfare_done = true;
        return ArmedStartNothing;
    }
    if(!ready || (!a->armed && a->fanfare_done)) return ArmedStartNothing;
    bool record = a->armed;
    a->armed = false;
    a->fanfare_done = true;
    return record ? ArmedStartFanfareAndRecord : ArmedStartFanfare;
}
