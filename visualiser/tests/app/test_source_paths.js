/**
 * Every relative path a test file writes down leads to a real file, so moving
 * a source file, a fixture or a test can't leave one pointing nowhere. The
 * tests reach files in several ways: `require('…')`, `import('…')`,
 * `path.join(__dirname, …)` and `${__dirname}/…`.
 *
 * Paths that lead outside visualiser/ (the walks in tracks/ are not in git)
 * and into folders made while the tests run are left alone.
 *
 * Run: node --test tests/app/test_source_paths.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const TESTS_DIR = path.join(__dirname, '..');
const VIS_DIR = path.join(TESTS_DIR, '..');
const MADE_WHILE_RUNNING = /^(\..*|build|dist|out)$/;

function scriptsIn(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => !f.includes('node_modules'));
}

/** The relative files `src` names, as paths from the folder it is in. */
function pathsIn(src) {
  const code = src
    .replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
    // `import('…?t=1')` loads a second copy of the same file.
    .replace(/(\.mjs)\?[^'"`\n]*/g, '$1');
  const found = [];
  const add = (re, group = 1) => {
    for (const m of code.matchAll(re)) found.push(m[group]);
  };
  // '../../src/core/x.mjs', whatever it is handed to
  add(/(['"`])(\.\.?\/[^'"`\n$]*?\.(?:mjs|js|json|csv|html|css))\1/g, 2);
  // `${__dirname}/../../src/core/x.mjs`
  add(/\$\{__dirname\}\/([^`\n$]*)`/g);
  // __dirname + '/../../src/core/x.mjs'
  add(/__dirname\s*\+\s*['"]\/?([^'"]+)['"]/g);
  // path.join(__dirname, '..', '..', 'src', 'core', 'x.mjs')
  for (const m of code.matchAll(/path\.join\(\s*__dirname\s*,([^)]*)\)/g)) {
    const parts = m[1]
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => p.match(/^(['"])(.*)\1$/)?.[2]);
    if (!parts.includes(undefined)) found.push(path.join(...parts));
  }
  return found;
}

/** The paths of `src`, a file in `dir`, that lead nowhere. */
function brokenPaths(src, dir) {
  return [...new Set(pathsIn(src))].filter((p) => {
    const full = path.resolve(dir, p);
    const rel = path.relative(VIS_DIR, full);
    if (rel.startsWith('..')) return false;
    if (rel.split(path.sep).some((s) => MADE_WHILE_RUNNING.test(s)))
      return false;
    return !['', '.js', '.mjs', '.json'].some((x) => fs.existsSync(full + x));
  });
}

test('every relative path in tests/ leads to a real file', () => {
  const files = scriptsIn(TESTS_DIR).filter((f) => f !== __filename);
  assert.ok(files.length > 150, `found the test files (${files.length})`);
  const broken = files.flatMap((f) =>
    brokenPaths(fs.readFileSync(f, 'utf8'), path.dirname(f)).map(
      (p) => `${path.relative(VIS_DIR, f)} → '${p}'`,
    ),
  );
  assert.deepStrictEqual(broken, []);
});

test('a path to a missing file is found however it is written', () => {
  for (const line of [
    "require('../../src/core/gone.mjs')",
    "loadModule('../../src/gone.mjs');",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: code to be read, not run
    'await import(`../../src/core/gone.mjs?t=${n}`)',
    "await import('../../src/core/gone.mjs?fresh=1')",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: code to be read, not run
    '`${__dirname}/../../src/gone.mjs`',
    "__dirname + '/../../gone.css'",
    "path.join(__dirname, '../fixtures/gone.json')",
    "path.join(\n  __dirname,\n  '..',\n  'fixtures',\n  'gone.json',\n)",
  ]) {
    assert.strictEqual(brokenPaths(line, __dirname).length, 1, line);
    const there = line
      .replace(/(core\/)?gone\.mjs/, 'core/constants.mjs')
      .replace('gone.css', 'styles.css')
      .replace('gone.json', 'cvxeda_reference.json');
    assert.deepStrictEqual(brokenPaths(there, __dirname), [], there);
  }
});
