# Todo

Loose ideas and unscheduled work. Promote anything real to its own doc under `docs/`.

## Priority

- **Sound annotations** — allow people to record little audio snippets attached
  to peaks and hotspots. Investigate how they could be saved on the server and
  then played back. Maybe these could be from an audio file recorded at the same
  time and then timestamped to correlate, or they could be simply looking at the
  map, pressing a record button over the hotspot. 

- **Cardputer audio compression (4-bit IMA ADPCM WAV)** — keep `firmware/cardputer_audio`
  recording 16 kHz / 16-bit mono PCM (~1.9 MB/min) for now. If smaller on-device
  files or faster USB pulls are needed later, switch to standard **4-bit IMA ADPCM
  WAV (`0x0011`)** instead of linear 8-bit PCM (linear 8-bit has too little dynamic
  range for speech sitting around -28 dBFS) and keep 16 kHz for speech clarity /
  Whisper compatibility:
  - **Format:** 256-byte mono blocks (4-byte header: `int16` initial sample,
    `uint8` step index `0..88`, `0` pad + 252 bytes of 4-bit nibbles = 505 samples/block;
    ~8.1 KB/s, **~487 KB/min**, ~4× smaller).
  - **Header:** 60-byte RIFF/WAVE header with extended `fmt ` chunk (`size = 20`,
    `format = 0x0011`, `cbSize = 2`, `wSamplesPerBlock = 505`) plus mandatory `fact`
    chunk (`dwSampleLength = total_samples`).
  - **Firmware integration:** add a pure-C streaming encoder (`ima_adpcm.c/.h`)
    called inside `writer_task` in `firmware/cardputer_audio/src/main.cpp` (keeps
    `mic_task` untouched; 16 blocks = 4096 B matches the SD chunk size; zero-pad
    and flush the final partial block on stop before finalizing the 60-byte header).
  - **Host tests:** add round-trip decode SNR + streaming chunk-boundary tests in
    `firmware/tests/test_audio_recorder.c` and `firmware/run_tests.sh`.
  - **Optional download step:** `pull_wav.py` works unchanged with ADPCM `.wav`
    files, and can later transcode to Opus/M4A (~180–240 KB/min) for web playback.

- **Cardputer audio pre-roll ring buffer (2-second GSR lookback)** — continuously
  buffer the last 2 seconds of microphone audio in RAM so a GSR-triggered clip
  captures what happened *before* the ~2 s physiological GSR delay:
  - **RAM cost:** at 16 kHz / 16-bit mono (32 KB/s), 2.0 s = **64 KB** (20 × 100 ms
    blocks; 3 s = 96 KB). If RAM is tight (e.g. alongside BLE Live Stream), storing
    the pre-roll as 4-bit IMA ADPCM shrinks 2.0 s to **~16 KB**.
  - **Fits in main firmware:** `firmware/cardputer` uses ~60 KB static DRAM out of
    320 KB (~180–220 KB free during a normal GSR + GPS walk). Wi-Fi Files only runs
    while idle, so the audio buffer can be freed/paused whenever Wi-Fi is open; BLE
    Live Stream + continuous audio buffering together would be tight.
  - **How it works:** `mic_task` already runs continuously. Write each 100 ms block
    into a circular ring buffer while armed; when a GSR spike triggers recording,
    flush the ring buffer (oldest → newest) into the WAV writer stream first, then
    keep streaming live audio seamlessly with zero gap.
  - **Hardware & UX constraints:**
    - On the Cardputer ADV, the microphone and built-in speaker share the ES8311 /
      I2S bus and cannot run simultaneously, so speaker cues and GSR audio feedback
      must be disabled while mic pre-roll buffering is active.
    - Continuous mic + I2S DMA adds ~15–30 mA draw during a walk.
    - Need clear GSR trigger rules: rise threshold, post-spike hold/tail duration,
      and merging nearby spikes into one clip instead of creating fragmented files.

- **Cardputer battery life (80 MHz CPU + auto screen-off when face down)** — both
  built in the existing Arduino firmware *before* considering an ESP-IDF port
  (still to measure real walk current draw on battery):
  - **Screen off when carried face down:** *Built* (`backlight_cardputer.cpp`,
    `orientation.c`). Automatically turns the screen backlight off, puts the
    screen's own chip to sleep (and skips
    `draw_screen()` / `pushSprite()`) whenever the BMI270 reads face-down for
    0.3 s, saving ~30–60 mA on its own.
  - **Device check owed: screen chip sleep** (commit `bcfb5dc`). The firmware
    puts the screen's own chip to sleep when the screen goes off, and keeps
    the chip's timing rules (120 ms between sleep and wake, 5 ms after waking
    before drawing).
    - Turn it face down and back up quickly, many times. The screen must
      always come back with a picture, never lit but blank.
    - If a crash can be forced while face down: the red "BioMapping stopped"
      screen must still show.
  - **80 MHz CPU (`setCpuFrequencyMhz(80)`):** *Built* (`cpu_cardputer.cpp`,
    `cpu_speed.h`). Drops from 240 MHz to 80 MHz right after start-up,
    keeping the ESP32-S3's 80 MHz APB peripheral bus intact (so GPS
    UART, GSR I2C, SD SPI, I2S audio, USB, and BLE clocks all stay normal) while
    cutting active CPU draw roughly in half, and still works when the microphone
    is running continuously (unlike Light Sleep).
  - **Keep 240 MHz only where it helps:** *Built.* Start-up (the animation and
    the battery view), `Wi-Fi Files` (faster downloads so the Wi-Fi radio shuts
    off sooner), `GSR Audio` (48 kHz live synth), and each 1.2 s battery check
    on the menu, switching only at clean mode boundaries when no
    SD/UART/I2C/speaker transfer is in flight.

- **Cardputer ESP-IDF port (Stage 0.5 surgical native drivers → pure ESP-IDF only if needed)** — see
  [cardputer_espidf_plan.md](cardputer_espidf_plan.md). `firmware.elf` shows static Arduino/M5
  DRAM overhead is only ~3.6 KB, NimBLE is already active, and 1 ms GSR polling prevents
  automatic light sleep. Prefer surgical native drivers inside PlatformIO (TCA8418 keyboard
  first; `driver/i2s_std.h` + ES8311 when merging mic recording), and only port to pure native
  ESP-IDF (`idf.py` + LovyanGFX) if on-device heap measurements (reconciling `sd_cardputer.cpp`'s
  54 KB vs. 180–220 KB) or battery tests hit a real wall.

- **Cardputer: `Get Time` on the main menu (time over Wi-Fi)** — *Idea, not
  built.* The clock is lost at every switch-off and only the GPS sets it.
  `GPS + GSR` waits for the GPS time, but `GSR Only` keeps the GPS asleep, so
  after a switch-on its recordings are named `nodate` and have no start time.
  `Get Time` would set the clock with one press, with no web page and no phone:
  - **First time in a place:** it lists the Wi-Fi networks nearby. Pick one and
    type its password on the keyboard; the Cardputer remembers it. Include a
    way to forget a network.
  - **After that:** it joins a network it knows, gets the time from an ordinary
    internet time server (NTP), switches Wi-Fi off and shows, for example,
    "Clock set 14:32". Probably 5 to 10 seconds (a guess, not measured).
  - **Rules:** Wi-Fi is on only while this screen is open, never during a
    recording. The GPS stays in charge: it already sets the clock again when it
    is 2 seconds or more out (`clock_rule.c`).
  - **Already there:** the Wi-Fi and NTP code in the ESP32 toolkit, and reading
    typed letters (`tca8418_keys.c`). **New:** the network list, the password
    screen, storing networks, and fetching the time. The menu's "GPS clock set"
    needs other words when the time came from Wi-Fi.
  - **Won't work with:** networks with a sign-in web page (say "No internet
    here"), networks that want a username too (such as university Wi-Fi), and
    5 GHz-only networks. Away from home, a phone hotspot can be a saved network
    (on an iPhone, with "Maximise Compatibility" on).
  - **Passwords** would be stored without encryption. On devices that are lent
    out, use a guest network or a hotspot.
  - **Looked at and left out:** joining any open network by itself (sign-in
    pages, and using networks without permission) and NTS, the secure kind of
    internet time (needs parts that are switched off in our ESP32 toolkit, and
    file names don't need it).
  - A clock chip on a later board (left off rev H) would need no press: see
    [NEXT_REVISION.md](../hardware/NEXT_REVISION.md#a-clock-chip-that-keeps-time-while-switched-off).

- **Cardputer: save the GPS's memory to the SD card (quicker locks)** — *To
  explore, not built.* The GPS forgets where the satellites are when the power
  switch goes off. It can send out a copy of its memory, which we could save
  and send back at the next switch-on. u-blox describes this for devices with
  no backup battery. It needs only firmware, no change to our circuit board.
  - **It needs the time first.** The GPS can't use the copy until it knows the
    date and time, and the Cardputer loses both when switched off. So `Get
    Time` (above) comes first. Without Wi-Fi, we could wait for the time from
    a satellite and then send the copy, which should help less. Send nothing
    if the time is in doubt: a wrong time can make the GPS worse.
  - **What to expect:** best within about 4 hours. For the next few days it
    helps some, at a similar time of day. About 12 hours later it helps
    little, because mostly different satellites are overhead. In open sky a
    start without memory takes only 23–28 seconds, so the real gain would be
    where the signal is weak, such as between buildings.
  - **First step:** a small test program that copies the memory, wipes the
    GPS, then times the lock with and without the copy. No SD card needed.
    About ten tries each way, in the open and on a narrow street. Build the
    rest only if the copy clearly wins.
  - **To build it in:** save when a recording ends, before the GPS sleeps
    (switching off before that loses the new copy). The copy only works with
    the GPS that made it, so store that GPS's ID with it.
  - **Messages:** `UBX-MGA-DBD` to ask for the copy and send it back (many
    messages of up to 172 bytes, then a `UBX-MGA-ACK` with the count), and
    `UBX-MGA-INI-TIME_UTC` for the time. Wait for `UBX-NAV-AOPSTATUS` to show
    idle before saving. The total size isn't in the manual, so measure it.
    See the integration manual §3.11.4 and the interface description §3.13.4.

- **Cardputer: test firmware for the ADC's ready pin** — *To write.* The ADC
  can pulse a pin each time a new reading is ready. The main firmware doesn't
  use it: it asks about 990 times a second instead, for about 860 new readings.
  A small separate test program, leaving the main firmware alone, can run on a
  rev G board and help decide whether rev H keeps the pin.
  - **Wire needed:** pin 8 of the cable plug to the G4 leg. G4 is in the hidden
    row, so it is easiest on a Cardputer with its EXT socket cut off.
  - **In the firmware:** turn on G4's own pull-up, and switch on the ADC's ready
    mode (top bit of Hi_thresh set, top bit of Lo_thresh clear, comparator queue
    bits not `11`).
  - **Measure:** the ADC's real speed (never measured); how many readings are
    missed or repeated today; and the noise on a 220 kΩ resistor, read both ways.
  - **What to expect:** in a simulation with the real sensor code, the noise was
    the same (0.510 against 0.509 nS). The pin only helped with mains hum, and
    only for an ADC running near 950 readings a second, about 10 % fast: 4 % of
    the hum got through today's way, 0.5 % with the pin.
  - Rev H's cable pins are still being decided: see
    [NEXT_REVISION.md](../hardware/NEXT_REVISION.md).

- **Heart rate from a Bluetooth chest strap (Cardputer)** — *To explore, not
  built.* The Cardputer could connect straight to a chest strap and save heart
  rate next to the skin readings. It needs only firmware, no change to our
  circuit board. Most Bluetooth straps send heart rate in one standard way
  (the Bluetooth Heart Rate Service), so one piece of code covers most brands.
  - **What it gives:** heart rate about once a second and, if the strap sends
    it, the time between beats (for heart rate variability, which the skin
    signal can't give). Walking raises heart rate too, so compare it with the
    walking pace.
  - **Straps:** Polar H10 (99.4% of beats right during hard exercise in
    [one study](https://pubmed.ncbi.nlm.nih.gov/31004219/)). Garmin HRM-Dual,
    HRM-Pro Plus, HRM 200 and HRM 600 have Bluetooth; set the 200 and 600 to
    their "open" connection. A strap with only ANT+ (Garmin's older radio)
    won't work: the Cardputer doesn't have it. Not checked: which Garmin
    models send the time between beats over Bluetooth.
  - **Already there:** the Bluetooth code in the ESP32 toolkit can connect out
    to a strap. Today `bt_cardputer.cpp` only does the reverse, for Live
    Stream.
  - **First step:** a small separate test program that finds a strap, connects
    and shows the heartbeats.
  - **Then check:** whether Bluetooth adds noise to the skin readings (record
    a fixed resistor with it on and off), how much battery it uses, and
    whether there is enough memory. Keep it apart from Live Stream at first.
  - **To build it in:** a menu item to pick a strap and remember it (so
    walkers in a workshop don't get each other's), extra columns in the
    recording, reconnecting without disturbing the recording, and a line on
    the visualiser's graph.

- **Airport / acoustic context** — would a microphone make sense there? The
  old proposal is `research/acoustic_aircraft_detection_proposal.md` (local
  only; also in git history before commit `1a7806a`).
  `research/voice_annotations_proposal.md` covers the sound-annotation idea
  above.

## Codebase review (2026-12-18)

From a full review of the repo. Worth doing (real structural payoff):

- ~~**Drop the leftover 125-file script list in `visualiser`**~~ — *Done:*
  trimmed `visualiser/src/app_entry.mjs` and `live_entry.mjs` down to the real
  entry roots, removed `SCRIPT_ORDER` / `LIVE_SCRIPT_ORDER` from
  `tests/support/boot_app.js` and `boot_live.js`, and updated `realm_bridge.js`
  and `test_html_wiring.js` to boot the entry modules directly.
- ~~**Break up `globe3d_base.mjs` (2,179 lines)**~~ — *Done:* extracted
  camera/pointer/keyboard controls into `src/map/globe3d/camera_controls.mjs`
  (`GlobeCameraControls`) and 3D track-wall rendering into
  `src/map/globe3d/track_wall.mjs` (`GlobeTrackWall`) as collaborators owned
  by `GSRGlobeBase` (no new `extends` links).
- **Simplify `gsr_audio_render` in `firmware/cardputer/src/gsr_audio.c`** —
  split the 450-line per-sample loop into per-mode helpers and remove the 3×
  copy-pasted pink-noise generator.


Opportunistic (only when already editing these areas):

- Split mixed concerns in `visualiser/src/signal/analyzer.mjs` (peak
  label/exclusion bookkeeping + lazy secondary metric wrappers),
  `visualiser/src/ui/ui_street_view.mjs` (Leaflet map layer vs sidebar UI),
  and `visualiser/src/map/globe3d_view.mjs` (tour-to-graph sync + 3D peak
  popup).
- Gradually move older visualiser tests off `loadModule()` / `node:vm` onto
  `node:test` + direct `require()`, folding dated audit/refactor files into
  the matching module suites.
- Replace ad-hoc inline `style="..."` tweaks in `visualiser/index.html` and
  trim unnecessary `!important` overrides in `visualiser/styles.css`.
- Optionally group the experiment firmwares (`cardputer_sound/`,
  `cardputer_audio/`) under `firmware/experiments/` if top-level `firmware/`
  feels cluttered.

## Firmware architecture (structural refactor)

From a full read of `firmware/` (2026-09-13). The worthwhile items are done.
These were judged not worth doing (reasons kept so they don't get proposed
again).

**Decided against**


- **P3 — Split `biomap_session.c` (1092 lines).** Already divided into
  clear sections; moving them into separate files would change nothing about
  behaviour, and the file isn't host-tested, so only a compile would check
  the move.
- **P4, rest — move `WizardState` / `RfCalWizardState` to their own header.**
  ~50 lines, no payoff.
- **P6, rest — move `flipper/sound.h` melodies into `sound.c`.** Header-only
  `static inline` is harmless.

## Analysis ideas

- **Named Map Feature Associations & Corridor Profiles:** Extract `tags.name`,
  `tags.amenity`, `tags.shop`, and `tags.leisure` from the existing Overpass query
  (no new network requests). Correlate GSR peaks and baseline arousal directly with
  named streets (*"Kingsland High St"* vs *"Quiet Mews"*), prominent POIs/venues
  (*"Rio Cinema"*, *"Dalston Junction Station"*), and urban functional typologies.
  Automatically assign human-readable names to Arousal Places (`src/spatial/arousal_places.mjs`)
  via spatial consensus. The full proposal is
  `research/spatial_semantics_and_annotation_analysis_plan.md` (local only;
  also in git history before commit `1a7806a`).
- **Textual & Sentiment Analysis on User Annotations:** Run client-side NLP
  lexicon scoring (AFINN/VADER) on user peak labels (`analyzer.setPeakLabel`) to
  extract emotional **Valence** (pleasant vs unpleasant). Project onto the Russell
  Affect Circumplex ($\text{Arousal (GSR)} \times \text{Valence (Text)}$) to separate
  stress/fear from joy/excitement. Classify trigger keywords into 6 urban domains
  (traffic, acoustic, social, nature, architectural, physical) and calculate
  word-to-SCR-amplitude rankings. Details were in the same removed plan doc.
- Correlate GSR against the 868 and 915 MHz RF bands.
- **Fourth RF band — which frequency?** Parked: it needs new Flipper firmware,
  and the Flipper app gets no updates after version 2.1.0
  ([cardputer_port.md](cardputer_port.md#the-last-flipper-release)). The sweep
  is fixed at 815 / 868 / 915 MHz (`EM_SCAN_NUM_FREQS == 3`).
  `research/rf_319_investigation.md` (local only; also in git history)
  works through the
  mechanical cost of a 4th slot but assumes the band is 319 MHz — a
  North-American security-sensor frequency that would mostly read the noise
  floor on UK/EU walks. That choice was never tested against alternatives.
  How to pick it properly:
  - **Fix the regulatory domain first — this decides most of it.** EU walks →
    433.92 MHz ISM (key fobs, TPMS, weather stations, garage remotes, cheap
    telemetry) is the obvious prime candidate; 868 is already covered. Other
    EU options: 446 MHz PMR446, 380–400 MHz TETRA (emergency services, strong
    in cities), ~466 MHz POCSAG paging. US walks → 315 / 319 MHz.
  - **Wideband recon, no firmware change.** RTL-SDR + `rtl_power` sweep across
    ~300–928 MHz for an hour at 3–4 representative spots on a normal route
    (home, busy road, park, station). The spectrogram shows which bands
    actually light up locally and vary between locations.
  - **Shortlist 2–3 fixed frequencies** from where the recon shows real,
    location-varying activity — not a band pinned at the noise floor
    everywhere.
  - **Survey build (optional).** Temporarily swap the 3 fixed bands for the
    shortlist (or add a 4th slot) and log 3–5 real walks.
  - **Score each candidate offline:** dynamic range (p95−p5 of RSSI); spatial
    clustering (real hotspots vs white noise); correlation with the existing
    3 bands (want something *orthogonal*, not a copy of 868); and
    correlation / mutual information with GSR — the actual research question.
    Weigh against the sub-400 MHz hardware penalty: antenna mismatch raises
    the noise floor (~-76 vs -91 dBm) and forces the relaxed calibration
    ceiling noted in the 319 doc.
  - **Then** bump `EM_SCAN_NUM_FREQS` and follow the change-list in
    `rf_319_investigation.md` — it is frequency-agnostic apart from that ceiling.

## GPS pipeline architecture

High-level review of the GPS filter chain (`src/gps/gps_pipeline.mjs`,
`gps_cv_kalman.mjs`, `map_match.mjs`, orchestrated in
`src/map/manager/process.mjs`; overview in
`gps_filtering_pipeline.md`). The perf engineering is sound — these are
correctness / structure concerns. Promote to its own doc if picked up.

What was fixed, tested and rejected, or left alone is in
[`gps_filter_review.md`](findings/gps_filter_review.md).

### Open items

- **hAcc is too optimistic.** On real walks the chip's own accuracy estimate
  (`hacc_m`) is about 3–4× smaller than the real error, and there is a slow
  multipath drift that no filter can remove. The levers left are hardware /
  chip settings: the Super-S setting (now a firmware option, on by default —
  not yet measured on walks), a better antenna, or a dual-band receiver.
- **Fixed-stride `downsampleForDisplay`** — time-uniform and geometry-blind
  (drops corners, keeps redundant straightaway points). RDP + a max-vertex
  cap does the job better. The app now only uses `buildDrawPoints`;
  `GpsPipeline.downsampleForDisplay` has no callers left outside the tests
  (checked 2026-09-28), so it could simply be removed.

### Smaller notes

- **Potential:** the Kalman filter's Doppler velocity noise is still a
  pair of fixed guesses (`SPEED_SIGMA_MS` 0.3 m/s, `COURSE_SIGMA_RAD` 15°
  in `gps_cv_kalman.mjs`), not derived from data — today we only have a
  live accuracy metric ($hAcc$) for the position side. The M10Q's
  `UBX-NAV-PVT` message (class 0x01, id 0x07, 92-byte payload) carries
  `sAcc` (speed accuracy, mm/s, offset 68) and `headAcc` (heading
  accuracy, 1e-5 deg, offset 72) — no NMEA or `$PUBX` sentence carries
  either field, confirmed against the u-blox M10 SPG 5.10 Interface
  Description. With those, the velocity measurement could use the chip's
  own per-fix noise instead of the constants. Two real costs: (1) enabling it
  needs `CFG-MSGOUT-UBX_NAV_PVT_UART1` (key `0x20910007`) turned on (UART1
  output protocol mask in [gps_uart.c](../firmware/core/gps_uart.c) already
  leaves mixed NMEA+UBX `0003` enabled for boot `UBX-NAV-TIMEUTC` polls); (2) the live RX path
  ([gps_uart_flipper.c](../firmware/flipper/gps_uart_flipper.c)) is a single-byte-per-IRQ
  NMEA line accumulator with no binary-frame awareness outside the
  one-shot startup ACK/UNIQID reads — continuous NAV-PVT would need a real
  second state machine in that interrupt path to detect `0xB5 0x62` sync
  mid-stream without corrupting the interleaved NMEA lines. Then a CSV
  schema bump + visualiser parser/filter wiring on top. Worth doing if the
  fusion accuracy matters enough to justify touching the RX path; not
  attempted yet.
- **Full binary-only (UBX) GPS protocol — considered 2026-09-17, not
  recommended as scoped.** Idea: drop NMEA entirely on M10Q and read only
  binary `UBX-NAV-PVT` (+ `UBX-NAV-SAT` for the per-satellite/SBAS detail
  GSA/GSV currently provide), on the theory that less serial data would
  free main-thread time — e.g. to sample GSR more often. Investigated and
  the premise doesn't hold: GSR already runs as fast as it usefully can (ADS1115 converting at its
  860 SPS ceiling, read at ~500 Hz, `gsr_sensor.c`) on its own dedicated
  `GsrSensorWorker` thread, independent of the GPS main thread; and the
  CSV row rate is a fixed 10 Hz `EventTypeTick` in `biomap_session.c`,
  already rationed against GPS-parsing overrun by
  `GPS_RX_MAX_DRAIN_BYTES_PER_CALL`/`GPS_RX_MAX_LINES_PER_CALL`
  (`gps_uart.c`). Neither is CPU-starved by NMEA parsing today, so binary
  framing wouldn't change either rate. Real costs of going binary-only:
  trades NMEA's self-recovering line framing for sync-byte/length/checksum binary
  framing that can misalign on a single dropped byte (existing UBX code in
  `gps_uart.c` only does this for one-shot config ACKs today, never as a
  continuous per-IRQ parser); and needs its own watchdog rewrite (current
  one is NMEA-line-validity based). Only real payoff is unlocking
  `sAcc`/`headAcc` for the fusion idea above — better captured by the
  mixed NMEA+UBX approach already noted there (add one narrow binary
  parser alongside the working NMEA path) than by a full protocol cutover.
- `GpsPipeline.collectFixes` hand-copies 10 fields (deliberate, per the
  profiling comment) — a test asserting the filter stages only read those
  keys would stop the list rotting silently.

## Not priority

- **Server upload** — push live data on to a server (e.g. for a flight-radar
  link). The Flipper → browser half already exists as Live Stream / `live.html`;
  this is only the onward upload.
- **Physical form factor** — 3D-printed case. Cardputer: a
  replacement back ([hardware/case/](../hardware/case/README.md)), printed once
  on 11 December. It felt a bit loose, so the next print has two small tabs.
  First, try two spacers in the first print. Flipper: nothing yet.
- **Cardputer battery percentage curve** — `battery_pct()`
  (`firmware/cardputer/src/battery_rules.c`) uses a table measured on
  affix-kitty (19 Dec), not M5Stack's straight line from 3.3 V (0%) to
  4.10 V (100%), which read about 25 points high at 3.7 V. The battery fell
  in a straight line from 4.05 to 3.69 V; a walk costs about 0.1% a minute.
  The picture turns red under 20% (about 3.50 V), and `GPS + GSR` or
  `GSR Only` on a red battery asks first, with a warning sound that plays
  again at each recording start on a low battery. The run to empty
  (18–19 Dec) showed the first table (18 Dec) was far too gloomy at the bottom: from 3.60 V
  it still recorded face down for 11 hours, and a full battery lasts about
  29 hours. The charge from empty (19 Dec, 7 h 40 min from 3.18 V to
  full) gave the bottom: the Cardputer stops at about 3.2 V on the menu,
  3.40 V still has about 8% (2½ hours), 3.50 V about 19%. The new table is
  in the findings note, "Charge from empty", and in `battery_pct()`
  since 19 Dec (low warning moved from 3.68 to 3.50 V). Next: the battery
  guard (agreed 19 Dec): stop cleanly near empty on any screen except a
  recording (decided 26 Dec: the battery is never read during a recording;
  plan in the findings note, "Plan: stop before the battery is flat"). Later: other Cardputers' batteries to compare. The Cardputer has no fuel-gauge chip, so
  this is still only a voltage guess, and it reads high while charging over
  USB. See
  [the findings note](findings/cardputer_charge_detection_2026_12_11.md#measured-on-affix-kitty-18-december).
- **Cardputer sleeps when forgotten** — built 19 Dec
  (`firmware/cardputer/src/sleep_cardputer.cpp`): on the menu, on battery,
  an hour with no key → deep sleep; a key wakes it. Also from GPS + GSR,
  GSR Only, Diagnostics and Live Stream when not recording or connected. Passed `hw_test.py
  sleep` over USB on affix-kitty, and a real key woke it. Device checks owed: on battery, leave it
  on the menu for an hour (Battery Log off): screen stays dark, then a key
  starts it up; and the drain asleep (note the menu's reading, leave it
  asleep a day, read again), once straight from the menu and once after a
  recording. G0 wakes it too (checked 19 Dec: a normal start-up, not
  stuck waiting to be programmed). See
  [the findings note](findings/cardputer_charge_detection_2026_12_11.md#plan-stop-before-the-battery-is-flat-19-december-not-built).
- **Cardputer sleep: read each part's state back before sleeping** — the
  motion sensor does this since 19 Dec (`5b1c1ed`: it reports its power
  settings, and `hw_test.py sleep` fails unless it is in suspend; a build
  without the fix failed). Do the same, each with a deliberate break, in
  `sleep_cardputer_now()` and the hw_test sleep tests:
  1. Screen chip (ST7789): ask its power mode before and after the sleep
     command (M5GFX marks the ADV's screen readable, 3-wire). Untried.
  2. Sound chip (ES8311): read its two power registers, also when the
     sound was never used since switch-on (today the sleep code then skips
     it and assumes start-up left it off).
  3. GPS: the bytes it sent while it was meant to be asleep (the session
     code already logs "GPS silent (stayed asleep)"; call it before deep
     sleep too).
  4. The two wake wires (keyboard, G0) read high just before sleeping.
  Optional: the GSR chip's settings (its wires only open in a session; the
  session close already powers it down). Can't be read back, only measured:
  the speaker amplifier (biggest unknown), SD card, our board (always on).
- **Low-battery & sleep review fixes (19 Dec)** — bugs and design traps found
  in a review of `battery_cardputer.cpp`, `battery_rules.c`, `sleep_cardputer.cpp`,
  and the planned battery guard:
  - **Fixed 26 Dec, device checks owed** (tested only on a pretend device):
    1. Open GPS + GSR on a charger with a low battery, unplug, start a
       recording: the battery warning sound plays.
    2. Open GSR Only on a charger, unplug, leave it an hour: it sleeps.
    3. Leave it on the menu an hour, turning it face up now and then: it
       still sleeps, but not within a minute of turning it up.
    4. Charge for over an hour on the menu, unplug: it stays awake (it
       used to go to sleep at once).
  - **Stale `g_level_mv` & skipped NVS save if start-up is skipped after 1 test:**
    test 1 sets `g_level_mv` while `switch_on_known` is still `false`; after
    a long recording, `refresh_level()` bails out, skipping the NVS save and
    leaving `battery_cardputer_low_for_recording()` checking the hours-old
    boot voltage on a second recording in the same session.
  - **Sleep hygiene (minor):** explicitly disable internal RTC pulls on
    `key_pin` (G11) alongside G0 in `sleep_cardputer_now()`, refresh
    `last_battery_mv` before closing an idle session for sleep, and close
    `BatteryLog` on `Ctrl-Z` test sleep.
  - **Before building the battery guard:** see the four design constraints
    added to [the findings note](findings/cardputer_charge_detection_2026_12_11.md#plan-stop-before-the-battery-is-flat-19-december-not-built)
    (non-blocking ADC sampling instead of 128 ms `load_test_level(128)`,
    no way to see a charger in a session, weak-charger in-between dips / brownout
    risk on 240 MHz load tests below 3.40 V at start-up, and keeping
    "Battery empty: switch off and charge" visible long enough to read).
  - **Curve methodology:** don't invert the 19 Dec charge-from-empty curve
    directly into `PCT_TABLE` below 3.60 V (`(I_chg + I_dis) * R_int` rises
    near empty, CV tapers near full, and the charger switched at 12:08);
    once full, run an uninterrupted menu discharge with Battery Log on to
    measure the real discharge knee.
- **Cardputer charging check in the main firmware** — *Built (12 Dec), not
  yet tried on a Cardputer* (`firmware/cardputer/src/battery_cardputer.cpp`).
  The battery picture is in the main menu's header and, big, after the
  start-up animation; the first checks run during the animation (not
  while its bells ring), then only on the menu, at 240 MHz; the menu's
  screen goes off when left alone; Options > Battery Log saves the checks
  to the card. Device checks owed:
  - `python3 tools/hw_test.py battery` and `boot` (status line on time,
    motion rate kept during checks).
  - On battery, plugged in with the switch off ("Turn on"), switched on
    plugged in ("Charging"); the dips with the Bio Mapping board fitted,
    the GPS awake (on BioMapping-2C6C too: its battery dip sits close to
    the line).
  - Start-up: the animation stays smooth while the first checks run (the
    first 3 s with Sound off, about 2-5 s with Sound on, after the opening
    chime); the chime sounds right and loud enough, with no buzz or
    crackle from the speaker; the big battery view after it has the answer.
  - Whether drawing the animation changes the readings: on battery with
    Battery Log on, switch on and leave it to the menu without a key. The
    rows with `why` = `splash` ran during the animation. First look at
    their `readings`: a check needs 20 in every half to count (a menu check
    gets about 75); if the animation's frames take 18 ms or more, its
    checks get 3-7 and don't count, so the answer comes in the battery view
    instead. Those that count should match the menu's next rows within a mV
    or two in `dip_mv` and `batt_mv` (on BioMapping-2C6C too: there a
    shift of 2-3 mV would change the answer).
  - SWITCH OFF? from an old level now needs the battery last seen below
    3.95 V (was 4.0 V, too close to the 4.08 V charging line). After a
    walk, switched off, then plugged in and switched on next time: it should
    say FULL? or CHARGING, never "Turn on".
  - A key during a check: the menu reacts at once, no key lost.
  - The GPS on the menu while the speed switches for each check: `gps_lost`
    and `gps_full` stay 0 in GPS + GSR afterwards.
  - The menu screen going off after 20 s, any key bringing it back, never
    face down; once off, turning it face down and back up brings it back
    too.
  - Straight from a walk into Wi-Fi Files: the page's percentage is the
    level now, not the one from before the walk.
  - After a walk: "checking", then the right answer; how long the battery
    takes to settle (the rising hold is a 15-minute guess).
  - Battery Log: rows written, a new file after a power-off, nothing written
    while recording.
  - Calibration and Resistor Test: neither starts on a wall plug, both do on
    battery (on pager-bony, BioMapping-2C6C, too: its battery dip sits close
    to the line).
  Still open from the logger: a whole charge on logger 0.6/0.7, and the
  switch flipped while plugged in. Everything is in
  [cardputer_charge_detection_2026_12_11.md](findings/cardputer_charge_detection_2026_12_11.md#in-the-main-firmware).
- **Cardputer device health log (idea)** — one small file on the SD card,
  for example `/sd/biomapping/health.csv`, kept across recordings and
  power-ons. It would show slow trouble building up over weeks: an SD card
  getting slower or starting to fail, a battery wearing out, or a sensor
  giving odd readings. Today these figures only exist briefly. The USB
  status line (`firmware/cardputer/src/status_log_cardputer.cpp`) is seen
  only with a computer attached. Each recording's `# End` line keeps its own
  `overflows` and `flush_fails`. Nothing is carried from one session to the
  next, and nothing tracks the battery or unexpected restarts.
  - **When to write a line:** at each power-on, at the start and end of each
    recording, and every few minutes while recording.
  - **Start-up:** firmware version, why it restarted (power on, crash,
    watchdog or brownout, from `esp_reset_reason()`), and the battery
    reading.
  - **SD card:** card size and free space, the slowest write (`sd_peak`),
    write failures, and whether mounting failed or took long.
  - **Battery:** the reading at the start and end of each recording, how
    fast it fell per hour, and how long the device ran. Over weeks this
    shows a battery losing capacity. Turning it into percentages needs each
    Cardputer's own curve (see
    [cardputer_charge_detection_2026_12_11.md](findings/cardputer_charge_detection_2026_12_11.md#the-battery-percentage)).
  - **Measurements:** GSR read success and duplicates (`ok`, `dup`), the
    slowest I2C read (`i2c_peak`), the GSR bias and calibration noise
    already in the recording header, GPS time to first fix and lost bytes
    (`gps_lost`, `gps_full`), and the motion rate. Maybe the processor's
    own temperature too.
  - **If the card itself fails:** keep the last few start-up lines in the
    device's own flash (NVS) and copy them to the card once it works again,
    so a failing card still leaves a trace.
  - **Reading it:** fetch it with Wi-Fi Files like the recordings. Later, a
    "Device health" screen or a visualiser page could flag what's out of
    the ordinary: the slowest write creeping up, run time per charge
    falling, GSR read success under 99%.
  - **Size:** about 200 bytes a line, a few KB a day.
  - `Options > Battery Log` (`battery_log_cardputer.cpp`) already does part
    of this for the battery: each file's header records why it restarted
    and the battery reading it last saw.
- **Typographic long annotations (visualiser)** — peak labels can now hold long,
  sentence-length notes, but the display paths still assume a short tag: the
  graph renderer hard-truncates to 22 chars + "…"
  (`src/render/renderer_markers.mjs` ~L341), the map label caps text width at
  160 px on a single unwrapped line (`GSRLabelManager.textWidth` in
  `src/render/label_placement.mjs`), and the 3D globe label
  (`src/map/globe3d/`) and map-popup editor (`src/map/map_popups.mjs`) are
  single-line too. Render long notes as
  properly set, wrapped blocks of text — sensible measure, hyphenation/wrap,
  max width and line count — instead of one very long line or an arbitrary
  character cut.

- **Live view EDASymp (idea, not scheduled)** — use a *causal* (right-aligned
  window) EDASymp variant for the live follow-map so the trail has near-zero
  lag instead of the full metric's ~32 s centred-window lag. Add it as a NEW
  function (e.g. `SpectralEDA.computeCausalSeries`) and have only the live
  view consume it (mirror its `edasymp` onto packets in `feedLiveAnalyzer`,
  like tonic/phasic) — do NOT modify `computeSeries`/`posadaSignal`/
  `welchDensity`, so the main app's shipped, NeuroKit2-cross-checked EDASymp
  stays byte-identical. Optionally gate `_computeEDASymp()` in
  `src/signal/analyzer.mjs:analyze()` behind a flag the live view sets (default unchanged)
  to skip the redundant full computation. Accept: live EDASymp won't match the
  offline EDASymp for the same walk (it's time-shifted ~32 s) — fine for a
  live heat overlay, not for analysis. Rationale: EDASymp is per-sample,
  continuous, threshold-free and gait-immune (0.045–0.25 Hz band ≪ walking
  cadence) — the best-fit live arousal metric, better than phasic (which is
  mostly flat).

## Loose ends from closed investigations

Carried over from closed investigations
(`bluetooth_serial_investigation.md`, `visualizer_architecture_refactor_plan.md`,
`visualizer_rendering_perf_routes.md`). All but the Bluetooth one are kept
locally in `research/archive/`; all three are in git history (the
`docs/archive/` folder was removed in commit `1a7806a`). Primary objectives
are done; these are the optional follow-ups still worth doing.

### Firmware

- **Live Stream (BLE) on-hardware field validation** (from
  `bluetooth_serial_investigation.md` §10 Phase 3) — the only Live
  Stream phase left. On a real walk: battery endurance during active BLE
  broadcasting, Android Chrome reconnection when the phone display sleeps or
  goes in a pocket mid-walk, and packet-drop rates (`bt_telemetry` debug line
  already logs `bt_tx_peak_ms` / `bt_drop`).
- **Cardputer Wi-Fi Files: error line when leaving with a device still
  connected.** Pressing Esc while a Mac is still on the hotspot sometimes
  prints `E (…) wifi_init_default: netstack cb reg failed with 12308` just
  before `[WiFi] off` (3 of 9 tries on 28 Nov 2026). 12308 is
  `ESP_ERR_WIFI_STOP_STATE` ("Wi-Fi is stopping"): something seems to set up
  the network interface again while `wifi_files_stop()` runs
  `WiFi.softAPdisconnect(true)` then `WiFi.mode(WIFI_OFF)`. Harmless so far:
  Wi-Fi still goes off and the free heap comes back. To check: whether
  opening Wi-Fi Files or Live Stream straight afterwards still works, and
  whether disconnecting the connected devices first stops the error.

### Visualiser

- **Dense-track label collision profiling** (from
  `visualizer_rendering_perf_routes.md` §2.3) — `computeLabelPositions`
  in `src/render/label_placement.mjs` runs an O(N²) simulated-annealing pass
  (`ITERS = max(300, N*30)`, each iteration scanning all N boxes twice).
  Profile it on tracks with >100 peaks to decide whether the overlap checks
  need spatial partitioning.
