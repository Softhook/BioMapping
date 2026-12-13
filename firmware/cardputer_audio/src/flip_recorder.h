#ifndef FLIP_RECORDER_H
#define FLIP_RECORDER_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Default timing and tilt thresholds for the Cardputer ADV.
// On the Cardputer ADV's BMI270 motion sensor, az is about +1.0 g when
// lying flat face up (screen and microphone up) and -1.0 g when face down.
#define FLIP_DELAY_MS       10000u
#define FLIP_HOLD_MS        300u
#define FLIP_FACE_UP_G      0.65f
#define FLIP_FACE_DOWN_G    (-0.65f)

typedef enum {
    FLIP_ORIENT_TILTED = 0,
    FLIP_ORIENT_FACE_UP = 1,
    FLIP_ORIENT_FACE_DOWN = 2,
} FlipOrientation;

typedef enum {
    FLIP_STATE_IDLE = 0,
    FLIP_STATE_DELAY = 1,
    FLIP_STATE_ARMED = 2,
    FLIP_STATE_RECORDING = 3,
    FLIP_STATE_SAVING = 4,
} FlipState;

typedef enum {
    FLIP_ACTION_NONE = 0,
    FLIP_ACTION_START_RECORDING = 1,
    FLIP_ACTION_STOP_RECORDING = 2,
} FlipAction;

typedef struct {
    FlipState state;
    FlipOrientation raw_orient;
    FlipOrientation confirmed_orient;
    FlipOrientation pending_orient;
    uint32_t pending_since_ms;
    bool pending_active;

    uint32_t delay_start_ms;
    uint32_t delay_ms;
    uint32_t hold_ms;
    bool disarm_after_save;
} FlipRecorder;

// Initialise with default 10-second arming delay and 300 ms tilt debounce.
void flip_recorder_init(FlipRecorder* r);

// Feed a new z-axis acceleration reading (in g) at time now_ms.
// Returns FLIP_ACTION_START_RECORDING or FLIP_ACTION_STOP_RECORDING when
// the firmware should open or close a WAV file.
FlipAction flip_recorder_tick(FlipRecorder* r, float az_g, uint32_t now_ms);

// Handle a press of the record/stop button (Enter) at time now_ms.
//   IDLE      -> starts the 10-second delay
//   DELAY     -> cancels back to IDLE
//   ARMED     -> disarms back to IDLE
//   RECORDING -> stops recording and disarms once saved
//   SAVING    -> ignored
FlipAction flip_recorder_press(FlipRecorder* r, uint32_t now_ms);

// Call when the SD writer has finished closing the WAV file.
void flip_recorder_save_done(FlipRecorder* r);

// Call if opening the WAV file failed after FLIP_ACTION_START_RECORDING.
void flip_recorder_start_failed(FlipRecorder* r);

// The writer stopped at the file-size limit; save and disarm.
void flip_recorder_limit_reached(FlipRecorder* r);

// Milliseconds left in the 10-second delay, or 0 if not in FLIP_STATE_DELAY.
uint32_t flip_recorder_delay_remaining_ms(const FlipRecorder* r, uint32_t now_ms);

#ifdef __cplusplus
}
#endif

#endif
