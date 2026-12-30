// Idea drawing: a closed lid for the Bio Mapping case. Not for printing. See ../closed_lid_idea.md
// Open it in OpenSCAD and change `view` to see:
//   "closed"  the closed device, GPS side up      "open"   the lid open, screen side up
//   "inside"  the inside of the lid                "xcase"  the case alone     "xlid"  the lid alone
// These show only where two things overlap, so an empty picture means they fit:
//   "fitcard" lid and Cardputer    "fitcase" lid and case    "fitcc" case and Cardputer
//   "swing"   the lid part-open by `ang` degrees, moved by dy and dz, against the case and the Cardputer
// Sizes in mm. x runs along the Cardputer, y from the screen edge to the keyboard edge,
// z from the GPS side (0) towards the screen. The m5stack_*.stl files are cut from M5Stack's own
// model of the Cardputer ADV (MIT licence, see M5STACK_LICENSE).
view = "closed";  // which picture to show, see above
ang = 0;         // for "swing": how far open the lid is, in degrees
$fn = 48; e = 0.01;
HR = 19.9; ZS = HR + 1 + 10.68; ZB = HR + 1 + 7;  // rim; top of the screen part; border beside the keys
X0 = -3; X1 = 87; Y0 = -4.5; Y1 = 57; RC = 8;
LIP = 1.5; LT = 1.3;                              // the case's outer lip, a little roof over the joint
TOP = 38.0; DR = 17; DC = [26.5, 42];             // the dome: height; its curve's radius (up) and middle and half-width (across)
CC = "#d9a22e"; CL = "#5f9a78"; CM = "#c02828";
tongues = [12, 42, 72]; tw = 13; mags = [22, 66]; ml = 10;
module rr(x0, y0, x1, y1, r) translate([x0 + r, y0 + r]) offset(r) square([x1 - x0 - 2 * r, y1 - y0 - 2 * r]);
module rbox(i, z0, z1, r0, r1) hull() for (x = [X0 + RC, X1 - RC], y = [Y0 + RC, Y1 - RC]) translate([x, y, 0]) {
    c = RC - i;
    if (r0 > 0) translate([0, 0, z0 + r0]) rotate_extrude() translate([c - r0, 0]) intersection() { circle(r0); translate([0, -r0]) square([r0, 2 * r0]); }
    else translate([0, 0, z0]) cylinder(r = c, h = e);
    if (r1 > 0) translate([0, 0, z1 - r1]) rotate_extrude() translate([c - r1, 0]) intersection() { circle(r1); translate([0, -r1]) square([r1, 2 * r1]); }
    else translate([0, 0, z1 - e]) cylinder(r = c, h = e); }
module dome(i) intersection() { rbox(i, HR - (i > 0 ? 1 : 0), TOP - i, 0, 5.5); translate([-10, DC[0], TOP - DR]) scale([1, (DC[1] - i) / (DR - i), 1]) rotate([0, 90, 0]) cylinder(r = DR - i, h = 110, $fn = 160); }
module lipzone(g) difference() { linear_extrude(200, center = true) offset(5) square([400, 400], center = true); linear_extrude(201, center = true) offset(delta = -LT - g) rr(X0, Y0, X1, Y1, RC); }
module case_() { color(CC) difference() {
        union() { rbox(0, 0, HR, 4, 0); intersection() { rbox(0, HR - 1, HR + LIP, 0, 0); lipzone(0); } }
        translate([0, 0, 2]) linear_extrude(11.4 - 1.6) rr(2.8, 2.8, 81.2, 51.2, 4);                   // under our board
        translate([0, 0, 11.8]) linear_extrude(1.61) rr(1.6, 1.6, 82.4, 52.4, 4);                       // our board's layer
        translate([0, 0, 13.4]) linear_extrude(10) rr(1.5, 1.75, 82.5, 52.5, 3);                       // the battery's layer
        for (x = tongues) translate([x - tw / 2 - 0.3, 0, 0]) rotate([90, 0, 90]) linear_extrude(tw + 0.6)
            polygon([[53.5, HR + 1], [53.5, HR - 0.5], [53.2, HR - 3.6], [55.5, HR - 3.6], [56.1, HR - 3.1], [56.1, HR - 2.1], [55.5, HR - 1.5], [55.5, HR + 1]]);
        for (x = mags) translate([x - ml / 2, -3.0, HR - 2.2]) cube([ml, 2.2, 5]);
        for (x = [13, 54.5]) translate([x, 18, -1]) { cylinder(d = 5, h = 1.8); cylinder(d = 2.4, h = 9); }
        translate([80, 27.5, 5.0]) cube([10, 19, 7]); translate([30.5, 33, -1]) linear_extrude(1.25) difference() { rr(-8.2, -8.2, 8.2, 8.2, 2.5); rr(-7, -7, 7, 7, 1.5); }
        translate([42, Y0 - 1.5, HR + LIP + 1.5]) rotate([0, 90, 0]) cylinder(r = 3.4, h = 20, center = true);
    }
    color(CM) for (x = mags) translate([x - ml / 2 + .1, -2.9, HR - 2.1]) cube([ml - .2, 2, 2]); }
module plugs() color("#333") for (x = [13, 54.5]) translate([x, 18, 0.1]) cylinder(d = 4.9, h = 1.5);
module cuff() { color("#222") translate([82, 33.7, 6.4]) cube([8.5, 6.6, 4.8]); color("#b33") for (d = [0, 2.4]) hull() { translate([90, 35.8 + d, 8.8]) sphere(0.9); translate([112, 35 + d * 1.7, 8.8]) sphere(0.9); } }
module room() { translate([0, 0, HR - 2]) linear_extrude(ZB + 0.3 - HR + 2) offset(delta = 0.2) rr(0, 0, 84, 54, 3);   // the keyboard half
    hull() { translate([-0.2, -0.2, HR - 2]) cube([84.4, 21.8, 2.5]); translate([-0.2, -2.0, HR + 5.5]) cube([84.4, 23, ZS + 0.4 - HR - 5.5]); } }
module lid() { color(CL) difference() {
        union() { difference() { dome(0); dome(2); }
            intersection() { dome(0); translate([0, 0, HR]) linear_extrude(30) difference() { rr(X0, Y0, X1, Y1, RC); offset(delta = 0.2) rr(0, 0, 84, 54, 3); } }   // the walls
            intersection() { dome(0); translate([0, 51.9, ZB + 0.9]) cube([84, 5, 12]); }                          // the bar over the keyboard edge
            for (x = tongues) translate([x - tw / 2, 0, 0]) rotate([90, 0, 90]) linear_extrude(tw)
                polygon([[54.2, HR + 2], [54.2, HR - 1.6], [54.6, HR - 3.3], [55.2, HR - 3.3], [55.9, HR - 2.9], [55.9, HR - 2.3], [55.3, HR - 1.7], [55.3, HR + 2]]); }
        room();
        difference() { translate([0, 0, HR - 0.01]) linear_extrude(LIP + 0.15) offset(3) square([400, 400], center = true); linear_extrude(100) offset(delta = -LT - 0.15) rr(X0, Y0, X1, Y1, RC); }
        difference() { translate([-50, -50, -5]) cube([200, 200, HR + 5]); for (x = tongues) translate([x - tw / 2 - 1, 54, HR - 6]) cube([tw + 2, 2, 10]); }
        for (x = mags) translate([x - ml / 2, -3.0, HR - 1]) cube([ml, 2.2, 3.2]);
        for (y = [6.5, 9.5, 12.5]) translate([80, y, HR + 2.6]) cube([10, 1.4, 4.6]);
        translate([42, Y0 - 1.5, HR + LIP + 1.5]) rotate([0, 90, 0]) cylinder(r = 3.4, h = 20, center = true);
    }
    color(CM) for (x = mags) translate([x - ml / 2 + .1, -2.9, HR + 0.1]) cube([ml - .2, 2, 2]);
    color("#444") translate([4, 52.1, ZB + 0.1]) cube([76, 1.6, 0.8]); }
module cardputer() { color("white") import("m5stack_front.stl"); color("dimgray") import("m5stack_keys.stl"); color("black") import("m5stack_screen.stl"); color("#111") translate([19, 4, HR + 9]) cube([36, 15, 0.6]); color("#1d5a30") translate([0.3, 0.3, HR]) linear_extrude(0.95) rr(0, 0, 83.4, 53.4, 3); }
dy = 0; dz = 0.02;
module tilt(a, up = 0, s = 0) translate([0, 55.2 + s, HR + up]) rotate([-a, 0, 0]) translate([0, -55.2, -HR]) children();
module gpsup() translate([0, 53, 0]) rotate([180, 0, 0]) children();
if (view == "closed") gpsup() { case_(); plugs(); cuff(); lid(); }
if (view == "open") { case_(); cuff(); cardputer(); tilt(62, 9) lid(); }
if (view == "inside") translate([0, 53, 0]) rotate([180, 0, 0]) lid();
if (view == "xcase") case_(); if (view == "xlid") lid();
if (view == "fitcard") intersection() { lid(); union() { import("m5stack_front.stl"); import("m5stack_keys.stl"); } }
if (view == "fitcase") intersection() { lid(); translate([0, 0, -0.02]) case_(); }
if (view == "fitcc") intersection() { translate([0, 0, -0.02]) case_(); import("m5stack_front.stl"); }
if (view == "swing") intersection() { tilt(ang, dz, dy) lid(); union() { translate([0, 0, -0.02]) case_(); import("m5stack_front.stl"); import("m5stack_keys.stl"); } }
