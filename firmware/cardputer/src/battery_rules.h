#pragma once

// Turns each battery test into an answer: on battery, charging, full, or the
// switch off. Plain C with no Arduino code, so the host tests can run it
// (tests/test_battery_rules.c). load_test.cpp runs the tests;
// battery_cardputer.cpp feeds the results in here and shows the answer. The
// tests behind the numbers are in
// docs/findings/cardputer_charge_detection_2026_12_11.md.
//
// The Cardputer can't ask its charger what it is doing: the charger chip's
// status pins aren't wired to anything, and nothing senses USB power. Three
// clues stand in for them:
//   - The level. The battery reading (G10) is taken on the charger's side of
//     the power switch. With the switch off and USB in, it reads the
//     charger's own output, 4.15-4.3 V, whatever the battery holds.
//   - The dip. Each test draws a little more current for a moment and
//     watches the reading. On battery, the battery feeds that load and the
//     reading dips. On USB power (computer or wall plug) USB feeds it, the
//     battery isn't in that path, and the reading hardly moves.
//   - The direction. Charging makes the reading rise; on battery it is flat
//     or falls. This settles the dips that land between the two clear bands,
//     as a wall charger that can't quite keep up, or a cable plugged in while
//     running, can give.
// When charging ends, the charger stops by itself and the reading falls back
// a little; that is when it says FULL.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// ── The dip ─────────────────────────────────────────────────────────────
// From the tests on two Cardputers: on battery the dip was 13-21 mV with a
// slower test and 13.6-15.3 mV with the 1.2 s one; on USB power usually
// 1-5 mV, but up to 10.4 mV on a wall charger that couldn't quite keep up.
// Plugged in while running (not charging) gave 9.4-11.2 mV. So a dip at or
// under BATTERY_DIP_USB_MV is USB power, at or over BATTERY_DIP_BATTERY_MV is
// the battery, and in between the direction of the reading decides. The
// decision uses the median of the last BATTERY_KEEP counted tests, and needs
// at least two.
#define BATTERY_DIP_USB_MV     7.0f
#define BATTERY_DIP_BATTERY_MV 12.0f
#define BATTERY_KEEP           3

// A test only counts if the "off" readings of its first and second half
// agree this closely. They don't when the switch or cable changes mid-test.
#define BATTERY_SPREAD_MV 15.0f

// ── The direction ───────────────────────────────────────────────────────
// In between the dip bands: rising at least this fast means USB power,
// falling at least this fast means the battery. Charging rose 2-12 mV a
// minute at a half-full battery; on battery the reading falls. Close to
// full, charging rises under 1 mV a minute, and the dip reached 7-9.5 mV
// there on a wall charger, so a flat reading keeps whatever answer it
// already has. With no answer yet, in between means the battery at once: a
// direction takes 2 minutes, and one Cardputer's battery dips only 9-10 mV
// with the screen on, so waiting would leave it checking that long at every
// start-up. If it is really charging, the rise turns it to USB power.
#define BATTERY_RISE_MV_PER_MIN 1.5f
#define BATTERY_FALL_MV_PER_MIN 1.5f
// The direction only counts once it covers BATTERY_SLOPE_SPAN_MS, and uses
// at most the last BATTERY_SLOPE_WINDOW_MS. Shorter stretches are swayed by
// small wobbles. One point every BATTERY_TREND_GAP_MS at most, so the ring of
// BATTERY_TREND_N points always spans the window, however fast tests run.
// The points are emptied when the screen turns on or off: its own current
// shifts the reading on battery by a few mV, which would look like a trend.
#define BATTERY_SLOPE_SPAN_MS   120000u
#define BATTERY_SLOPE_WINDOW_MS 240000u
#define BATTERY_TREND_GAP_MS    5000u
#define BATTERY_TREND_N         49

// ── The end of a charge ─────────────────────────────────────────────────
// On USB power, a reading under BATTERY_FULL_MV is always a battery
// charging. At or above it, it is a battery near the end of its charge, a
// full one, or the switch off (the charger's own output).
#define BATTERY_FULL_MV 4080.0f
// On two Cardputers charged overnight, the reading crept up to about 4.2 V,
// under 1 mV a minute for the last hour. When the charger stopped, it fell
// 10 mV within 5 minutes and stayed down. Before that it never fell more than
// 4.7 mV below its highest point, even with the screen coming on (which
// lowers it by about 4 mV). So FULL once the reading (the middle of the last
// three counted) has fallen BATTERY_STOP_FALL_MV below the highest point of
// this charge, and that point reached BATTERY_STOP_TOP_MV.
#define BATTERY_STOP_FALL_MV 7.0f
#define BATTERY_STOP_TOP_MV  4150.0f
// Also FULL if the reading hasn't climbed BATTERY_CLIMB_MV in
// BATTERY_FLAT_MS: the charger isn't charging (switched on already full, or
// the fall was missed). Close to the end, charging still climbed 3 mV every
// 10-12 minutes.
#define BATTERY_CLIMB_MV 3.0f
#define BATTERY_FLAT_MS  (30u * 60u * 1000u)

// ── A steady rise ───────────────────────────────────────────────────────
// Switched on already plugged in and nearly full, the reading starts at
// BATTERY_FULL_MV or more, and nothing says whether the switch is on (full)
// or off (the charger's own output). A steady rise settles it: with the
// switch off the reading stays flat, so a battery is there and charging.
// It takes the average reading of each BATTERY_RISE_BLOCK_MS; if that rises
// BATTERY_RISE_BLOCK_MV or more BATTERY_RISE_BLOCKS times in a row, it is
// charging. On the two overnight charges, at 4.09-4.12 V the reading rose
// 25 mV in 10 minutes; at 4.19 V still 6 mV; only in the last half hour
// less. Not charging, it stays flat: with the switch off it wandered under
// 4 mV in 7 minutes; just after a switch-on with the battery probably too
// full to charge, it crept up 1.5 mV in 6 minutes as the battery settled.
// A block only counts if its readings move smoothly: on average under
// BATTERY_RISE_SMOOTH_MV from one counted test to the next. Charging, that
// was 0.2-1.5 mV in every block of both nights; the jumpy 4.28 V switch-off
// reading moved 2.4-4.6 mV, enough to fake a rise now and then. A block that
// isn't smooth, has fewer than BATTERY_RISE_MIN_TESTS counted tests, or sees
// the screen change (its current shifts the reading), starts the watch again.
#define BATTERY_RISE_BLOCK_MS   (5u * 60u * 1000u)
#define BATTERY_RISE_BLOCK_MV   2.0f
#define BATTERY_RISE_BLOCKS     2
#define BATTERY_RISE_MIN_TESTS  10
#define BATTERY_RISE_SMOOTH_MV  2.0f

// ── The switch ──────────────────────────────────────────────────────────
// A move this big from the last counted test means something changed
// (switch, cable): the check starts again. With USB power both before and
// after the move, it was the switch: charging moves the reading 12 mV a
// minute at most, and unplugging leaves the battery feeding it (a big dip).
// Near full the switch moves the reading only 30-90 mV (the switch-off level
// is 4.16 V, or a jumpy 4.28 V, and a full battery reads 4.19 V).
#define BATTERY_STEP_MV 30.0f
// A jump up this big is the switch going off with USB in: the battery
// leaves, and the charger's own output is left. A battery can't rise that
// much by itself, so this holds whatever power it was on before. A jump down
// this big is the switch going on: a battery is back.
#define BATTERY_JUMP_MV 100.0f
// On USB power and already at BATTERY_FULL_MV or more, with nothing yet to
// say the switch is on: if the battery was last seen below this with the
// switch on, it can't be full yet, so the switch is off. It needs room
// below BATTERY_FULL_MV: charging lifts the reading about 0.09 V above the
// battery's own level (3.84 V just unplugged, 3.93 V charging), so a
// battery last seen at 3.99 V reads about 4.08 V once charging, and would
// be told "Turn on" with the switch on. The level saved is also a little
// low: it is read while the Cardputer works (straight after a walk, the
// GPS awake), and the battery recovers while switched off. 3.95 V leaves
// about 40 mV for both. The price: switch off, with the battery last seen
// between 3.95 and 4.0 V, says "full or switch off", the safer mistake.
#define BATTERY_LOW_BEFORE_MV 3950.0f
// While the switch is on, the level to remember is saved when the answer
// changes, and every this many tests (about 5 minutes at one test every
// 10 s).
#define BATTERY_SAVE_EVERY 30u

// ── A break between tests ───────────────────────────────────────────────
// The main firmware tests only on its menu. A walk, a Live Stream or Wi-Fi
// Files in between can last an hour, and comparing the first test after it
// with the last one before goes wrong: charging, the reading can rise 35 mV
// or more in that time, which looks like the switch; near full, the
// 30-minute climb timer would have run out unseen. So the check starts
// again (battery_rules_restart()), keeping only what is known about the
// switch. After a walk the battery also recovers, so its reading rises for a
// while; on a Cardputer whose dip lands between the two bands, that rise
// would read as USB power. So rising doesn't count for
// BATTERY_RISE_HOLD_MS after a break. How long a battery takes to recover
// hasn't been measured yet: this is a generous guess. Rising is only needed
// for that in-between case, which can wait.
#define BATTERY_RISE_HOLD_MS (15u * 60u * 1000u)

// ── The percentage ──────────────────────────────────────────────────────
// From a table measured on one Cardputer (affix-kitty), with straight lines
// between its points: a run to empty and a charge from empty (see "Charge
// from empty" in docs/findings/cardputer_charge_detection_2026_12_11.md).
// The percentage is the share of the charge left before it stops (about
// 3.2 V); a full battery lasts about 29 hours of face-down recording. Below
// 3.55 V the table is less sure: a few points either way. On battery it is
// low below BATTERY_LOW_PCT (about 3.50 V, about 5½ hours of recording left),
// and stays low until BATTERY_LOW_CLEAR_PCT (3.52 V), so a reading near the
// line doesn't flick between the two.
#define BATTERY_LOW_PCT       20
#define BATTERY_LOW_CLEAR_PCT 23
// Hours of GPS + GSR recording face down (screen off) on a full battery,
// from the run to empty. With the screen on it is less.
#define BATTERY_FULL_RECORDING_H 29

// ── Sleep when forgotten ────────────────────────────────────────────────
// A Cardputer left switched on goes flat on the menu in about a day and a
// half, and then keeps draining: the 5 V boost stays on and runs the GPS
// until the battery is deep enough to be harmed (see "What the parts do
// near empty" in the findings note). So on its battery, after this long
// with no key press on a screen that may sleep (the menu, or a session not
// recording: main.cpp), it goes into deep sleep (sleep_cardputer.h).
#define BATTERY_IDLE_SLEEP_MS (60u * 60u * 1000u)
// ...but not while someone may be looking at a screen that has only just
// come on.
#define BATTERY_LOOK_MS (60u * 1000u)

typedef enum {
    BatteryPowerUnknown,
    BatteryPowerBattery,
    BatteryPowerUsb,
} BatteryPower;

typedef enum {
    BatteryChecking,   // no answer yet, or checking again after a change
    BatteryOnBattery,  // running on its battery
    BatteryCharging,   // USB power, switch on, charging
    BatteryFull,       // USB power, switch on, the charger has stopped
    BatteryFullOrOff,  // USB power, reading high, the switch not known: full, or the switch off
    BatterySwitchOff,  // USB power with the switch off: not charging
} BatteryVerdict;

// Why it thinks the switch is off: it saw it go off (a jump up, or a move on
// USB power while the switch was on), or the battery was last seen too low
// to be full.
typedef enum {
    BatteryOffNone,
    BatteryOffSeen,
    BatteryOffOldReading,
} BatteryOffEvidence;

// One test's results (load_test.h).
typedef struct {
    uint32_t start_ms;  // when it started
    float    level_mv;  // the battery reading, mean of the load-off readings
    float    dip_mv;    // how far the reading fell under the load
    float    spread_mv; // how far apart the load-off readings of its two halves were
    bool     disturbed; // a key or a screen change fell inside it, or it got too few readings
    bool     screen_on; // the screen was on (its current shifts the reading)
    uint16_t readings;  // the fewest readings any half of it got (load_test.h)
} BatteryTest;

// What a test changed (battery_rules_update()).
typedef struct {
    bool used;     // it counted: the halves agreed and nothing disturbed it
    bool moved;    // the reading moved BATTERY_STEP_MV since the last counted test
    bool wake;     // the answer changed to one worth showing: turn the screen on
    bool save;     // remember save_mv as the battery level with the switch on
    int  save_mv;
} BatteryUpdate;

typedef struct {
    uint32_t ms;
    float    mv;
} BatteryTrendPoint;

typedef struct {
    BatteryVerdict     verdict;
    BatteryVerdict     shown;  // the last answer the screen woke for
    BatteryPower       power;
    BatteryOffEvidence off;
    // True once the switch has been seen on (it ran on its battery, or
    // charged), until something says it has gone off.
    bool switch_on_known;
    bool low;              // on battery and low (see BATTERY_LOW_PCT)
    int  last_battery_mv;  // the level last seen with the switch on, -1 if none
    uint32_t save_count;

    float prev_level;  // the last counted level, NAN before the first
    float dips[BATTERY_KEEP];  // recent counted dips, oldest first
    int   ndips;
    float levels[BATTERY_KEEP];  // recent counted levels, oldest first
    int   nlevels;
    float slope;  // mV a minute, NAN until the trend covers BATTERY_SLOPE_SPAN_MS

    BatteryTrendPoint trend[BATTERY_TREND_N];
    int  trend_count;
    int  trend_head;
    bool trend_screen;  // the screen state of the points in trend

    // A move of BATTERY_STEP_MV or more, from the last counted level before
    // it to the level once there is an answer again. It is judged then, not
    // at once: the test the change falls in doesn't count, and it takes two
    // tests to tell USB power from the battery again.
    bool         move_pending;
    float        move_from;    // the last counted level before the move
    BatteryPower move_power;   // the power answer before it

    // Following a charge, once the reading is at BATTERY_FULL_MV or more on
    // USB power with the switch on. top is NAN when not following one.
    float    top;       // highest level of this charge
    float    climb_mv;  // the level it last climbed BATTERY_CLIMB_MV past
    uint32_t climb_ms;  // ...and when
    bool     charge_done;

    // Watching for a steady rise while it says full or switch off (see
    // BATTERY_RISE_BLOCK_MS). rise_n is 0 when no block has started.
    uint32_t rise_since;   // when the current block started
    bool     rise_screen;  // the screen state of the current block
    double   rise_sum;     // the counted levels of the current block...
    int      rise_n;       // ...and how many
    float    rise_last;    // the last of them
    double   rise_moves;   // how far each moved from the one before, added up
    float    rise_prev;    // the average of the block before, NAN if none
    int      rise_count;   // blocks in a row that rose BATTERY_RISE_BLOCK_MV

    // While rise_held, a rising direction doesn't count as USB power until
    // rise_held_until (battery_rules_restart()).
    bool     rise_held;
    uint32_t rise_held_until;
} BatteryRules;

// Starts with no answer. last_battery_mv is the level saved from an earlier
// power-on (BatteryUpdate.save), or -1 if there is none, or it shouldn't be
// trusted (after a flash another firmware may have run).
void battery_rules_init(BatteryRules* r, int last_battery_mv);

// Feeds in one test and decides again.
BatteryUpdate battery_rules_update(BatteryRules* r, const BatteryTest* t);

// Starts the check again after a break between tests, as at power-on, but
// keeps what is known about the switch (and the saved level): forgetting
// that would make a Cardputer charging near the top say "full or switch
// off". Forgets the readings, the direction, the charge's highest point and
// its climb timer. A rising direction doesn't count as USB power for
// hold_rising_ms from now_ms (BATTERY_RISE_HOLD_MS; 0 for none).
void battery_rules_restart(BatteryRules* r, uint32_t now_ms, uint32_t hold_rising_ms);

// Empties the direction's points: a key was pressed. A key can change what
// the Cardputer draws (the menu's Backlight option, Cold Reset GPS putting
// the GPS to sleep), and the small step in the reading would look like a
// direction.
void battery_rules_forget_direction(BatteryRules* r);

// True while checking (power is still unknown, before two counted dips have
// arrived): tests should run back to back.
bool battery_rules_wants_fast(const BatteryRules* r);

// The battery level as a percentage, 0-100, or -1 for NAN.
int battery_pct(float mv);

// Before a recording starts: is the battery too low for one? Never when it
// is known to be on USB power now (on_usb). On its battery: when the picture
// is red, or level_mv, the newest reading, is under BATTERY_LOW_PCT. The
// tests only run on the menu, so during a GPS + GSR or GSR Only visit the
// newest reading is the one taken when the last recording stopped. With no
// answer yet (at power-on, or for a few seconds back on the menu), or an
// answer of USB power from before the visit (the cable may be out by now),
// level_mv alone decides: a Cardputer on USB with its switch off reads the
// charger, 4.1-4.3 V, never low. Not while checking with signs that the
// switch is off.
bool battery_rules_low_for_recording(const BatteryRules* r, float level_mv, bool on_usb);

// The two lines under "Battery low" before a recording, for pct
// (battery_pct(), -1 if not known): about how many whole hours of face-down
// recording are left (rounded down, from BATTERY_FULL_RECORDING_H), and
// what to do: "Charge it first." under two hours. large: shorter lines for
// Large Interface's bigger text ("About 5 hours left" / "Charge it soon.").
// line1 is written into line1_out; line2 is a fixed string.
void battery_low_text(int pct, bool large, char* line1_out, size_t size, const char** line2);

// When it was last used, for the menu's screen timeout and the sleep.
typedef struct {
    uint32_t touched_ms;  // the last key, or the last moment on USB power
    uint32_t screen_ms;   // the last key, or the screen coming on
} BatteryIdle;

// A key, or the end of start-up: both start again.
void battery_idle_touch(BatteryIdle* idle, uint32_t now_ms);

// On a screen that may sleep, and has been one since may_sleep_since_ms:
// time to sleep? Ask on every pass of the main loop. True once nothing has
// touched it for BATTERY_IDLE_SLEEP_MS. The screen coming on doesn't start
// the hour again, as turning over in a bag does that too; it only holds the
// sleep off for BATTERY_LOOK_MS. Never on_usb: the hour starts when the
// cable comes out. In a session only a computer counts as on_usb, as no
// checks run there to see a charger go; asleep on a charger, it still
// charges. Never while Battery Log (logging) is on, so that a run down on
// the menu can still be measured.
bool battery_rules_sleep_due(BatteryIdle* idle, uint32_t now_ms, uint32_t may_sleep_since_ms,
                             bool on_usb, bool logging);

// The name used in the logs: checking, battery, charging, full,
// full_or_switch_off, switch_off.
const char* battery_verdict_name(BatteryVerdict v);

// The rules in one line of text, for the top of a log file.
void battery_rules_describe(char* out, size_t size);

// ── Menu screen timeout ─────────────────────────────────────────────────
// Options > Screen Timeout: how long the menu stays lit with no key press.
// Recordings never time out — only turning face down turns their screen off.
typedef enum {
    ScreenTimeout20s = 0,
    ScreenTimeout60s,
    ScreenTimeoutOff,
    ScreenTimeoutCount,
} ScreenTimeout;

// When the battery check isn't sure ("full", which may be the switch off,
// or "Turn on" from an old reading), keep the menu lit at least this long
// (unless Screen Timeout is OFF, which keeps it lit indefinitely).
#define SCREEN_TIMEOUT_UNSURE_MS 60000u

const char* screen_timeout_label(ScreenTimeout t);
uint32_t    screen_timeout_ms(ScreenTimeout t);

// How long the menu stays lit with no key press for the current battery
// answer; 0 = stays on.
uint32_t screen_timeout_menu_off_ms(ScreenTimeout t, BatteryVerdict verdict,
                                    BatteryOffEvidence off);

#ifdef __cplusplus
}
#endif
