/**
 * Tests the two checks on the tests themselves: support/must_check.js, which
 * fails a test that checks nothing, and manual/break_check, which breaks the
 * app on purpose.
 */
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { breaksIn } = require('../manual/break_check/breaks.js');

const MUST_CHECK = path.join(__dirname, '..', 'support', 'must_check.js');

const SAMPLE = `
const assert = require('node:assert');
const { equal } = assert;
const test = require('node:test');
test('checks', () => assert.ok(true));
test('checks by calling assert', () => assert(true));
test('checks with a saved method', () => equal(1, 1));
test('checks later', async () => { await null; assert.equal(1, 1); });
test('empty concurrent', { concurrency: true }, async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
});
test('checks concurrently', { concurrency: true }, () => assert.ok(true));
test('skipped', (t) => t.skip('not here'));
test('empty', () => {});
test('only reads a method', () => { void assert.ok; });
test('never gets there', () => { for (const x of []) assert.ok(x); });
test('stops early', () => { throw new Error('the real reason'); });
`;

test('npm test fails a test that checks nothing, and only that', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'must-check-'));
  try {
    const file = path.join(dir, 'test_sample.js');
    fs.writeFileSync(file, SAMPLE);
    // Without this the inner run thinks it is part of the outer one.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const args = ['--require', MUST_CHECK, '--test', '--test-reporter=tap'];
    const { stdout } = spawnSync(process.execPath, [...args, file], {
      encoding: 'utf8',
      env,
    });
    const names = (how) =>
      [...stdout.matchAll(new RegExp(`^${how} \\d+ - ([^#\\n]*)`, 'gm'))].map(
        (m) => m[1].trim(),
      );
    assert.deepStrictEqual(names('ok'), [
      'checks',
      'checks by calling assert',
      'checks with a saved method',
      'checks later',
      'checks concurrently',
      'skipped',
    ]);
    assert.deepStrictEqual(names('not ok'), [
      'empty concurrent',
      'empty',
      'only reads a method',
      'never gets there',
      'stops early',
    ]);
    assert.strictEqual(stdout.match(/This test checked nothing/g).length, 4);
    assert.match(stdout, /the real reason/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('npm test loads the check for tests that check nothing', () => {
  const { scripts } = require('../../package.json');
  assert.match(scripts.test, /--require \.\/tests\/support\/must_check\.js /);
});

test('the break check breaks code, not comments, text or logging', () => {
  const source = [
    'if (a && b < 3) go(); // b > 4',
    "const s = 'a' + b;",
    "console.log('x');",
    'const on = true;',
  ].join('\n');
  const breaks = breaksIn(source);
  assert.deepStrictEqual(breaks.map((b) => `${b.line}: ${b.what}`).sort(), [
    '1: && made ||',
    '1: < made >=',
    '1: if made its opposite',
    '1: taken out',
    '4: true made false',
  ]);
  const broken = (what) => {
    const { start, end, text } = breaks.find((b) => b.what === what);
    return (source.slice(0, start) + text + source.slice(end)).split('\n')[0];
  };
  assert.strictEqual(broken('< made >='), 'if (a && b >= 3) go(); // b > 4');
  assert.strictEqual(
    broken('&& made ||'),
    'if (((a) || (b < 3))) go(); // b > 4',
  );
  assert.strictEqual(broken('taken out'), 'if (a && b < 3) ; // b > 4');
});
