/**
 * Loaded before a test file by break_check.js. Gives the test some app files
 * with their text changed, in memory only: the files on disk stay as they are.
 *
 * - EDITS names a JSON file: { url: [{ start, end, text }, ...] }, in order.
 * - RAN names where to write the numbers of the places that ran, for edits that
 *   mark them with `breakCheckRan.add(number)`.
 */
const fs = require('node:fs');
const { registerHooks } = require('node:module');
const { fileURLToPath } = require('node:url');

const edits = JSON.parse(fs.readFileSync(process.env.EDITS, 'utf8'));

registerHooks({
  load(asked, context, next) {
    const url = asked.split('?')[0];
    if (!edits[url]) return next(asked, context);
    let source = fs.readFileSync(fileURLToPath(url), 'utf8');
    for (const { start, end, text } of edits[url].toReversed())
      source = source.slice(0, start) + text + source.slice(end);
    return { format: 'module', source, shortCircuit: true };
  },
});

globalThis.breakCheckRan = new Set();
if (process.env.RAN) {
  process.on('exit', () => {
    const ran = JSON.stringify([...globalThis.breakCheckRan]);
    fs.writeFileSync(process.env.RAN, ran);
  });
}
