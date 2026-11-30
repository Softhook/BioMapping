/**
 * Walk recordings in the repo's tracks/ folder are private and not in git,
 * so CI and fresh clones don't have them. A test that needs one names it
 * here: `{ skip: skipUnlessTrack('biomap_053.csv') }` shows the test as
 * skipped when the file is missing, instead of letting it pass without
 * checking anything.
 */

const fs = require('node:fs');
const path = require('node:path');

const TRACKS_DIR = path.join(__dirname, '..', '..', '..', 'tracks');

const trackPath = (name) => path.join(TRACKS_DIR, name);

/**
 * The skip reason for test(..., { skip }) — false when every named file is
 * here.
 * @param {...string} names - file names inside tracks/
 * @returns {string|false}
 */
function skipUnlessTrack(...names) {
  const missing = names.filter((n) => !fs.existsSync(trackPath(n)));
  return missing.length
    ? `needs tracks/${missing.join(', tracks/')} (not in git)`
    : false;
}

/**
 * The file's text. Call it only inside a test guarded by skipUnlessTrack.
 * @param {string} name - file name inside tracks/
 * @returns {string}
 */
const readLocalTrack = (name) => fs.readFileSync(trackPath(name), 'utf8');

module.exports = { skipUnlessTrack, readLocalTrack, trackPath };
