// Bio Mapping 2: a printed back for the M5Stack Cardputer ADV. It replaces
// M5Stack's back and holds the Cardputer's battery, as before, and our GSR +
// GPS board under it. See README.md in this folder.
//
// Two versions, chosen by `process` below:
//   nylon: for a print service in Nylon 12 (SLS or MJF). The long screw posts
//          copy M5Stack's: 4 mm across, from the floor up to the rim.
//   fdm:   for a filament printer in PC-ABS (or ABS). Above the board the long
//          posts stop: the nylon version's 4 mm chimneys have a 0.8 mm wall,
//          too thin to print well in filament. Each long screw runs on up to
//          the Cardputer on its own, or through an optional bought M2 nylon
//          spacer, 4 mm across, standing in a socket in the post's top, which
//          keeps it upright and centred over the screw hole. Below the board
//          every post is thicker (at least 2 mm of wall) and has a rounded
//          foot where it meets the floor. No lettering on the outside (a
//          filament printer's first layer blurs it).
//          Its STLs are cardputer_back_fdm_v2.stl and, with the EXT opening closed
//          (`ext_opening` below), cardputer_back_fdm_v3.stl.
//          cardputer_back_fdm_v1.stl is the first print, kept as it was: this
//          drawing no longer makes it.
// Everything else is the same in both.
//
// Make the STL files with `./pcb case` (in hardware/): it writes board.scad
// from the circuit board, builds both versions' STLs and checks their fit. Or
// open this file in OpenSCAD, change a choice below, render (F6) and export.
//
// Print it floor down, open side up. No supports needed. FDM: run a 2.5 mm
// drill through each long screw's hole from the floor side, to open the thin
// skin at the top of the head's hole. Nylon: nothing to drill.
//
// The top 6.5 mm (the rim and battery layer) copies M5Stack's own back, as
// measured from M5Stack's 3D model of the Cardputer ADV (MIT licence,
// github.com/m5stack/M5_Hardware, Products/K132-Adv_Cardputer-Adv): the
// outline, the wall faces, the two screw posts, and the EXT and headphone
// openings (the wrist-strap corner is closed off as a plain rounded corner),
// and the two small tabs that stand on the rim.
// Its walls are nowhere thicker than M5Stack's, so nothing inside the
// Cardputer can touch them.
//
// Coordinates are the circuit board's (KiCad's): x along the Cardputer, y
// from the EXT edge, seen from the Cardputer's side, in mm; z up from the
// outside of the floor. The last step mirrors y, so the part comes out the
// right way round.

include <board.scad>

/* [Choices] */
// nylon: Nylon 12 from a print service (SLS or MJF); fdm: PC-ABS on a filament printer (see the top of this file)
process = "nylon"; // [nylon, fdm]
// Air between the GPS module's top and the floor. u-blox asks for 5 mm; Test 2 (README) checks whether less costs signal
gps_gap = 3.0;
// Floor thickness
floor_t = 2.0;
// Air between the board's edge and the wall, all round: room for the board's cutting tolerance and a print that comes out a little small
board_gap = 0.5;
// Shelf round the inside of the wall that the board's edge rests on, measured from the wall: the board sits on this less board_gap
ledge = 1.2;
// Length of the two long M2 screws into the Cardputer
screw_len = 16;
// How far they go into the Cardputer's inserts: M5Stack's own screw length less 6 (README, measurement 1)
screw_engage = 3;
// true: holes for M2 heat-set inserts in the two board posts; false: the M2 screws cut their own thread
board_screw_inserts = true;
// true: the wall is open where the EXT socket comes through, as on M5Stack's back.
// false: a plain wall, only for a Cardputer whose EXT socket has been cut off (FDM version 3)
ext_opening = true;
// A finger scoop in the end wall round the cuff window, so the cuff plug can be gripped
cuff_scoop = true;
// Text debossed into the outside of the floor of the nylon version (empty for a plain back). The FDM version has none: filament printing blurs it
back_text = "Bio Mapping 2";
// Mark the GPS antenna's position on the outside of the floor with a shallow rounded outline
gps_mark = true;
// Thin the floor over the GPS with a pocket cut into its inside face: less plastic over the antenna, and more air
gps_pocket = true;
// Floor left under that pocket
gps_floor = 1.2;
// What to make: back, rim_test (the battery layer on a 1 mm plate, to try the fit), assembly (a picture), fit_check, outside_check
part = "back"; // [back, rim_test, assembly, fit_check, outside_check]

/* [Hidden] */
$fa = 3; $fs = 0.2;
eps = 0.01;

// ── M5Stack's back (measured from M5Stack's model) ──
L = 84; W = 54;                    // outline at the rim
r_ext = 7.7; r_kbd = 3.0;          // its corners: on the EXT edge, on the keyboard edge
draft = 0.035;                     // the outside leans in this much per mm ...
draft_d = 4.5;                     // ... for this far below the rim, then runs straight down
bot_r = 1.0; bot_r_kbd = 3.0;      // the floor's rounded edge: 1 mm, and 3 mm along the keyboard edge
batt_d = 6.5;                      // rim to the inner face of M5Stack's floor: the battery's room
// the battery layer's inner wall faces [x0, y0, x1, y1] and corners. M5Stack's walls
// are 1.5 mm at the ends and on the keyboard edge, 1.9 mm on the EXT edge; at the EXT
// edge's corners its Lego tubes make them thicker. In the bottom 1.5 mm, beside its
// Lego tubes, its EXT wall is only 1.2 mm: ours follows it there
batt_in = [1.5, 1.75, 82.5, 52.5];
batt_r_ext = 6.2; batt_r_kbd = 1.5;
batt_in_low = [1.2, 1.5];          // EXT wall's inner face (y), and how far up from the battery layer's bottom
post_d = 4.0;                      // its two screw posts (with 2.2 mm holes; ours are screw_hole)
ext_open = [32.7, 51.3, 5.1];      // the EXT socket's opening: x from, x to, depth below the rim
phone_slot = [7.75, 13.25, 5.0];   // the headphone socket's slot: y from, y to, depth (round bottom)
// The two tabs on the rim, one in the middle of each end wall. They fit into the notches in the ends of
// the Cardputer's circuit board, so the back can't slide or twist. M5Stack's are 1.76 mm along the wall,
// 1.5 mm deep and 1 mm tall, as tall as the Cardputer's board is thick. The notches are about 2.1 mm
// along the edge and 1.5 mm deep (measured in the photo). Ours are smaller than M5Stack's, so they still
// go in if the print comes out 0.1 mm fat all round and shrinks 0.5 % (0.2 mm inwards at each end): a tab
// too big for its notch would hold the rim open
tab_y = 35.0;                      // their centre line
tab = [1.6, 1.0, 0.8];             // along the wall, in from the outside, above the rim
tab_cut = 0.3;                     // their two inner corners are cut off, to clear the notch's rounded ones

// ── our parts ──
// the floor's rounded edge along the EXT edge: 3 mm, as along the keyboard edge, so both long
// edges sit comfortably in the hand (M5Stack's is 1 mm there). The wall and shelf beside it are
// solid for 2.8 mm in from the outside, so at least 2 mm of plastic remains at the corner
bot_r_ext = 3.0;
assert(process == "nylon" || process == "fdm", str("process must be nylon or fdm, not ", process));
fdm = process == "fdm";
// the long screw posts under the board: the ledge it rests on. FDM: 9 mm, for 2.3 mm of wall round
// the head hole (7 mm leaves 1.3). The board's parts limit it: at 9 mm, C5 is 0.85 mm from H4's and R6 1.0 mm
ledge_post_d = fdm ? 9 : 7;
head_d = 4.4;                      // room for an M2 screw head (cap head 3.8, pan head 4.0)
screw_hole = 2.4;                  // their holes: a printed 2.2 mm hole comes out about 2.0, and the screw would thread into it
// FDM: a thin skin over each head hole, drilled out after printing. The printer lays it straight across the
// hole, so the ring the screw's head presses on prints flat; without it, the ring's inner edge is laid over
// air and sags. At least one layer. A powder printer (nylon) doesn't need it
skin = fdm ? 0.3 : 0;
board_post_d = fdm ? 7.5 : 6;      // posts under the board's two M2 screws. FDM: 2.15 mm of wall round the insert's hole
foot_r = 2;                        // FDM: the rounded foot where each post meets the floor
near_shelf = 2;                    // FDM: a board post nearer the shelf than this joins it, leaving no narrow slot between
// FDM: a socket in each long post's top for an optional spacer, so the spacer stands upright, centred
// over the screw hole (loose in the board's 4.8 mm hole, the screw's tip could catch its edge). 4.3 mm
// prints about 4.1, a snug fit for a 4 mm spacer. 2 mm deep, so a 10 mm spacer ends just under the rim
socket = [4.3, 2.0];               // diameter, depth
spacer_d = 4.0;                    // the spacer: as wide as M5Stack's post, no wider
pilot_d = 1.7; pilot_depth = 6;    // for an M2 screw to cut its own thread
// or for an M2 insert, 3 mm long and 3.0 mm across its ridges (M2 x D3 x L3). FDM: the hole is
// 0.2 mm narrower, so the ridges grip; the insert is pressed in with a soldering iron. If the hole prints
// loose, a drop of super glue holds it (that worked on the first print's 3.2 mm holes). Nylon: super glue
// grips it poorly, so the hole is 0.4 mm narrower and the ridges are melted into the plastic. The hole is
// insert_depth deep, so an insert pressed in level with the post's top has 0.2 mm spare below it.
// Below that, a narrower hole (screw_hole) goes on to insert_tip, for the tip of the board's screw
insert_d = fdm ? 2.8 : 2.6; insert_depth = 3.2; insert_tip = 4.0;
board_screw_len = 5;               // the board's two M2 screws (H1, H2), from under the head
cuff_h = 6.0;                      // window in the end wall for the cuff plug, below the board:
cuff_w = cuff_socket[2] + 0.6;     // as wide as the socket, and this tall ...
cuff_up = 0.5;                     // ... plus this much above the board's face, so a sagging top can't rub the plug
scoop_w = 18; scoop_d = 1.8;       // the finger scoop round it: width along the wall, and depth
// The back lettering (nylon version only) and the GPS outline (both) are grooves in the face that lies
// on the print bed. A filament printer's first layer spreads a little and fills grooves much under
// 0.8 mm, so the font is a narrow one a little larger, whose strokes are nearly all 0.8 mm or more
// (Helvetica Neue Bold 3.8, used before, had mostly 0.6-0.8), and the outline's line is 1.2 mm. Even
// so, filament printing blurs the lettering, so the FDM version leaves it out. A heavier weight
// (Heavy) closes up the holes inside the letters instead. The lettering fits between the GPS outline
// and the cuff end (36.7 mm wide)
text_size = 4.6; text_depth = 0.4; // back lettering: 2 layers deep on a 0.2 mm print (1.6 mm floor remains)
text_x = 60.0;                     // centred between the cuff socket end (~78) and the GPS outline (38.75)
text_y = gps[1];                   // in line with the centre of the GPS rectangle
text_font = "Avenir Next Condensed:style=Bold";
gps_box = [16.5, 16.5, 2.5, 1.2];  // outline over the 15.5 mm GPS module: width, height, corner radius, line width
gps_mark_depth = 0.2;              // one layer on a 0.2 mm print
gps_pocket_size = [18.5, 18.5, 3]; // pocket on the inside: width, height, corner radius (covers the outline with 1 mm to spare)
min_floor = 1.0;                   // thinnest plastic allowed anywhere over the GPS

// ── the stack, from the floor up ──
part_h = max([for (p = parts_B) p[4]]);        // the tallest part on the board's outer face: the GPS
z_board_B = floor_t + part_h + gps_gap;          // the board's outer face
z_board_F = z_board_B + board_t;                 // its inner face, where M5Stack's floor was
H = z_board_F + batt_d;                          // the rim
z_seat = H - (screw_len - screw_engage);         // where the long screws' heads sit
z_socket = z_board_B - socket[1];                // FDM: the bottom of the spacers' sockets
spacer_len = floor(H - z_socket);                // FDM: the longest whole-mm spacer that stays under the rim

assert(z_seat > 1, str("the long screws are too short: ", screw_len, " mm reaches only ", screw_len - screw_engage,
                         " of the ", H, " mm to the rim"));
gps_floor_min = (gps_pocket ? gps_floor : floor_t) - (gps_mark ? gps_mark_depth : 0);
assert(gps_floor_min >= min_floor, str("the floor over the GPS would be only ", gps_floor_min, " mm thick (at least ",
                                       min_floor, " mm)"));
assert(!gps_pocket || gps_floor <= floor_t, "gps_floor must not be thicker than floor_t");
assert(z_seat < z_board_B - 2, "the long screws are too long: their heads would sit above the board's ledge");
assert(!fdm || H - z_socket - spacer_len <= 0.3, str("the ", spacer_len, " mm spacers would end ",
       H - z_socket - spacer_len, " mm under the rim: change the socket's depth so a whole-mm spacer ",
       "ends within 0.3 mm of it, or the screw has nothing firm to tighten against"));
assert(!fdm || z_socket > z_seat + skin + 1, "the spacer's socket would reach down to the screw head's hole");
assert(!board_screw_inserts || insert_tip >= board_screw_len - board_t + 0.3,
       str("the board's M2 x ", board_screw_len, " screws reach ", board_screw_len - board_t,
           " mm into their posts: make insert_tip at least 0.3 mm more"));
assert(!board_screw_inserts || insert_tip > insert_depth, "insert_tip must be deeper than insert_depth");

// ── shapes ──

// a rounded rectangle; rt: radius of the corners on the EXT edge (y0), rb: on the keyboard edge (y1)
module rrect(x0, y0, x1, y1, rt, rb) {
    hull() {
        for (x = [x0 + rt, x1 - rt]) translate([x, y0 + rt]) circle(max(rt, eps));
        for (x = [x0 + rb, x1 - rb]) translate([x, y1 - rb]) circle(max(rb, eps));
    }
}

// how far the outside steps in at height z: the draft near the rim ...
function draft_in(z) = draft * min(max(H - z, 0), draft_d);
// ... and the floor's rounded edge, which turns into a 45 degree chamfer at the print
// bed, so the first layers never overhang
function edge_in(z, R) = z >= R ? 0
    : z >= R * (1 - sin(45)) ? R - sqrt(R * R - (R - z) * (R - z))
    : R * (1 - cos(45)) + R * (1 - sin(45)) - z;

module slab(z) {
    s = draft_in(z); e = edge_in(z, bot_r); k = edge_in(z, bot_r_kbd); x = edge_in(z, bot_r_ext);
    translate([0, 0, z]) linear_extrude(eps)
        rrect(s + e, s + x, L - s - e, W - s - k, r_ext - s - max(e, x), r_kbd - s - max(e, k));
}

module outside() {
    hull() {
        for (z = [0 : 0.2 : max(bot_r_kbd, bot_r_ext)]) slab(z);
        slab(H - draft_d); slab(H - eps);
    }
}

module board_shape() polygon(board_outline);

module hollow() {
    // battery layer: M5Stack's walls
    translate([0, 0, z_board_F]) linear_extrude(H - z_board_F + 1)
        rrect(batt_in[0], batt_in[1], batt_in[2], batt_in[3], batt_r_ext, batt_r_kbd);
    // the thinner bottom band of the EXT wall, then a 45 degree slope up to the full wall, so it
    // never overhangs. Along the slope our wall is still thinner than M5Stack's
    translate([0, 0, z_board_F]) hull() {
        linear_extrude(batt_in_low[1])
            rrect(batt_in[0], batt_in_low[0], batt_in[2], batt_in[3], batt_r_ext, batt_r_kbd);
        translate([0, 0, batt_in_low[1] + batt_in[1] - batt_in_low[0]]) linear_extrude(eps)
            rrect(batt_in[0], batt_in[1], batt_in[2], batt_in[3], batt_r_ext, batt_r_kbd);
    }
    // the board's own layer: its edge plus the gap
    translate([0, 0, z_board_B]) linear_extrude(board_t + eps) offset(delta = board_gap) board_shape();
    // under the board: the ledge it rests on all round
    translate([0, 0, floor_t]) linear_extrude(z_board_B - floor_t + eps) offset(delta = board_gap - ledge) board_shape();
}

module posts() {
    if (fdm) fdm_posts();
    else {
        for (p = long_posts) translate([p[0], p[1], 0]) {
            cylinder(d = ledge_post_d, h = z_board_B);
            cylinder(d = post_d, h = H);
        }
        for (p = board_screws) translate([p[0], p[1], 0]) cylinder(d = board_post_d, h = z_board_B);
    }
}

// FDM posts: all four stop under the board. The long posts' chimneys above it are left out; an
// optional bought nylon spacer can take their place (README). Each post has a rounded foot. A board post near
// the shelf is joined to it (H1, beside the corner on the GPS side), so no narrow slot is left
// between them. Kept inside the walls' inner faces beside the board, and inside the outside's shape:
// H1's post reaches 1.6 mm from the EXT edge, and the 3 mm rounding there cuts 1.9 mm in at the bed
module fdm_posts() {
    bx = [min([for (q = board_outline) q[0]]), max([for (q = board_outline) q[0]])];
    by = [min([for (q = board_outline) q[1]]), max([for (q = board_outline) q[1]])];
    shelf_in = ledge - board_gap;                  // the shelf's edge, in from the board's edge
    near = function(v, e) abs(v - e) - board_post_d / 2 - shelf_in < near_shelf;
    intersection() {
        union() {
            for (p = long_posts) translate([p[0], p[1], 0]) {
                cylinder(d = ledge_post_d, h = z_board_B);
                foot(ledge_post_d);
            }
            for (p = board_screws) {
                xs = [p[0], for (e = bx) if (near(p[0], e)) e];
                ys = [p[1], for (e = by) if (near(p[1], e)) e];
                linear_extrude(z_board_B) hull() for (x = xs, y = ys) translate([x, y]) circle(d = board_post_d);
                translate([p[0], p[1], 0]) foot(board_post_d);
            }
        }
        translate([0, 0, -1]) linear_extrude(z_board_B + 2) offset(delta = board_gap) board_shape();
        outside();
    }
}

// a rounded foot (radius foot_r) round a post of diameter d, where it meets the floor's inside face
module foot(d) translate([0, 0, floor_t - eps]) rotate_extrude() translate([d / 2 - eps, 0]) difference() {
    square(foot_r + eps);
    translate([foot_r + eps, foot_r + eps]) circle(r = foot_r);
}

module holes() {
    for (p = long_posts) translate([p[0], p[1], 0]) {
        // nylon: the screw's hole starts straight above the head's; FDM: a skin is left between them
        translate([0, 0, z_seat + (skin > 0 ? skin : -eps)]) cylinder(d = screw_hole, h = H);
        translate([0, 0, -1]) cylinder(d = head_d, h = z_seat + 1);
        if (fdm) translate([0, 0, z_socket]) cylinder(d = socket[0], h = H);
    }
    for (p = board_screws) translate([p[0], p[1], 0])
        if (board_screw_inserts) {
            translate([0, 0, z_board_B - insert_depth]) cylinder(d = insert_d, h = insert_depth + 1);
            translate([0, 0, z_board_B - insert_tip]) cylinder(d = screw_hole, h = insert_tip - insert_depth + eps);
        } else
            translate([0, 0, z_board_B - pilot_depth]) cylinder(d = pilot_d, h = pilot_depth + 1);
    // the EXT socket's opening, as in M5Stack's back (the socket's body fills it)
    if (ext_opening) translate([ext_open[0], -1, H - ext_open[2]]) cube([ext_open[1] - ext_open[0], batt_in[1] + 1.5, ext_open[2] + 1]);
    // the headphone socket's slot, open at the rim, round at the bottom
    hull() for (z = [H - phone_slot[2] + (phone_slot[1] - phone_slot[0]) / 2, H + 3])
        translate([batt_in[2] - 0.5, (phone_slot[0] + phone_slot[1]) / 2, z]) rotate([0, 90, 0])
            cylinder(d = phone_slot[1] - phone_slot[0], h = L - batt_in[2] + 2);
    // window for the cuff plug, under the board
    translate([cuff_socket[0] - 2, cuff_socket[1] - cuff_w / 2, z_board_B - cuff_h])
        cube([L - cuff_socket[0] + 4, cuff_w, cuff_h + cuff_up]);
    if (cuff_scoop) scoop();
    // debossed lettering and GPS antenna outline on the outside of the floor. The text is rotated
    // 180 degrees here so that after the final mirror([0, 1, 0]) it reads left-to-right,
    // right-side-up when viewing the back of the Cardputer with the EXT / screen edge at the top
    if (back_text != "" && !fdm)
        translate([text_x, text_y, -eps]) rotate([0, 0, 180]) linear_extrude(text_depth + eps)
            text(back_text, size = text_size, font = text_font, halign = "center", valign = "center", $fn = 24);
    if (gps_mark)
        translate([gps[0], gps[1], -eps]) linear_extrude(gps_mark_depth + eps) difference() {
            rrect(-gps_box[0] / 2, -gps_box[1] / 2, gps_box[0] / 2, gps_box[1] / 2, gps_box[2], gps_box[2]);
            offset(delta = -gps_box[3])
                rrect(-gps_box[0] / 2, -gps_box[1] / 2, gps_box[0] / 2, gps_box[1] / 2, gps_box[2], gps_box[2]);
        }
    // the pocket over the GPS, cut into the floor's inside face. Kept inside the shelf the board
    // rests on, so it never weakens the shelf. Prints with no overhang: its floor is built first
    if (gps_pocket)
        translate([0, 0, gps_floor]) linear_extrude(floor_t - gps_floor + eps) intersection() {
            translate(gps) rrect(-gps_pocket_size[0] / 2, -gps_pocket_size[1] / 2, gps_pocket_size[0] / 2,
                                 gps_pocket_size[1] / 2, gps_pocket_size[2], gps_pocket_size[2]);
            offset(delta = board_gap - ledge) board_shape();
        }
}

// A shallow dip in the end wall round the cuff window, so a finger and thumb reach the sides of
// the plug: part of a big upright cylinder, scoop_w wide where it meets the wall and scoop_d
// deep. Starts level with the window floor (keeping full wall thickness below it) and slopes
// back at 45 degrees so it clears the bridge over the window before z_board_B + cuff_up
module scoop() {
    r = (pow(scoop_w / 2, 2) + pow(scoop_d, 2)) / (2 * scoop_d);
    z0 = z_board_B - cuff_h; z1 = z_board_B - 1.4;
    translate([L - scoop_d + r, cuff_socket[1], 0]) hull() {
        translate([0, 0, z0]) cylinder(r = r, h = z1 - z0);
        translate([scoop_d, 0, z1 + scoop_d]) cylinder(r = r, h = eps);
    }
}

// the two tabs on the rim
module tabs() {
    h = tab[0] / 2; d = tab[1]; c = tab_cut;
    for (m = [0, 1]) translate([m * L, tab_y, H - eps]) mirror([m, 0, 0]) linear_extrude(tab[2] + eps)
        polygon([[0, -h], [d - c, -h], [d, c - h], [d, h - c], [d - c, h], [0, h]]);
}

module back_raw() {
    tabs();
    difference() {
        union() {
            difference() { outside(); hollow(); }
            posts();
        }
        holes();
    }
}

// ── the board, its parts and the plugs, for the fit check and the picture ──

// lifted 0.02 mm clear of the faces they are meant to touch (the ledge, the post tops, the
// cuff window's floor), so only a real overlap shows in the fit check
t = 0.02;
module board3d() translate([0, 0, z_board_B + t]) linear_extrude(board_t - 2 * t) difference() {
    board_shape();
    for (p = long_posts) translate(p) circle(d = post_holes);
    for (p = board_screws) translate(p) circle(d = board_screw_holes);
}
module parts3d() {
    for (p = parts_B) translate([p[0], p[1], z_board_B - p[4] + t]) cube([p[2] - p[0], p[3] - p[1], p[4] - 2 * t]);
    for (p = parts_F) translate([p[0], p[1], z_board_F + t]) cube([p[2] - p[0], p[3] - p[1], p[4]]);
}
module plugs3d() {
    // the cable's plug in J1 on the inner face, and its wires' first bend: 7 mm in front of the mouth
    translate([cable_socket[0], cable_socket[1], z_board_F + 0.4])
        rotate(atan2(cable_socket[3], cable_socket[2]) - 90) translate([-5.6, 0, 0]) cube([11.2, 7, 3.6]);
    // the cuff plug in J2: 6 x 4.5 mm, out through the window and 5 mm beyond the case
    translate([cuff_socket[0] - 1, cuff_socket[1] - 3.3, z_board_B - 5.0]) cube([L - cuff_socket[0] + 6, 6.6, 4.8]);
    // the heads of the board's two screws, on the inner face
    for (p = board_screws) translate([p[0], p[1], z_board_F + t]) cylinder(d = 4.0, h = 1.6);
    // FDM: the optional spacers in their sockets
    if (fdm) for (p = long_posts) translate([p[0], p[1], z_socket + t]) cylinder(d = spacer_d, h = spacer_len - 2 * t);
}
// the board on its way in: dropped in from above the rim
module board_path() translate([0, 0, z_board_B + t]) linear_extrude(H - z_board_B + 1) difference() {
    board_shape();
    for (p = long_posts) translate(p) circle(d = post_holes);
}

// The battery layer on a 1 mm plate, to try on the Cardputer in about an hour. The plate is
// where M5Stack's floor was (just under the battery layer), so nothing of the Cardputer can be
// there; it joins the walls and both screw posts into one piece. Printed plate down
module rim_test() {
    z0 = z_board_F - 1;
    translate([0, 0, -z0]) intersection() {
        union() {
            back_raw();
            difference() {
                intersection() { outside(); translate([-5, -5, z0]) cube([L + 10, W + 10, 1]); }
                for (p = long_posts) translate([p[0], p[1], z0 - 1]) cylinder(d = screw_hole, h = 3);
            }
        }
        translate([-5, -5, z0]) cube([L + 10, W + 10, H - z0 + 1]);
    }
}

// ── output ──
echo(str(process, ": rim to floor ", H, " mm (M5Stack's back: 8 mm); the Cardputer becomes ",
         round((19.6 - 8 + H) * 10) / 10, " mm thick (19.6 today). Long screws M2 x ", screw_len, ", heads ", z_seat,
         " mm up from the floor."));
if (fdm) echo(str("fdm: the long posts stop under the board. An optional M2 nylon spacer, 4 mm across at most, ",
                  spacer_len, " mm long, fits a ", socket[0], " mm socket ", socket[1], " mm deep in each post's top, ",
                  "and ends ", round((H - z_socket - spacer_len) * 100) / 100, " mm under the rim."));

mirror([0, 1, 0]) {
    if (part == "back") back_raw();
    if (part == "rim_test") rim_test();
    if (part == "fit_check")  // must come out empty
        intersection() {
            back_raw();
            union() { board3d(); parts3d(); plugs3d(); board_path(); }
        }
    if (part == "outside_check")  // any plastic outside the outside's shape (and the two tabs): must have no volume
        difference() { back_raw(); outside(); tabs(); }
    if (part == "assembly") {   // cut open along y 30, to show the inside
        difference() {
            color("lightgrey") back_raw();
            translate([-5, 30, -1]) cube([L + 10, W, H + 5]);
        }
        color("seagreen") board3d();
        color("goldenrod") parts3d();
    }
}
