#include "cues_cardputer.h"

#include "speaker_cardputer.h"
#include "speaker_dsp.h"

void cues_cardputer_begin(void) {
    speaker_cardputer_begin();
}

// Plays the shared notes one after another and waits until they finish,
// with the same gap between notes as the Flipper (core/biomap_cues.h).
// Waiting keeps the recording-start settle time (GSR_TONE_SETTLE_MS)
// counting from the real end of the sound.
void cues_cardputer_play(bool sound_enabled, BioMapCue cue) {
    if(!sound_enabled) {
        // With Sound off the sound chip is kept off too: this turns it off
        // again after GSR Audio. Not on a light-only cue, which must return
        // at once (biomap_cues.h).
        if(biomap_cue_has_sound(cue)) speaker_cardputer_power_down();
        return;
    }
    const BioMapCueNote* notes = nullptr;
    bool alert = false;
    size_t count = biomap_cue_notes(cue, &notes, &alert);
    if(count == 0) return;

    if(!speaker_cardputer_open()) return;

    uint8_t vol = alert ? SPEAKER_MASTER_VOL : SPEAKER_MENU_VOL;
    if(cue == BioMapCueGpsReady || cue == BioMapCueBatteryLow) vol = SPEAKER_FULL_VOL;
    int16_t buf[256];
    for(size_t i = 0; i < count; i++) {
        if(i > 0) speaker_cardputer_write_silence_ms(BIOMAP_CUE_NOTE_GAP_MS);
        SpeakerTone tone;
        speaker_tone_init(&tone, notes[i].freq_hz, notes[i].dur_ms, vol);
        size_t n;
        while((n = speaker_tone_render(&tone, buf, sizeof(buf) / sizeof(buf[0]))) > 0) {
            if(!speaker_cardputer_write(buf, n)) break;
        }
    }
    // Drain one full DMA queue (21.3 ms) so the sound has truly finished
    // before returning (keeps GSR_TONE_SETTLE_MS counting from the real end).
    // On recording start, turn off the ES8311 and I2S for the walk.
    if(cue == BioMapCueRecordingStarted) {
        speaker_cardputer_power_down();
    } else {
        speaker_cardputer_drain();
    }
}
