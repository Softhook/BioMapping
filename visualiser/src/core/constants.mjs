/**
 * Shared constants for the Bio Mapping GSR analyser.
 * Single source of truth for magic numbers scattered across files.
 */

export const GSR_CONST = {
  // ── Graph layout (p5.js canvas) ──────────────────────────────────────────
  MARGIN: { top: 22, bottom: 10, left: 70, right: 35 },

  TIMELINE_HEIGHT: 22, // Overview timeline bar height (px)
  TIMELINE_GAP: 12, // Gap between main graph and timeline (px)

  ZOOM_MIN_DURATION: 2.0, // Shortest viewport duration (seconds)
  DRAW_MAX_VERTICES: 1500, // Max vertices before sub-sampling curves
  SPLINE_THRESHOLD: 600, // Below this count use spline, else linear

  // ── Contour / collective surface ─────────────────────────────────────────
  CONTOUR_MAX_POINTS: 20000, // Target max points for IDW interpolation

  // ── GPS filter defaults ──────────────────────────────────────────────────
  // NOTE: maxHdop here (3.0) is a post-processing analysis filter. The firmware
  // applies no record-time HDOP gate — it logs everything with a plausible fix,
  // and the analyser filters for quality non-destructively.
  // See docs/csv_schema.md for the rationale.
  // The Response delay is not a GPS setting: it is one value per project
  // (AppState.responseDelay, limits in signal/response_delay.mjs).
  GPS_DEFAULT: {
    maxHdop: 3.0,
    maxSpeed: 3.0,
    rdpTolerance: 0,
    downsample: false,
    trackWeight: 5,
  },

  // ── OSM enrichment radii ─────────────────────────────────────────────────
  // The Overpass fetch bbox is buffered by max(osmRadius, snapRadius) + 50 m
  // (GSRStorage.enrichmentBufferM).
  ENRICHMENT_DEFAULT: {
    osmRadius: 50, // m — fixed feature search radius around each sample; also the NDVI buffer
    distCap: 150, // m — "distance to…" metrics are measured out to here; further is "none nearby"
    snapRadius: 25, // m — default for #gpsSnapRadius (road-snapping / junction-passage radius)
  },

  // ── GSR filter defaults ──────────────────────────────────────────────────
  // The default detector (full-scan trough-to-peak) gates on amplitude
  // (peakThreshold), Min SNR (shapeMinSnr) and composite quality
  // (minPeakQuality) only — the literature SCR criteria. Both extra gates ship
  // at recall-oriented values: Min SNR 2.5 is a light noise guard that mostly
  // matters when the LPF is lowered/off, and Min Peak Quality ships off (0).
  // Raise either per recording when precision matters more than recall.
  GSR_DEFAULT: {
    // Artifact removal: Hampel MAD outlier rejection. Off by default (0s window).
    // Replaces isolated non-physiological spikes without blunting true SCR peaks.
    medianSize: 0,
    // Butterworth low-pass smoothing (NeuroKit-style, 4th-order zero-phase).
    // Off by default (0s). Can run simultaneously alongside the Gait Filter.
    lpfWindow: 0,
    // On by default: zero-phase 4th-order Linkwitz-Riley filter at 1.0Hz
    // (GSR_CONST.GAIT_FILTER) specifically tuned to reject ~1.4-2.0Hz walking-gait
    // artefacts without ringing or genuine SCR peak amplitude loss.
    useGaitFilter: true,
    // Off by default: detect and bridge sensor-disconnect dropouts.
    repairGsrDisconnects: false,
    tonicMethod: 'lpf',
    tonicWindow: 45,
    peakThreshold: 0.045,
    shapeMinSnr: 2.5,
    minPeakQuality: 0.0,
    peakDensityWindow: 30,
    hotspotPercentile: 0.02,
    useDeconvolution: false,
    useSparsEDA: false,
    usePeakProminence: false,
    useCvxEDA: false,
  },

  // Valid #tonicMethod options. Imported CSVs/presets carrying anything else
  // (e.g. the retired 'dwt') fall back to GSR_DEFAULT.tonicMethod.
  TONIC_METHODS: ['lpf', 'median', 'percentile'],

  // ── Gait low-pass filter (useGaitFilter toggle) ──────────────────────────
  // A zero-phase 4th-order Linkwitz-Riley filter at 1.0Hz - GSR_DEFAULT.useGaitFilter's
  // replacement for the box average, on by default. Not user-adjustable:
  // 1.0Hz LR4 (cascaded two 2nd-order Butterworth passes, Q = 0.7071) eliminates
  // walking-gait ripple, preserves true SCR amplitude, and eliminates the
  // underdamped resonance and ringing of standard Butterworth filters.
  GAIT_FILTER: { cutoffHz: 1.0, type: 'lr4', order: 4 },

  // ── SCR deconvolution (Benedek & Kaernbach, 2010) ────────────────────────
  // Bi-exponential (Bateman) SCRF kernel parameters. When useDeconvolution is
  // enabled, AnalyzerDeconv.runDeconvolutionPipeline() runs ONE global
  // nonnegative deconvolution of the whole phasic trace against this kernel,
  // recovering a sparse driver signal. Each driver impulse becomes a peak
  // directly (replacing the default detector for that analysis run), with
  // shape metrics (rise time, half-recovery, skew, FWHM) derived analytically
  // from the kernel rather than measured per-event — this is intentional and
  // matches the published method: fixing one canonical response shape per
  // recording is what makes amplitude the only free parameter, which is what
  // makes overlapping/superposed SCRs separable in the first place. The
  // reconvolved, superposition-resolved signal (phasicClean) replaces
  // this.phasic and feeds all downstream continuous metrics (AUC, temporal
  // density, arousal index).
  SCRF: {
    tauSlow: 2.0, // Decay (slow) time constant (s) — Benedek & Kaernbach Table 1
    tauFast: 0.75, // Rise (fast) time constant (s)
    // Kernel duration (s). Was 5.0 ("<8% residual at 5s" — that figure was
    // wrong; verified analytically, the kernel is still at ~24% of its peak
    // height and ~13% of its total mass is truncated at a 5s cutoff with
    // tauSlow=2.0). 10.0 = 5*tauSlow, matching the paper's convention and
    // bringing the truncated tail below ~1%. Must actually reach
    // buildSCRFKernel() — see deconvolve()'s opts.kernelSec.
    kernelSec: 10.0,
    // Max matching-pursuit iterations — this is a GLOBAL, whole-track budget
    // (one deconvolve() pass per analyze() call, not per-peak), so it must
    // scale with recording length/density. Measured on a 920s/9200-sample
    // busy walking track: natural convergence (residual < convTol) occurred
    // at 424 iterations, in ~3ms even with a 2000 cap — so 2000 is a
    // generous ceiling that's expected to rarely bind, not a value tuned to
    // this one recording. A value in the 30-50 range (left over from an
    // earlier per-peak ±5s-window design) silently truncates long/busy
    // tracks well before convergence, discarding genuine SCRs with no
    // indication anything was cut short — always check `iterations` in the
    // return value against maxIter if tuning this further.
    maxIter: 2000,
    lr: 1.0, // Atom amplitude scale (1.0 = full subtraction)
    // Stop when residual max < this (µS). MUST stay below impulseThreshold —
    // matching pursuit quits as soon as the residual drops below convTol, so
    // if convTol were >= impulseThreshold (as it briefly was: 0.01 vs 0.005)
    // MP would terminate before ever producing driver energy in the
    // [impulseThreshold, convTol) band, silently capping sensitivity below
    // what impulseThreshold (and, transitively, the user's peakThreshold
    // slider) implies is achievable — an unannounced, mode-dependent
    // asymmetry versus the raw detectors, where the same slider isn't limited
    // this way. Set comfortably below impulseThreshold, not just under it,
    // so genuine impulses right at the threshold aren't clipped by residual
    // noise sitting near the boundary.
    convTol: 0.002,
    impulseThreshold: 0.005, // Min driver amplitude for an impulse (µS)
    minImpulseGapSec: 0.5, // Min gap between impulses (s)
    // cvxEDA-specific overrides for the same driver-candidate scan, tuned
    // separately from matching-pursuit's values above (swept with
    // tests/manual/neurokit_compare/sweep_cvxeda_driver.js):
    // cvxEDA's convex-relaxation driver has different noise statistics than
    // MP's greedy one, so inheriting MP's 0.5s minGap/apexWin cost precision
    // for no recall benefit. Swept against all 10 synthetic scenarios (3
    // seeds, 510 true SCRs) plus 6 real reference tracks: F1 0.641→0.688,
    // false positives 482→372, amplitude r 0.859→0.900, for a ~1pp recall
    // cost (91.8%→90.8%) — and on the clean 4-scenario suite specifically,
    // recall is unchanged (88.1%) while compound-burst recall (the Decision
    // Rule's specific regression check) improved (29/36→30/36), so the
    // recall cost is concentrated in the noisy/gait/walking scenarios, not
    // the clean or compound ones. impulseThreshold itself barely matters in
    // the swept range (0.002-0.05µS) — minImpulseGapSec and the apex search
    // window are what drive the improvement. Falls back to the
    // matching-pursuit values above if unset (see analyzer.mjs's cvxEDA
    // branch), so removing these two keys exactly restores that behaviour.
    cvxMinImpulseGapSec: 0.8,
    cvxApexSearchHalfWinSec: 1.0,
    // Minimum resolved-apex value (µS) for a gated impulse to be treated as
    // a genuine local rise in the original phasic signal, not just a
    // driver-domain artefact — see runDeconvolutionPipeline()'s gating
    // comment in analyzer_deconv.mjs. Deliberately far below impulseThreshold; this
    // only rejects near-zero apexes, not small-but-real ones.
    minApexVal: 0.001,
    // SparsEDA-specific defaults (production; strictReference: true keeps the
    // paper's laboratory settings). The input is the tonic-subtracted phasic,
    // run with a zero baseline. epsilon is the lasso's stop on the ABSOLUTE
    // L2 residual of a whole 70 s window (560 samples at 8 Hz): 1.0 meant an
    // RMS of ~0.04 µS, so windows of ordinary 0.05-0.3 µS responses stopped
    // after one or two atoms and whole stretches went unmodelled. It is now
    // per track: NoiseMult · √560 · σ̂_noise clamped to [sparsedaEpsilon,
    // sparsedaEpsilonCap], σ̂ measured after the gait filter — see
    // GSRAnalyzer._sparsedaEpsilon. Chosen on ground truth (neurokit_compare/
    // check_ground_truth, 45 synthetic tracks, gait filter on) and confirmed on
    // a second held-out seed set: F1 0.80 / 0.81 vs 0.70 for a fixed 0.1 and
    // 0.78 for the best fixed value (0.75). Multipliers of 16+ lose recall.
    // Real walks can measure several times noisier than any synthetic track;
    // the cap keeps them inside the validated range. Kmax 240
    // (was 120) lets dense walking windows converge — at 120 the fit sat
    // 20-30% under the phasic; 480 over-fits and is ~10x slower. dminSec-
    // suppressed atoms are merged into their kept neighbour, not dropped.
    sparsedaKmax: 240,
    sparsedaEpsilon: 0.1, // floor
    sparsedaEpsilonNoiseMult: 8,
    sparsedaEpsilonCap: 1.0,
    sparsedaDminSec: 0.25,
    sparsedaRho: 0.0,
    deconvAlgorithm: 'matching_pursuit', // 'sparseda' | 'matching_pursuit' | 'cvxeda'
  },

  // ── cvxEDA Convex Optimization Decomposition (Greco, Citi et al., 2016) ─
  // Faithful port of the reference cvxEDA.py `qp` path: the identical QP
  // (½‖Mq+Cd+Bl−y‖² + α·1ᵀAq + ½γ‖l‖²  s.t. Aq ≥ 0) solved by the same
  // algorithm CVXOPT uses — a Mehrotra predictor-corrector primal-dual
  // interior-point method — with a direct banded/Schur factor for each
  // Newton step's KKT system.
  CVXEDA: {
    tauSlow: 2.0, // Bateman slow decay τ (s) — reference default tau0
    tauFast: 0.7, // Bateman fast rise τ (s) — reference default tau1 (Greco et al. 2016 / NeuroKit)
    deltaKnotSec: 10.0, // Tonic cubic B-spline knot spacing (s)
    // L1 weight on the driver (the reference / NeuroKit default is 8e-4).
    // NOT a sample-rate correction: the data term and 1ᵀp both scale with
    // the number of samples, so the fit-vs-sparsity trade-off is independent
    // of fs (checked: synthetic SCRs recover the same amplitudes at 10 and
    // 25 Hz for a fixed α). 2e-3 is this project's own, stronger sparsity
    // choice. Raise it to merge more ripple into fewer events, lower it
    // towards 8e-4 to keep more small SCRs.
    alpha: 2e-3,
    gamma: 1e-2, // L2 weight on tonic spline smoothness
    maxIter: 50, // Newton iteration cap. Real tracks converge in ~10-25;
    // this is headroom, not a tuning knob.
    tol: 1e-10, // Duality-gap (μ) convergence threshold, analogous to
    // CVXOPT's reltol.
  },

  // ── CSV parsing keywords ─────────────────────────────────────────────────
  // NOTE: bare 't' was removed — it false-matched lat, alt, sats, fix_type,
  // speed_kts. 'timestamp' and 'time' already cover all common time columns.
  TIME_KEYWORDS: ['time', 'sec', 'timestamp', 'millis', 'ms'],
  GSR_KEYWORDS: [
    'gsr',
    'eda',
    'conductance',
    'resistance',
    'res',
    'us',
    'raw',
    'micro',
    'ohms',
    'val',
  ],

  // Canonical CSV columns mirroring docs/csv_schema.md
  CSV_COLUMNS: [
    'timestamp',
    'lat',
    'lon',
    'hdop',
    'pdop',
    'sats',
    'fix_type',
    'speed_kts',
    'course_deg',
    'gsr_raw',
    'hacc_m',
  ],

  // Optional Cardputer BMI270 motion columns (docs/csv_schema.md "Motion Columns"):
  // 3-axis accelerometer averages in mg (1000 ≈ 1 g, +z out of screen) and
  // 3-axis gyroscope averages in deg/s. Absent on Flipper recordings.
  MOTION_COLUMNS: [
    { field: 'ax_mg', digits: 0 },
    { field: 'ay_mg', digits: 0 },
    { field: 'az_mg', digits: 0 },
    { field: 'gx_dps', digits: 2 },
    { field: 'gy_dps', digits: 2 },
    { field: 'gz_dps', digits: 2 },
  ],

  // ── Unit conversion thresholds ──────────────────────────────────────────
  RESISTANCE_MIN_AVG: 50000, // Average above this → resistance (Ohms)
  MICROSIEMENS_MIN_AVG: 100, // Average above this but ≤ threshold → µS/1000
  MICROSIEMENS_MAX_AVG: 50000,
  // The highest reading the device treats as real skin: GSR_VALID_MAX_NS in
  // firmware/core/gsr_sensor.h (75 000 nS). test_firmware_csv_contract.js
  // checks the two agree. Above it the electrodes are touching each other,
  // or there is a wiring fault.
  GSR_VALID_MAX_US: 75,
  // The "# Mode:" header name of the device's radio mode, which records no
  // GSR (firmware biomap_mode_name(), BioMapModeGpsOnly; checked by
  // test_firmware_csv_contract.js).
  GPS_RF_MODE: 'GPS + RF',
  GSR_ONLY_MODE: 'GSR Only',
  // Hard ceiling for a single SCR amplitude, used by the prominence detector's
  // artefact guard (see PeakDetectors.prominenceNMS). Real SCRs in even the most
  // reactive subjects rarely exceed ~5 µS; 20 µS is 4× that and gives
  // comfortable headroom for unusual recordings without admitting sensor
  // artefacts. Electrode disconnects, motion artefacts and ADC rail-hits
  // routinely produce spikes of hundreds of µS — the prominence detector is
  // uniquely vulnerable to these because it identifies peaks by local shape
  // (prominence), not absolute level, so a physically massive spike is simply
  // a very prominent peak. The trough-to-peak detector avoids the problem
  // because the LPF and peakThreshold clip spikes before detection; prominence
  // has no such implicit ceiling and requires this explicit hard cap.
  MICROSIEMENS_MAX_SCR: 20,

  // ── Peak detection ──────────────────────────────────────────────────────
  // Minimum gap between accepted peaks (seconds) — an SCR refractory period.
  // Boucsein (2012) puts the minimum resolvable inter-SCR interval at ~1–2 s;
  // 1.3 sits at the recall-leaning end of that while still suppressing the
  // tail-ripple clustering that a looser 1.0 s lets through on busy tracks
  // once the amplitude/SNR/quality gates are relaxed (median inter-peak
  // interval drops well below 2 s there — not physiologically distinct
  // bursts). Lower it further for maximum sensitivity; raise it for a
  // stricter NS-SCR census.
  PEAK_MIN_GAP: 1.3,
  PEAK_RECOVERY_BREAK: 0.1, // Break threshold for recovery search
  // Prominence detector (PeakDetectors.prominenceNMS, GSR_DEFAULT.usePeakProminence): trailing
  // window (s) over which the phasic minimum is taken for the artefact-ceiling
  // baseline-amplitude check. Long enough to see under a stacked burst of SCRs
  // to the pre-burst level, short enough not to reach back to an unrelated
  // earlier trough.
  PEAK_PROMINENCE_BASELINE_SEC: 8,

  // ── Peak shape constants ─────────────────────────────────────────────────
  // No rise/half-recovery/skew *rejection bounds* here on purpose: they
  // preferentially dropped the compound-burst and rising-edge SCRs the
  // default full-scan detector exists to recover, and the skew ratio was
  // miscalibrated for LPF'd ambulatory data. These are used by the
  // detectors: MAX_RISE_TIME bounds the onset walk-back in full-scan /
  // prominence / the deconvolution curve scan; MIN_SNR is the Min SNR
  // fallback; QUALITY_WEIGHTS feed the composite quality score
  // (PeakShape.computePeakQuality), whose own ideal-range breakpoints are inline
  // literals, not these constants.
  PEAK_SHAPE: {
    MAX_RISE_TIME: 4.0, // Max onset→peak (s) — onset walk-back search bound
    MIN_SNR: 2.5, // Min signal-to-noise ratio fallback — must match GSR_DEFAULT.shapeMinSnr
    QUALITY_WEIGHTS: {
      // For composite quality score (0–1)
      amplitude: 0.2, // Higher amplitude = more confident
      riseTime: 0.15, // Rise time in ideal range
      recoveryTime: 0.15, // Recovery time in ideal range
      skewness: 0.15, // Fast rise, slow recovery = classic SCR shape
      onsetSlope: 0.1, // Steepness of rise
      snr: 0.15, // Signal-to-noise ratio
      decaySlope: 0.1, // Recovery must be present
    },
  },

  // ── Graph view metric definitions ───────────────────────────────────────
  // Selectable series for the single-graph view. 'phasic' (SCR) is the
  // discrete/thresholded default; 'phasicAUC' and 'arousalIndex' are
  // continuous, threshold-independent alternatives that resolve the
  // "thresholding dilemma" and "superposition problem". 'tonic' (SCL) and
  // 'peakDensity' (NS-SCR rate) round out the set. 'phasicDriver' is
  // detector-dependent (deconvolution / cvxEDA only). (EM Fog is not offered as
  // a graph view — the map/globe still colour by it.)
  LOWER_GRAPH_MODES: {
    tonic: {
      label: 'Tonic (SCL)',
      unit: 'μS',
      decimals: 4,
      colorVar: '--color-tonic',
      colorDefault: '#a30091',
      showPeakOverlay: false,
      allowNegative: false,
    },
    phasic: {
      label: 'Phasic (SCR)',
      unit: 'μS',
      decimals: 4,
      colorVar: '--color-phasic',
      colorDefault: '#008f3c',
      showPeakOverlay: true,
      allowNegative: false,
    },
    peakDensity: {
      label: 'Peak Density',
      unit: '/min',
      decimals: 1,
      colorVar: '--color-peak-density',
      colorDefault: '#e59e00',
      showPeakOverlay: false,
      allowNegative: false,
    },
    phasicAUC: {
      // Base label; ' (ISCR)' is appended at render time when the series
      // integrated the deconvolved driver (analyzer.phasicAUCIsISCR).
      label: 'Phasic AUC',
      unit: 'μS·s',
      decimals: 3,
      colorVar: '--color-phasic-auc',
      colorDefault: '#0099aa',
      showPeakOverlay: false,
      allowNegative: false,
    },
    // The sparse sudomotor driver (analyzer.phasicDriver) — the burst signal
    // the deconvolution / cvxEDA models recover *before* the SCRF shape smears
    // each impulse into a response, and the series computePhasicAUC integrates
    // to produce Phasic AUC (ISCR). Only populated while a deconvolution or
    // cvxEDA detector is active; GSRUI.syncGraphViewDetectorOptions() disables
    // the dropdown option (and falls back to 'signal') in the other modes, so
    // the plot never has to handle an empty series here. Peaks are marked as
    // dots on the curve at their own time (showPeakOverlay:false) — each dot is
    // one SCR's originating impulse.
    //
    // unit/decimals below are the matching-pursuit default (µS — matching-
    // pursuit amplitude-matches its atoms directly to the phasic curve, so its
    // driver really is µS, sample-rate-independent) and are a fallback only.
    // The two detectors' drivers are NOT the same physical quantity — see
    // DRIVER_UNIT_BY_ALGORITHM below — so the renderer picks the display unit
    // from analyzer._driverAlgorithm at draw time rather than trusting this
    // static value blindly.
    phasicDriver: {
      label: 'Sudomotor Driver (ISCR)',
      unit: 'μS',
      decimals: 4,
      colorVar: '--color-phasic-driver',
      colorDefault: '#c2410c',
      showPeakOverlay: false,
      allowNegative: false,
    },
    arousalIndex: {
      label: 'Arousal Index',
      unit: 'z',
      decimals: 2,
      colorVar: '--color-arousal-index',
      colorDefault: '#7b00cc',
      showPeakOverlay: false,
      allowNegative: true,
    },
    triIndex: {
      label: 'Tri Index',
      unit: 'z',
      decimals: 2,
      colorVar: '--color-tri-index',
      colorDefault: '#6366f1',
      showPeakOverlay: false,
      allowNegative: true,
    },
    // EDASymp (0.045–0.25 Hz) spectral sympathetic index — Posada-Quintero &
    // Chon (2016), NeuroKit2's nk.eda_sympathetic('posada2016'). A standalone
    // frequency-domain arousal metric (µS² band power), computed from the raw
    // signal by SpectralEDA (src/signal/spectral_eda.mjs) and independent of
    // the filter/detector sliders.
    edasymp: {
      label: 'EDASymp',
      unit: 'μS²',
      decimals: 4,
      colorVar: '--color-edasymp',
      colorDefault: '#0e7490',
      showPeakOverlay: false,
      allowNegative: false,
    },
    // Cardputer BMI270 motion sensor (MotionImu, src/gps/motion_imu.mjs):
    // dynamic acceleration (|a| − 1 g, in mg), coloured by walking / handling /
    // still state with step markers when zoomed in. Disabled on non-motion files.
    motion: {
      label: 'Motion',
      unit: 'mg',
      decimals: 0,
      colorVar: '--color-steps',
      colorDefault: '#2563eb',
      showPeakOverlay: false,
      allowNegative: true,
    },
    // Pulse and step rates (HeartRate, src/signal/heart_rate.mjs). Steps come
    // from the motion sensor when present, or from the GSR ripple otherwise.
    heartRate: {
      label: 'Pulse & steps',
      unit: '/min',
      decimals: 0,
      colorVar: '--color-heart',
      colorDefault: '#be123c',
      showPeakOverlay: false,
      allowNegative: false,
    },
    // SparsEDA rise speed — Phasic SCR amplitude coloured by how quickly each
    // response rose, relative to typical for its size (see ResponseDynamics).
    responseDynamics: {
      label: 'Rise Speed',
      unit: 'μS',
      decimals: 3,
      colorVar: '--color-response-dynamics',
      colorDefault: '#f97316',
      showPeakOverlay: true,
      allowNegative: false,
    },
  },

  // Display unit for the 'phasicDriver' graph view, keyed by
  // analyzer._driverAlgorithm — the two detectors' "driver" arrays are not
  // the same physical quantity, so one shared label would misrepresent one
  // of them. Matching pursuit fits atoms whose peak height is amplitude-
  // matched directly to the phasic curve, so its driver is µS and sample-
  // rate-independent, same convention as Phasic.
  //
  // cvxEDA's driver is p = A·q — the coefficient of the discretised Bateman
  // ARMA's A operator (cvxeda.mjs), whose bilinear-transform coefficients
  // carry a built-in ~1/Δt gain (Δt = 1/sampleRate) that the phasic-
  // producing M operator doesn't. Confirmed empirically: resampling the same
  // event at 5/10/20 Hz scales the driver peak almost exactly linearly with
  // sample rate (driver/sampleRate stays ~constant), which is what a
  // discretised *rate* does, not an amplitude — the same normalisation
  // computePhasicAUC() already applies (runningSum / sampleRate) to turn it
  // into µS·s. So µS/s is the honest unit, not µS; grid steps sized ~25x
  // matching-pursuit's (the empirical gain for this app's fixed SR=10Hz /
  // τ_fast=0.7 / τ_slow=2.0).
  DRIVER_UNIT_BY_ALGORITHM: {
    sparseda: {
      unit: 'μS',
      decimals: 4,
      gridSteps: [
        [0.05, 0.005],
        [0.15, 0.01],
        [0.5, 0.05],
        [1.5, 0.1],
      ],
      gridDefaultStep: 0.5,
    },
    matching_pursuit: {
      unit: 'μS',
      decimals: 4,
      gridSteps: [
        [0.05, 0.005],
        [0.15, 0.01],
        [0.5, 0.05],
        [1.5, 0.1],
      ],
      gridDefaultStep: 0.5,
    },
    cvxeda: {
      unit: 'μS/s',
      decimals: 2,
      gridSteps: [
        [1, 0.1],
        [4, 0.5],
        [12, 1],
        [40, 5],
      ],
      gridDefaultStep: 10,
    },
  },

  // ── Composite Arousal Indices defaults ──────────────────────────────────
  AROUSAL_INDEX: {
    wTonic: 0.3,
    wPhasic: 0.7,
  },

  TRI_INDEX: {
    wTonic: 0.1,
    wPhasic: 0.45,
    wDensity: 0.45,
  },

  // ── EDASymp spectral sympathetic index ───────────────────────────────────
  // Sliding-window parameters for the continuous EDASymp series (see
  // src/signal/spectral_eda.mjs).
  // windowSec matches NeuroKit2's posada2016 Welch segment (nperseg=128 @ 2 Hz
  // = 64 s); hopSec is the step between consecutive windows (5 s → smooth
  // gradients without the 32 s coarseness of Welch's own 50 % overlap).
  EDASYMP: {
    windowSec: 64,
    hopSec: 5,
  },

  // ── Topography source definitions ───────────────────────────────────────
  TOPOGRAPHY_SOURCES: {
    phasic: { label: 'Phasic (SCR)', unit: 'μS' },
    tonic: { label: 'Tonic (SCL)', unit: 'μS' },
    peaks: { label: 'Peak Arousal Hotspots', unit: '' },
    auc: { label: 'Phasic AUC (ISCR)', unit: 'μS·s' },
    arousal_index: { label: 'Arousal Index', unit: 'z' },
    tri_index: { label: 'Tri Index', unit: 'z' },
    gsr: { label: 'GSR Signal', unit: 'μS' },
    peak_density: { label: 'Peak Density', unit: '/min' },
  },

  // ── Continuous temporal peak-density Gaussian KDE ────────────────────────
  // Evaluates continuous Non-Specific SCR frequency (peaks/minute) along the
  // timeline via 1D Gaussian Kernel Density Estimation (KDE). The kernel
  // bandwidth sigma is scaled directly from the nominal spotlight window width:
  // sigma = windowSizeSec * sigmaRatio (e.g. 30s * 0.25 = 7.5s).
  TEMPORAL_PEAK_DENSITY: {
    windowSizeSec: 30, // Spotlight window width in seconds (fixed; no longer slider-adjustable)
    sigmaRatio: 0.25, // Bandwidth ratio (sigma = W * 0.25, encompassing 95.4% of mass in ±W/2)
    cutoffMultiplier: 3.5, // Bounding window in units of sigma (±3.5*sigma captures >99.95% of kernel mass)
    scaleToPerMinute: 60.0, // Multiplier to express density in standard peaks/minute
  },

  // ── Spatial peak-density KDE ─────────────────────────────────────────────
  // Canonical Gaussian-kernel settings for turning discrete peak *locations*
  // into a spatial density field. Two call sites need this: the cluster-blob
  // boundaries (spatial_clustering.mjs getConcaveBlob) and the "Peak Arousal
  // Hotspots" contour surface (collective_manager.mjs, topographySource ===
  // 'peaks'). These had drifted apart — sigma 15 vs a hardcoded 20, and a
  // clamped relative-to-mean amplitude weight vs raw/unclamped amplitude —
  // so the two "actual peaks" map views could disagree on where/how intense
  // the hot spots were for identical underlying data. Both now read from here.
  PEAK_KDE: {
    sigma: 15, // default kernel width in meters; the blob UI's sigma (boundaryRadius * 0.83) overrides this per-render
    ampWeightMin: 0.55, // floor so a below-average peak still contributes, never vanishes
    ampWeightMax: 3.0, // ceiling so one extreme outlier can't blow out the whole field
  },

  // ── Arousal Places (Collective view only) ───────────────────────────────
  // The map's discrete, clickable "where did responses concentrate" layer
  // (spatial/arousal_places.mjs buildPlaces + map/manager/arousal_places.mjs
  // _renderArousalPlaces).
  // A place is a proximity cluster of arousal peaks, scored by dwell-normalised
  // phasic-response energy so "lots of peaks because the walker dawdled here"
  // doesn't outrank a genuinely arousing spot. mergeM (#placeMergeDistance),
  // maxPlaces (#maxArousalPlaces) and minWalks (#minPlaceWalks) are the three
  // UI sliders; everything else is derived or fixed.
  AROUSAL_PLACES: {
    mergeM: 35, // default grouping radius in metres (compactClusters leader radius)
    seedSeparationFactor: 1.8, // compactClusters: two place centres must be >= this * mergeM apart;
    // peaks in the mergeM..(this*mergeM) ring are absorbed by the nearest
    // existing place rather than seeding an overlapping neighbour
    drawGapFactor: 0.46, // _renderArousalPlaces: a place's drawn outline is capped at this *
    // (distance to its nearest neighbour), so two footprints can kiss
    // but never overlap (belt-and-braces on top of seedSeparationFactor)
    footprintPadM: 10, // per-member-peak dwell footprint radius = mergeM/2 + this
    dwellFloorS: 5, // floor on dwell seconds so a near-zero dwell can't blow up the rate
    minVisitS: 3, // a walk must spend this long in a place's footprint to count as a visit
    // (shorter edge-clips are GPS wobble); visits dilute the rate whether they peaked or not
    provisionalMaxTracks: 1, // collective: a place with <= this many contributing walks renders faint/dashed
    minMembers: 3, // drop single-walk clusters smaller than this (kept if >=2 walks agree)
    maxPlaces: 20, // cap the map to the top-N places by rank score
    minWalks: 2, // Collective view (#minPlaceWalks): a place needs peaks from at least this
    // many walks; 1 = off. Capped at the number of loaded walks.
    walkRankExponent: 0.5, // rank score = rate * (walks that reacted ** this): a place 4
    // walks reacted at needs half the rate of a one-walk place to rank level with it.
    // Calm passes already lower the rate, so this doesn't favour busy routes.
    // A lone walk in Collective view is unaffected; 0 = rank by rate alone.
  },

  // ── Overlap-aware path colour ─────────────────────────────────────────
  // Where a walk retraces itself AND the two drawn strokes visually merge at
  // the current zoom, _renderPathSegments colours that spot by the mean of the
  // active metric across every nearby point instead of last-visit-wins. The
  // "same spot" radius is the stroke's on-screen width converted to metres, so
  // it scales with both the track-width slider and the zoom level.
  PATH_OVERLAP: {
    widthFactor: 1.0, // overlap radius = trackWeight(px) * metresPerPixel * this
    maxRadiusM: 60, // safety cap when zoomed right out (huge radii get slow + meaningless)
    revisitGapS: 15, // nearby points more than this far apart in time = a distinct visit
  },

  // ── Collective surface defaults ─────────────────────────────────────────
  COLLECTIVE: {
    gridResolution: 40,
    upsampledResolution: 240,
    blurIterations: 6,
    isolationRadius: 50,
    contourCount: 10,
    idwExponent: 2,
    surfaceOpacity: 0.4,
    // Softening/smoothing parameter in meters added to the IDW distance denominator
    // to prevent singular bull's eye spikes at track points and saddles between them.
    softening: 25.0,
    // Blend factor between the IDW weighted-mean and the local peak envelope (a
    // distance-decayed max within the interpolation radius) for the phasic/tonic
    // continuous surface. 0 = pure average (many overlapping calm samples can bury a
    // rare high-arousal one). 1 = pure "most aroused moment recorded nearby" (no
    // averaging at all). Exposed as the "Peak Preservation" slider in the UI.
    // Defaults to 0.1: on the Stokey walks a small blend kept the most
    // repeatable pattern across walks, while larger values made busy streets
    // look hotter just because they were walked more (the max of more samples
    // is higher) — see docs/findings/collective_map_comparison.md.
    peakPreservation: 0.1,
    // How many extra "typical" walks (value 0 = each walker's usual level) a
    // cell's per-walker average is shrunk towards, for z-scored sources only:
    // sum / (walkers + priorWalkers). One startled walker at +2 then reads 0.5;
    // ten walkers all at +2 read 1.5. See docs/findings/collective_map_comparison.md.
    priorWalkers: 3,
    // Percentile-rank threshold (see generateContourSurface()'s coverage block) below which
    // a cell gets checkerboarded in renderContours() (map/manager/collective.mjs) — how many distinct
    // participant tracks actually passed near that cell, relative to how well-covered the
    // rest of the loaded dataset is (not an absolute headcount). 0 = nothing checkered,
    // every cell renders as-is regardless of foot traffic (old behaviour). 1 = only the
    // single best-covered cell escapes the pattern, so a single passerby's reading gets
    // visibly flagged as thin evidence rather than reading as confidently as a place many
    // people corroborated.
    coverageWeighting: 0,
    // Sliding window size in seconds for temporal anti-aliasing (smoothing) of biometric
    // data. 0.0 disables smoothing. 20.0 seconds filters out rapid 10 Hz spikes to reveal
    // macro-level arousal trends.
    temporalSmoothingWindow: 20.0,
  },

  // ── Collective surface hillshading ──────────────────────────────────────
  // Relief-shades the same grid COLLECTIVE.gridResolution interpolates,
  // treating value (not elevation) as height. Since the values are z-scored
  // arousal/phasic metrics (not meters), the height field is
  // normalised to [0, 1] and re-scaled by `exaggeration` (in grid-cell
  // widths) before shading, rather than using real-world cell spacing —
  // that keeps the relief's visual intensity consistent across tracks
  // regardless of grid resolution or the metric's raw unit scale.
  HILLSHADE: {
    azimuthDeg: 315, // simulated sun direction, true compass bearing (0=N, 90=E, 180=S, 270=W); 315 = NW (top-left on a north-up map), casting shadow toward SE (bottom-right)
    altitudeDeg: 35, // sun elevation above the horizon — lower angle = longer, more dramatic shadows
    exaggeration: 6.0, // full 0..1 normalised value range mapped to this many grid-cell widths of "height"
    // minLightness/maxLightness are deliberately NOT symmetric around the 50%
    // baseline. Flat (unsloped) cells always render at sin(altitudeDeg) (the
    // cosine of the solar zenith) — here sin(35deg) = 0.574 — regardless of
    // exaggeration. maxLightness is chosen so that flat-cell shade lands back
    // at ~50% (6 + 0.574 * (83 - 6) = 50.2, neutral, matching the unshaded
    // look), so brightening only shows up where a slope genuinely faces the
    // sun MORE than ambient — while minLightness stays low so slopes facing
    // away still read as a real, strong shadow.
    minLightness: 6, // HSL lightness % for fully-shadowed cells
    maxLightness: 83, // HSL lightness % for cells facing the sun directly
  },

  // ── Memorable-event ("hotspot") selection ────────────────────────────────
  // See GSRAnalyzer.analyze()'s "Memorable-event view" section for the full
  // rationale (was a fixed salienceScore threshold, moved to percentile-based
  // selection — see that doc comment for the real-track yield numbers behind
  // the 2% choice).
  MEMORABLE_EVENTS: {
    HOTSPOT_PERCENTILE: 0.02, // Count target: top X% of active (non-excluded) peaks that have a map position
    // Minimum great-circle spacing (m) between two hotspots. Walking the
    // amplitude-ranked peak list, a candidate within this distance of an
    // already-selected hotspot is skipped — the biggest response in any
    // neighbourhood wins its spot, smaller ones nearby are dropped rather
    // than stacked into the same map pixel. ~30 m ≈ a building width at urban
    // walking scale. A spatially compact recording can therefore end up with
    // fewer hotspots than the percentile target — intended. 0 disables spacing.
    MIN_SEPARATION_M: 30,
  },

  // ── Road snapping — map-matcher bearing tuning ───────────────────────────
  // CORRECTION: an earlier cleanup pass deleted the whole former SNAP block as
  // "dead" because nothing reads `GSR_CONST.SNAP.*` directly. That check was
  // too shallow — map_match.mjs's `_getCandidates()` independently hardcodes
  // the *same* two values (0.7 and 0.3) inline for its heading-penalty term
  // and speed gate. Restored just those two, now actually wired (see
  // map_match.mjs), and left the rest removed: RADIUS_IN/RADIUS_OUT and
  // HYST_MARGIN/HYST_SEC described a dual-radius hysteresis state machine
  // that the current HMM/Viterbi matcher doesn't use (Viterbi gets
  // path-smoothness from global sequence optimization instead), and
  // GRID_CELL (25 m) doesn't match the spatial index actually in use
  // (osm_enrichment.mjs CELL_SIZE_DEG = 0.001° ≈ 111 m) — those three were
  // genuinely never implemented, not just disconnected from this constant.
  SNAP: {
    HEADING_W: 0.7, // heading penalty weight in map-matcher candidate ranking
    HEADING_DEAD_DEG: 10, // emission heading penalty ignores mismatches below this
    HEADING_SIGMA_DEG: 20, // Gaussian width of the emission heading penalty beyond the dead zone
    HEADING_MAX_PENALTY: 6, // log-unit cap so a bad course can't veto a road outright
    SPEED_GATE: 0.3, // m/s — below this speed, course is unreliable so the heading penalty is skipped
  },

  // The 10 OSM enrichment fields (osm_enrichment.mjs) and their UI metric key
  // — single source of truth for key<->field<->label, shared by the map's
  // "Map Metric" dropdown/legend and the correlation dashboard.
  //   kind: 'categorical' (roadClass)  — legend swatches; not correlatable.
  //   kind: 'binary'      (inPark)     — 0/1; correlated as point-biserial r.
  //   kind: 'continuous'               — correlated and plottable.
  //   unit                             — appended in parens on scatter axes only.
  //   csvDigits                        — decimals written to a saved CSV.
  OSM_METRICS: [
    {
      key: 'roadClass',
      field: 'osm_road_class',
      label: 'Road Class',
      kind: 'categorical',
    },
    {
      key: 'distMajorRoad',
      field: 'osm_dist_major_road',
      label: 'Distance from Major Road',
      kind: 'continuous',
      csvDigits: 2,
      unit: 'm',
    },
    {
      key: 'inPark',
      field: 'osm_in_park',
      label: 'In Park / Green Space',
      kind: 'binary',
    },
    {
      key: 'greenPct',
      field: 'osm_green_pct_50m',
      label: 'Green Space %',
      kind: 'continuous',
      csvDigits: 1,
    },
    {
      key: 'distGreen',
      field: 'osm_dist_green',
      label: 'Distance from Green Space',
      kind: 'continuous',
      csvDigits: 2,
      unit: 'm',
    },
    {
      key: 'canopyPct',
      field: 'osm_canopy_pct_50m',
      label: 'Tree Canopy %',
      kind: 'continuous',
      csvDigits: 1,
    },
    {
      key: 'buildingDensity',
      field: 'osm_building_density_50m',
      label: 'Building Density',
      kind: 'continuous',
      csvDigits: 1,
    },
    {
      key: 'distWater',
      field: 'osm_dist_water',
      label: 'Distance from Water',
      kind: 'continuous',
      csvDigits: 2,
      unit: 'm',
    },
    {
      key: 'treeDensity',
      field: 'osm_tree_density_50m',
      label: 'Tree Density',
      kind: 'continuous',
      csvDigits: 1,
    },
    {
      key: 'amenityCount',
      field: 'osm_amenity_count_50m',
      label: 'Amenity Count',
      kind: 'continuous',
      csvDigits: 1,
    },
  ],

  // Satellite remote-sensing vegetation metrics (NDVISampler)
  SATELLITE_METRICS: [
    {
      key: 'ndvi_50m',
      field: 'ndvi_50m',
      label: 'NDVI (50m Buffer)',
      kind: 'continuous',
      unit: 'index',
    },
    {
      key: 'ndvi',
      field: 'ndvi',
      label: 'Point NDVI',
      kind: 'continuous',
      unit: 'index',
    },
  ],
};
