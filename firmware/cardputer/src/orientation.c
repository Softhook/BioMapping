#include "orientation.h"

#include <math.h>

void orientation_init(Orientation* o) {
    o->side = OrientationTilted;
    o->pending = OrientationTilted;
    o->timing = false;
    o->since_ms = 0;
}

static OrientationSide side_of(float x, float y, float z) {
    float size = sqrtf(x * x + y * y + z * z);
    if(size <= 0.0f) return OrientationTilted;
    float along_z = z / size;
    if(along_z >= ORIENTATION_FLAT) return OrientationFaceUp;
    if(along_z <= -ORIENTATION_FLAT) return OrientationFaceDown;
    return OrientationTilted;
}

bool orientation_feed(Orientation* o, float x, float y, float z, uint32_t now_ms) {
    OrientationSide seen = side_of(x, y, z);
    if(seen == o->side) {
        o->timing = false;
        return false;
    }
    if(!o->timing || seen != o->pending) {
        o->pending = seen;
        o->since_ms = now_ms;
        o->timing = true;
        return false;
    }
    if(now_ms - o->since_ms < ORIENTATION_HOLD_MS) return false;
    o->side = seen;
    o->timing = false;
    return true;
}

const char* orientation_side_name(OrientationSide side) {
    switch(side) {
    case OrientationFaceUp:   return "up";
    case OrientationFaceDown: return "down";
    case OrientationTilted:   break;
    }
    return "tilted";
}
