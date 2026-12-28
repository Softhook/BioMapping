# BioMapping 2

*Christian Nold, 2026*

BioMapping 2 records your Galvanic Skin Response — a measure of emotional arousal — mapped to your geographical location as you walk through an environment. 

It has three parts:

- **[The Hardware](#the-hardware)** — a custom skin-response sensor and a GPS wired to a Flipper Zero.
- **[The Firmware](#the-firmware)** — a C application on the Flipper Zero.
- **[The Visualiser](#the-visualiser)** — browser-based analysis and mapping suite.

## The Original Bio Mapping

The first Bio Mapping device (Christian Nold, 2004) was used in workshops with thousands of people across sixteen countries. Participants walked through an area wearing the device and then annotated the recorded data together, producing collective emotion maps. Results from those workshops are published online — the [Greenwich Emotion Map](http://emotionmap.net/), the [San Francisco Emotion Map](http://www.sf.biomapping.net/) and the [Stockport Emotion Map](http://stockport.emotionmap.net/) — and the approach is discussed in the book [*Emotional Cartography*](http://www.emotionalcartography.net/).

## Bio Mapping 2
Unlike most academic research around Galvanic Skin Response, which is bogged down in jargon and caught in cartesian dualism, this project takes a different path. The goal is a system that is technically rigorous while open for everyday community interpretation. While the old Bio Mapping process was great at getting people involved, it didn't provide the insight into what was happening inside the body and the technical rigour and legitimacy to defend the community data. 

Bio Mapping 2 is a high-fidelity successor that takes you much deeper into the body. It uses more sophisticated hardware and software to track nervous system responses and articulate a new vision of the mind-body. This new version aims to give communities a playful and rigorous tool to explore and tackle real-world issues like local planning, environmental stress, and civic change.

## Quick Start

1. **Build the hardware or talk to me** — gather the [components](#components) and follow the [wiring guide](docs/wiring_guide.md).
2. **Flash the app** — download `biomap.fap` from the [Releases](https://github.com/Softhook/BioMapping/releases) page and copy it to your Flipper's SD card, or build from `firmware/` with [`ufbt`](https://pypi.org/project/ufbt/).
3. **Record a walk** — unplug the device from any charger or computer ([why](#electrode-safety)), launch the Bio Mapping app on the Flipper, clip on the electrodes, and walk. Logs save to `/ext/biomapping/*.csv` on the SD card.
4. **Analyse & map** — drop your CSV into the [online visualiser](https://softhook.github.io/BioMapping/visualiser/) — no install needed.


---

# The Hardware

The device is a Flipper Zero running the Bio Mapping app, wired to a custom skin-response sensor circuit and a GPS module. It records to the Flipper's SD card as CSV.

![BioMapping 2 with the prototyping shield and the GSR circuit on the left and the GPS on the right.](docs/images/biomapping2.jpg)

## What It Records

| Stream | Sensor | Notes |
|---|---|---|
| **Galvanic Skin Response (GSR)** | Transimpedance amplifier + 16-bit ADS1115 ADC | Skin conductance in nanosiemens (nS) |
| **Location** | u-blox SAM-M10Q GNSS | About 1.5 m in open sky (datasheet); worse in streets with tall buildings. 4 fixes a second (GPS + Galileo + GLONASS + BeiDou) |
| **Environmental RF** | Flipper SubGHz radio | Band activity at 815 / 868 / 915 MHz |

Everything is logged to `/ext/biomapping/*.csv` at 10 Hz. A Live Stream mode sends GPS + GSR over Bluetooth instead of recording.

## Hardware Accuracy & Device Comparison

The GSR front-end is built to research-grade specification and measured against a precision metal-film resistor grid (6 kΩ – 9 MΩ, 0.1%). The results below are from the printed Cardputer board (rev G), measured on battery on 17 December 2026: [the data](docs/gsr_sweeps/gsr_test_affix-kitty_0004.csv), and [how it compares with the earlier hand-built prototype](docs/findings/gsr_sweep_new_board_2026_12_17.md). One board has been tested so far; `affix-kitty` on the graph is its name.

![BioMapping 2 GSR Error Curve](docs/images/error.svg)

Accuracy zones, with how much real-world data falls inside each (60 recordings with GPS, about 14 hours with the electrodes on):

- **≤ ±0.5%** — 10 kΩ – 1 MΩ (1,000 – 100,000 nS): 99.82% of data
- **≤ ±1.0%** — 10 kΩ – 5 MΩ (200 – 100,000 nS): 99.94%
- **≤ ±2.0%** — 10 kΩ – 9 MΩ (111 – 100,000 nS): 99.97%
- Below 100 nS (over 10 MΩ) the device reports an open circuit (electrodes disconnected / air).

| Device | Type / Price | ADC Resolution | Noise Floor | Accuracy / Error |
| :--- | :--- | :--- | :--- | :--- |
| [BIOPAC EDA100C + MP160](https://www.biopac.com/product/electrodermal-activity-amplifier/) | Lab Benchmark (~£8,000+) | 16-bit *(MP160 DAQ)* | 0.7 nS *(published sensitivity)* | Unknown |
| **[BioMapping 2](https://github.com/Softhook/BioMapping)** | **Custom Portable (~£250)** | **16-bit** *(Onboard ADS1115)* | **0.4 nS** typical, **1.6 nS** at most *(10 kΩ – 1 MΩ)* | **±0.5%** *(10 kΩ – 1 MΩ)* |
| [Empatica E4](https://support.empatica.com/hc/en-us/articles/202581999-E4-wristband-technical-specifications) | Clinical Wearable (~£1,350) *(discontinued)* | Not published *(0.9 nS per step)* | Unknown | Unknown |
| [Empatica EmbracePlus](https://www.empatica.com/embraceplus/) | Clinical Research Wearable (~£1,400+) | Not published *(~0.055 nS per step)* | Unknown | Unknown |
| [Shimmer3 GSR+](https://shimmersensing.com/product/shimmer3-gsr-unit/) | Research Wearable (~£650) | 12-bit *(Onboard MCU ADC)* | Unknown | ±3% to ±10% |
| [Movisens EdaMove 4](https://www.movisens.com/en/products/eda-and-activity-sensor/) | Ambulatory Research (~£800+ est.) | 14-bit | Unknown | Unknown |
| [BITalino EDA](https://www.pluxbiosignals.com/collections/bitalino/products/electrodermal-activity-eda-sensor) | Academic Toolkit (~£200) | 10-bit *(BITalino Core)* | Unknown | Unknown |
| [ProtoCentral tinyGSR](https://protocentral.com/product/protocentral-tinygsr-gsr-eda-digital-output-sensor-board-qwiic-stemma-qt/) | Maker Breakout (~£16) | 12-bit | Unknown | Unknown |
| [Grove GSR v1.2](https://wiki.seeedstudio.com/Grove-GSR_Sensor/) | Hobbyist Module (~£12) | Sensor Only | Unknown | Unknown |

> **Note on comparisons:** Most manufacturers don't publish detailed specifications, and the few that do test in different ways, so the numbers above aren't directly comparable. BioMapping's noise floor and accuracy were measured on the bench against precision resistors. ADC resolution is the figure most often published, and it's a rough guide to how carefully a device was built and what it was built for. Where a maker only gives the size of one measurement step (in nS), that is shown in brackets instead.

> **Published head-to-head test:** [Ronca et al. (2023)](https://doi.org/10.3390/s23135847) recorded 12 seated people for 4.5 minutes of rest wearing three devices at once: a Shimmer GSR3+ on the fingers (used as the reference), an Empatica E4 on the wrist, and a Fitbit Sense. They compared only the slow skin-conductance level, not individual responses. The E4 followed the Shimmer well (r = 0.68 across the group; a clear match in 10 of 12 people). The Fitbit did not (r = 0.41; a clear match in only 2 of 12), and it gives one value every 30 seconds with no raw signal. The study is small and seated, so it says nothing about how these devices pick up short responses or cope with walking.


## Components

**Core boards**
* **[Flipper Zero](https://flipperzero.one/)**
* **SparkFun u-blox SAM-M10Q GNSS Breakout** — GPS positioning. Integrated 15×15 mm ceramic patch antenna, 4 Hz updates with all four satellite systems.
* **Flipper Zero Prototyping Board** — mounts the ADS1115 and op-amp circuit.
* **ADS1115 Breakout Board** — 16-bit I²C ADC.

**Active components**
* 1× rail-to-rail dual op-amp (MCP602 / MCP6002 / MCP6042 or equivalent 3.3 V CMOS dual op-amp)

**Passive components** (all 0.1% tolerance metal-film resistors)
* 1× 56 kΩ — voltage divider
* 1× 10 kΩ — voltage divider
* 1× 47 kΩ — TIA gain / feedback
* 2× 4.7 kΩ — electrode safety (inline)
* 2× 100 nF (0.1 µF) ceramic capacitors — one power bypass, one feedback filter

**Biometric interface**
* GSR finger electrodes — biometric finger clips, or velcro strips with foil / copper tape.

## Electrode Safety

Only put the electrodes on someone while the device runs on its own battery. Unplug it from chargers, laptops and anything else connected to the mains first. The two 4.7 kΩ resistors limit the current the device itself can send through the skin, but they can't protect against a faulty or leaky charger, whose current could then reach the skin through the electrodes. Being plugged in also adds mains hum to the readings.

## GSR TransImpedance Circuit

![BioMapping 2 TIA GSR circuit schematic — power-supply bypass, 0.5 V reference buffer (op-amp B), transimpedance amplifier (op-amp A), and differential connection to the ADS1115 over the Flipper I²C bus.](docs/images/gsr_circuit.png)

The circuit uses both channels of a rail-to-rail dual op-amp: one as a buffered 0.5 V virtual-ground reference (V_ref), and one as a transimpedance amplifier (TIA) that converts skin current to a voltage read differentially by the ADS1115. Two 4.7 kΩ safety resistors protect the electrodes, and a 100 nF feedback capacitor acts as a hardware low-pass filter against 50/60 Hz mains hum.

Full step-by-step pin connections, op-amp pinout, and build phases are in **[`docs/wiring_guide.md`](docs/wiring_guide.md)**.

---

# The Firmware

The onboard firmware (written in C in `firmware/`) runs as an external application (`biomap.fap`) on the Flipper Zero. It acts as an active signal conditioning and synchronization engine, managing the ADC, the GPS module, and the SubGHz radio concurrently.

## What the Firmware Does

- **Real-Time Dynamic Auto-Ranging:** Human skin conductance spans several orders of magnitude across individuals and resting states (from under 500 nS to tens of thousands of nS). The firmware steps the ADS1115's Programmable Gain Amplifier (PGA) across four voltage ranges (from ±2.048 V down to ±0.256 V). A 4 ms settle-gate discards conversion transients during gain switches, and readings from every range are normalised to one common scale, so the output is continuous across gain changes (see the [calibrated wide-range error curve](#hardware-accuracy--device-comparison)).
Looking at other open-source and maker EDA devices whose firmware is available to inspect, almost none implement auto-ranging in firmware.

- **50/60 Hz Mains Hum Rejection:** Ambulatory electrodes pick up AC mains hum from power lines. The ADC uses a background thread to compute a 100 ms boxcar average to null 50 Hz, 60 Hz, and their harmonics (100 Hz, 120 Hz).
- **Multi-Sensor Synchronisation:**  Parses 4 Hz GNSS sentences from the u-blox SAM-M10Q over UART, paces SubGHz RF RSSI snapshots across 815/868/915 MHz without blocking biometric sampling, and streams over Bluetooth or writes to SD.

## Installing the App

A Flipper external app (FAP) for stock firmware; also runs on the API-compatible forks (Momentum, Unleashed, RogueMaster). Download `biomap.fap` from the [Releases](https://github.com/Softhook/BioMapping/releases) page, or build from `firmware/` with [`ufbt`](https://pypi.org/project/ufbt/).

Run the host unit tests with `./run_tests.sh` from `firmware/`.

## CSV Schema

[`docs/csv_schema.md`](docs/csv_schema.md) is the canonical, versioned definition of every column and sentinel value, shared by the device and both visualiser pages.

---

# The Visualiser

![BioMapping 2 Visualiser with the demo track loaded.](docs/images/screenshot.png)

The visualiser runs client-side in any modern browser with no server, installation, or build step required. You can launch it directly online:

👉 **[Launch BioMapping Visualiser Online](https://softhook.github.io/BioMapping/visualiser/)**

It provides two entry points:

- **Track Visualiser & Analysis** ([Online App](https://softhook.github.io/BioMapping/visualiser/) | [`visualiser/index.html`](visualiser/index.html)) — Load recorded `.csv` logs from the device to inspect waveforms, clean signals, detect SCR events, map emotional arousal in 2D or 3D, and generate collective emotion maps across participants.
- **Live Stream Visualiser** ([Online Live View](https://softhook.github.io/BioMapping/visualiser/live.html) | [`visualiser/live.html`](visualiser/live.html)) — Connects to the Flipper Zero in real time via Web Bluetooth to graph live biometric arousal and plot GPS movements as you walk. The same view is also built into the main app as the **Live** tab, next to Single and Collective.

## Available Methods & Pipeline

The visualiser provides a full suite of research-grade methods for ambulatory EDA signal processing and spatial analysis:

- **Signal Filtering & Motion Artefact Rejection:**
  - *Hampel / Median Filter* — Removes transient spikes and electrode loose-contact glitches.
  - *Butterworth Low-Pass* — 4th-order zero-phase filter to smooth high-frequency electrical fuzz and tremor.
  - *Zero-Phase Gait Filter* — 4th-order Linkwitz-Riley low-pass at 1.0 Hz, tuned to reject ~1.4–2.0 Hz walking-cadence ripple without ringing or genuine SCR amplitude loss.
- **Tonic / Phasic Decomposition:**
  - *Ultra Low-Pass (EMA)* — Exponential moving average baseline estimation with configurable time window (15–90 s).
  - *Moving Median* — Robust sliding-window baseline estimation.
  - *Trough Tracker* — 10th-percentile baseline follower.
  - *Matching Pursuit Deconvolution* — Greedy decomposition against a canonical Bateman SCRF kernel.
  - *SparsEDA* — Sparse deconvolution using multi-scale dictionary pursuit and active-set refinement.
  - *cvxEDA* — Convex optimisation jointly estimating cubic B-spline tonic drift and physiological sudomotor nerve impulses.
- **Peak Detection (SCR):**
  - *Full-Scan Trough-to-Peak (Default)* — Evaluates candidate peaks against minimum amplitude, SNR, and shape-quality criteria.
  - *Topographic Prominence* — Measures peak height relative to adjacent troughs, isolating compound responses riding larger rises.
  - *Driver Impulses* — Direct peak extraction from deconvolution and cvxEDA sudomotor nerve drivers.
- **Autonomic Indices & Derived Metrics:**
  - *Tonic SCL & Phasic SCR* — Separates slow baseline level from rapid emotional responses.
  - *Peak Density & Phasic AUC* — SCR frequency over time and cumulative phasic energy (Area Under the Curve).
  - *Arousal Index & Tri-Index* — Normalised multi-parameter arousal intensity metrics.
  - *EDASymp* — Spectral sympathetic tone index derived from low-frequency EDA dynamics.
- **Spatial & Collective Mapping:**
  - *Pedestrian GPS Filter Pipeline* — HDOP and fix-type gating, a constant-velocity Kalman filter with a Rauch-Tung-Striebel smoother (holding position while you stand still), optional road snapping, and smooth 10 Hz path reconstruction between fixes. Details in [`docs/gps_filtering_pipeline.md`](docs/gps_filtering_pipeline.md).
  - *Dual 2D/3D Rendering* — Toggle between interactive 2D maps and 3D globe terrain.
  - *Multi-Metric Path Colouring* — Dynamically colour paths by raw GSR, phasic arousal, tonic level, peak density, or RF field activity.
  - *Colour Gradients & Spreads* — Draw paths and Collective surfaces in one of seven gradients (all but green to red also work for red-green colour-blind people), and choose how the readings are shared out over the colours (Even, Trimmed, Balanced, Ranked, or Above and below usual).
  - *Spatial Hotspots & "Places"* — Stars mark each walk's strongest responses. In Collective view, "Places" outline the spots where arousal peaks cluster across the walks.
  - *Collective Emotion Topography* — Multi-track aggregation generating shared contour surfaces and arousal isolines across groups of participants.
  - *Environmental Layers* — Overlaid OpenStreetMap geometries (buildings, parks, water), Sentinel-2 NDVI satellite vegetation greenness, and tri-band RF fluid fields.

## Software & Algorithmic Accuracy

Detecting a genuine skin-conductance response (SCR) — separating it from sensor noise, walking motion, and baseline drift — is a well-studied problem in psychophysiology, with two established open-source reference tools: **NeuroKit2** (Python) and **Ledalab** (MATLAB/Octave), plus the peer-reviewed **cvxEDA** convex-optimisation model for decomposing skin conductance into its slow (tonic) and fast (phasic) components.

BioMapping ships its own detection pipeline — built to run entirely client-side, in the browser, on recordings made while walking outdoors — and checks it against those references on three grounds:

1. **A synthetic benchmark with a known answer.** Generated tracks carry SCR events at exactly known times and amplitudes, across a range of difficulty (evenly spaced, densely packed, overlapping bursts, and walking motion), so detection accuracy can be measured directly rather than inferred.
2. **Direct agreement on real recordings.** On clean, stationary recordings — the condition NeuroKit2 and Ledalab are designed for — BioMapping's output is compared peak-for-peak against theirs.
3. **A 62-track real-world field corpus.** Outdoor walking recordings totalling over 100,000 data points, to confirm the above holds up outside the lab.

**On the known-answer synthetic benchmark** (210 injected responses, evenly spaced through overlapping and compound), BioMapping's detectors sit at the strong end of recall, precision, and timing accuracy:

| Detector | Recall | Precision | F1 | Mean timing error |
|---|---:|---:|---:|---:|
| **BioMapping Full-Scan** (production default) | 93.3% | 100.0% | 0.966 | 0.029 s |
| **BioMapping Prominence** | 95.2% | 100.0% | 0.976 | 0.032 s |
| NeuroKit2 (default) | 83.8% | 84.2% | 0.840 | 0.035 s |
| Ledalab CDA (literature-tuned) | 81.9% | 88.7% | 0.851 | 0.524 s |

Harder synthetic tests show a weak spot: heavy noise, or a slow breathing wave taller than the detector's 0.045 µS limit, makes it report false peaks. [`docs/eda_benchmark.md`](docs/eda_benchmark.md) gives the figures.

**On real, clean stationary recordings**, agreement with NeuroKit2 is close to total — BioMapping's Prominence detector matches 161 of NeuroKit2's 163 peaks within ~60 ms, and also reports dozens of smaller ones that NeuroKit2's relative threshold leaves out.

**The standout result is cvxEDA.** BioMapping's from-scratch JavaScript port of the convex-optimisation solver reproduces the published Python reference implementation's output essentially exactly — on the full 62-track field corpus, 99.3% of 5,826 detections matched with a mean timing difference of 0.003 seconds — entirely in-browser, with no Python, MATLAB, or server backend required.

**Where BioMapping is built differently** is ambulatory use: NeuroKit2 and Ledalab are designed for seated laboratory sessions, so BioMapping adds a zero-phase motion filter tuned to footstep cadence and a noise-floor gate for sensor dropouts, neither of which a stationary-recording toolbox needs. On a synthetic walking benchmark with the gait filter enabled, BioMapping recovers 100% of injected responses at 94.7% precision.

 Methodology is in [`docs/eda_benchmark.md`](docs/eda_benchmark.md).

---

# Contributing

Bug reports, hardware build notes, and pull requests are welcome. A few things to know before you submit:

**Firmware (C — `firmware/`)**
- Run the host tests before opening a PR: `./run_tests.sh` from the `firmware/` directory.
- Each device has its own firmware version number: `fap_version` in `firmware/application.fam` (Flipper) and `custom_firmware_version` in `firmware/cardputer/platformio.ini` (Cardputer). Raise it for each release. Every recording's `# Firmware` line carries it, with the git commit it was built from (see [`docs/csv_schema.md`](docs/csv_schema.md)).
- The app targets the Flipper Zero SDK via [`ufbt`](https://pypi.org/project/ufbt/); keep changes compatible with stock firmware and the API-compatible forks (Momentum, Unleashed, RogueMaster).

**Visualiser (JavaScript — `visualiser/`)**
- The app is plain ES modules with no build step. Run `npm ci` once to install dev tools, then:
  - `npm test` — Node test runner
  - `npm run lint` — [Biome](https://biomejs.dev/) linter (also runs on every PR via CI)
  - `npm run lint:deps` — checks module dependencies with [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) (e.g. no circular imports)
  - `npm run typecheck` — [TypeScript](https://www.typescriptlang.org/) checks the JavaScript against its JSDoc comments (`@param`, `@returns`, `@typedef`). Nothing is compiled; the shared data shapes are in `visualiser/types/`
  - `npm run format` — auto-format with Biome
  - `npm run check` — lint, dependency check, type check and tests in one go
- CI runs lint, the dependency check, the type check and tests automatically on every push to `main` and on every pull request.
- Run `git config core.hooksPath .githooks` once per clone to enable a pre-commit hook that auto-formats/lints staged visualiser files with Biome, so CI's lint step doesn't fail on something that could have been caught locally.

**Docs & CSV Schema**
- [`docs/csv_schema.md`](docs/csv_schema.md) is the canonical schema shared by the firmware and both visualiser pages — update it whenever the CSV format changes.
- New `docs/` files for proposals or research notes are welcome.

Open an issue first if you're planning a significant change — especially to the sensor circuit, the signal processing pipeline, or the CSV schema — so we can discuss it before you invest the time.

---

# Licence

Bio Mapping is open for community, artistic, and educational use under the **Bio Mapping Community Licence 1.0**.

In short: You are free to build your own Bio Mapping devices for personal use, research, and workshops (including charging participants for materials). You cannot manufacture or sell Bio Mapping hardware or software commercially without written permission. See [LICENCE.md](LICENCE.md) for full details.
