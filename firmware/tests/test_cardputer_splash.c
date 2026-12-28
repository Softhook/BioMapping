// Host tests for the Cardputer's start-up animation:
//   cardputer/src/splash_anim.c       easing, the timeline and the 3D globe

#include <assert.h>
#include <math.h>
#include <stdio.h>

#include "cardputer/src/splash_anim.h"

// ── Startup splash animation math ────────────────────────────────────────

static void test_splash_anim(void) {
    // Easing boundaries and overshoot.
    assert(splash_ease(SplashEaseLinear, -0.5f) == 0.0f);
    assert(splash_ease(SplashEaseLinear, 1.5f) == 1.0f);
    assert(splash_ease(SplashEaseOutCubic, 0.0f) == 0.0f);
    assert(splash_ease(SplashEaseOutCubic, 1.0f) == 1.0f);
    assert(splash_ease(SplashEaseOutBack, 0.7f) > 1.0f);  // characteristic overshoot

    // Timeline progression: extended Earth spin -> London -> body (with square wave) -> clean title -> done.
    SplashFrameState s0 = {}, s_orbit = {}, s_mid = {}, s_london = {};
    SplashFrameState s_body = {}, s_hero_start = {}, s_hero = {}, s_end = {};
    splash_eval_frame(0, &s0);
    splash_eval_frame(1100, &s_orbit);
    splash_eval_frame(3000, &s_mid);
    splash_eval_frame(3850, &s_london);
    splash_eval_frame(4900, &s_body);
    splash_eval_frame(6600, &s_hero_start);
    splash_eval_frame(SPLASH_HOLD_MS, &s_hero);
    splash_eval_frame(SPLASH_TOTAL_MS, &s_end);

    assert(s0.global_alpha == 0.0f);
    assert(s_orbit.globe_radius > 40.0f && s_orbit.globe_radius < 55.0f);
    // Logarithmic dive passes smoothly through mid-scale on the way to London.
    assert(s_mid.globe_radius > 110.0f && s_mid.globe_radius < 220.0f);
    assert(s_london.globe_radius > 400.0f);
    assert(s_london.cam_lat_deg > SPLASH_TARGET_LAT_DEG - 0.1f &&
           s_london.cam_lat_deg < SPLASH_TARGET_LAT_DEG + 0.1f);
    assert(s_london.cam_lon_deg > SPLASH_TARGET_LON_DEG - 0.1f &&
           s_london.cam_lon_deg < SPLASH_TARGET_LON_DEG + 0.1f);
    // Body emerges directly from London with the square-wave tracing inside the chest.
    assert(s_body.body_alpha > 0.8f && s_body.symbol_alpha > 0.8f && s_body.symbol_cell < 3.0f);
    // Hero frame holds steady on a clean dark screen (globe, body, stars all fully faded to 0).
    assert(s_hero_start.globe_alpha == 0.0f && s_hero_start.body_alpha == 0.0f &&
           s_hero_start.star_alpha == 0.0f);
    assert(s_hero_start.symbol_progress >= 0.99f && s_hero_start.symbol_cell > 5.4f &&
           s_hero_start.title_alpha >= 0.99f && s_hero_start.bar_progress >= 0.99f &&
           s_hero_start.coord_alpha >= 0.99f);
    assert(s_hero.symbol_progress >= 0.99f && s_hero.title_alpha >= 0.99f &&
           s_hero.bar_progress >= 0.99f && s_hero.global_alpha >= 0.99f);
    assert(s_end.global_alpha <= 0.01f);

    // Spherical projection: the point under the camera lands on the sphere's centre (cx, cy), z = 1.
    float sx = 0, sy = 0, sz = 0;
    bool vis = splash_project_latlon(SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                     SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                     120.0f, 67.5f, 46.0f, &sx, &sy, &sz);
    assert(vis && sz > 0.999f);
    assert(sx > 119.9f && sx < 120.1f && sy > 67.4f && sy < 67.6f);
    // Antipode is on the far hemisphere (not visible).
    vis = splash_project_latlon(-SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG + 180.0f,
                                SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                120.0f, 67.5f, 46.0f, &sx, &sy, &sz);
    assert(!vis && sz < -0.99f);

    // The continents include Great Britain (the focus), which clips cleanly seen from above London.
    size_t cont_n = 0;
    const SplashContinent* conts = splash_continents(&cont_n);
    assert(conts && cont_n >= 8);
    int focus_count = 0;
    for(size_t i = 0; i < cont_n; i++) {
        if(conts[i].is_focus) {
            focus_count++;
            SplashPt2 poly[48];
            size_t pn = splash_clip_continent(&conts[i],
                                              SPLASH_TARGET_LAT_DEG, SPLASH_TARGET_LON_DEG,
                                              120.0f, 67.5f, 440.0f, poly, 48);
            assert(pn >= 3);
        }
    }
    assert(focus_count == 1);

    // Turning the globe right round: land at its edge is cut along the edge,
    // never drawn outside the disc.
    int at_the_edge = 0;
    for(size_t i = 0; i < cont_n; i++) {
        assert(conts[i].count <= 32);  // all that splash_clip_continent() takes
        int seen = 0;
        for(int lon = -180; lon < 180; lon += 5) {
            SplashPt2 poly[48];
            size_t pn = splash_clip_continent(&conts[i], 20.0f, (float)lon, 120.0f, 67.5f, 50.0f,
                                              poly, 48);
            assert(pn <= 48);
            if(pn > 0) seen++;
            for(size_t k = 0; k < pn; k++) {
                float out = hypotf(poly[k].x - 120.0f, poly[k].y - 67.5f);
                assert(out <= 50.01f);
                if(out > 49.99f) at_the_edge++;
            }
        }
        assert(seen > 0);
        if(conts[i].is_focus) assert(seen < 72);  // behind the globe for part of the turn
    }
    assert(at_the_edge > 100);

    // Bio Mapping 2 favicon path matches exact 10x10 waveform (length = 20 units).
    size_t vcount = 0;
    float total_len = 0.0f;
    const SplashSymPt* path = splash_symbol_path(&vcount, &total_len);
    assert(path && vcount == SPLASH_SYMBOL_VERTS && total_len == 20.0f);
    float sum = 0.0f;
    for(size_t i = 0; i + 1 < vcount; i++) {
        int dx = (int)path[i + 1].x - (int)path[i].x;
        int dy = (int)path[i + 1].y - (int)path[i].y;
        assert((dx == 0) != (dy == 0));  // strictly orthogonal steps
        sum += (float)(dx < 0 ? -dx : dx) + (float)(dy < 0 ? -dy : dy);
    }
    assert(sum == total_len);

    printf("  splash globe -> body -> square-wave logo: ok\n");
}

int main(void) {
    printf("Splash animation:\n");
    test_splash_anim();
    printf("All Cardputer splash tests passed.\n");
    return 0;
}
