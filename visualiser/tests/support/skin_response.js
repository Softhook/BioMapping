/**
 * A made-up skin response: a quick rise and a slow fall (two exponentials),
 * `amp` high, starting 5 s in.
 *
 * @param {number} amp - its height
 * @param {number} tauSlow - how slowly it falls, in seconds
 * @param {number} tauFast - how quickly it rises, in seconds
 * @param {number} durationSec - length of the whole signal
 * @param {number} fs - samples a second
 * @returns {number[]}
 */
function skinResponse(amp, tauSlow, tauFast, durationSec, fs) {
  const len = Math.round(durationSec * fs);
  const out = new Array(len).fill(0);
  const tPeak =
    ((tauSlow * tauFast) / (tauSlow - tauFast)) * Math.log(tauSlow / tauFast);
  const normFactor =
    1 / (Math.exp(-tPeak / tauSlow) - Math.exp(-tPeak / tauFast));
  const onset = Math.round(5 * fs); // onset at 5s
  for (let i = onset; i < len; i++) {
    const t = (i - onset) / fs;
    out[i] =
      amp * normFactor * (Math.exp(-t / tauSlow) - Math.exp(-t / tauFast));
  }
  return out;
}

module.exports = { skinResponse };
