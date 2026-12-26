/**
 * Every relative path a test file uses to reach into the app source must
 * resolve to a real file. The suite loads app modules three different ways —
 * `require('../src/…')`, `path.join(__dirname, '..', 'src', …)` fed to
 * readFileSync, and custom `loadModule('../src/…')` helpers — and a directory
 * move that misses any one of them leaves a path that points nowhere. That
 * shows up as a single opaque "Cannot find module" mid-run, or (for the
 * readFileSync forms) a confusing downstream ReferenceError.
 *
 * This walks tests/ and checks every statically-resolvable relative file
 * reference that lands inside visualiser/. References that resolve outside
 * visualiser/ (repo-root tracks/ CSV fixtures, os.tmpdir() scratch files) are
 * a separate concern and skipped.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const TESTS_DIR = __dirname;
const VIS_DIR = path.join(__dirname, '..');

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const QUOTED = /^(['"])(.*)\1$/;

/** Strip line and block comments while preserving quoted strings and regex literals. */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let canStartRegex = true;
  const regexKeywords = new Set([
    'return',
    'case',
    'throw',
    'typeof',
    'in',
    'of',
    'yield',
    'await',
    'void',
    'delete',
    'new',
    'instanceof',
    'else',
  ]);
  const regexPrevChars = new Set('=(,:;[{!?&|~^+-*%<>'.split(''));
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += src[i++];
        } else if (c === q) {
          break;
        }
      }
      canStartRegex = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '/' && canStartRegex) {
      out += ch;
      i++;
      let inClass = false;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += src[i++];
        } else if (c === '[') {
          inClass = true;
        } else if (c === ']') {
          inClass = false;
        } else if (c === '/' && !inClass) {
          break;
        }
      }
      canStartRegex = false;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let word = ch;
      i++;
      while (i < n && /[A-Za-z0-9_$]/.test(src[i])) word += src[i++];
      out += word;
      canStartRegex = regexKeywords.has(word);
      continue;
    }
    out += ch;
    i++;
    if (!/\s/.test(ch)) {
      canStartRegex = regexPrevChars.has(ch);
    }
  }
  return out;
}

/** ordered string-literal references a source line makes to a relative file */
function refsIn(src) {
  const refs = [];

  // combined form: '../x.js' | '../x.mjs' | '../x.mjs?fresh=1' | '../../tracks/z.csv' | `../x.mjs?t=${n}`
  for (const m of src.matchAll(
    /(['"`])(\.\.?\/[^'"`$]*?\.(?:m?js|json|csv|html))(?:\?[^'"`]*)?\1/g,
  )) {
    refs.push(m[2]);
  }

  // split form: path.join(__dirname, '..', 'src', 'signal', 'x.js')
  for (const m of src.matchAll(/path\.join\(\s*__dirname\s*,\s*([^)]*)\)/g)) {
    const parts = m[1].split(',').map((s) => s.trim());
    if (parts.every((p) => QUOTED.test(p))) {
      refs.push(path.join(...parts.map((p) => p.match(QUOTED)[2])));
    }
  }

  // concat form: __dirname + '/../x.js'
  for (const m of src.matchAll(/__dirname\s*\+\s*(['"])([^'"]+)\1/g)) {
    refs.push(m[2]);
  }

  return refs;
}

test('every relative source path used by tests/ resolves inside visualiser/', () => {
  const broken = [];

  for (const file of walk(TESTS_DIR)) {
    if (file === __filename) continue; // this file's doc comment holds example paths
    const src = stripComments(fs.readFileSync(file, 'utf8'));
    for (const ref of new Set(refsIn(src))) {
      const resolved = path.resolve(path.dirname(file), ref);
      if (path.relative(VIS_DIR, resolved).startsWith('..')) continue; // outside visualiser/

      // Ignore runtime cache, output, or hidden directories (e.g. .cache, dist, build, out)
      const rel = path.relative(VIS_DIR, resolved);
      const segments = rel.split(path.sep);
      if (
        segments.some(
          (s) =>
            s.startsWith('.') || s === 'build' || s === 'dist' || s === 'out',
        )
      ) {
        continue;
      }

      // If ref has no extension and does not resolve to an existing directory or module,
      // it is a dynamic runtime path (e.g. scratch output dir), not a source file reference.
      if (
        !path.extname(resolved) &&
        !fs.existsSync(resolved) &&
        !fs.existsSync(`${resolved}.js`) &&
        !fs.existsSync(`${resolved}.mjs`)
      ) {
        continue;
      }

      if (
        fs.existsSync(resolved) ||
        fs.existsSync(`${resolved}.js`) ||
        fs.existsSync(`${resolved}.mjs`)
      )
        continue;
      broken.push(`${path.relative(VIS_DIR, file)} → '${ref}'`);
    }
  }

  assert.deepStrictEqual(
    broken,
    [],
    `unresolvable source path(s):\n  ${broken.join('\n  ')}`,
  );
});

test('stripComments handles regex literals containing /* and backtick dynamic imports', () => {
  const sample = [
    'const re = /foo\\/*/g;',
    "require('../src/core/app_state.mjs');",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: testing literal dynamic import syntax
    'import(`../src/live/live_tile_cache.mjs?t=${n}`);',
  ].join('\n');
  const stripped = stripComments(sample);
  assert.deepStrictEqual(refsIn(stripped), [
    '../src/core/app_state.mjs',
    '../src/live/live_tile_cache.mjs',
  ]);
});
