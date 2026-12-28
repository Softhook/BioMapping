/**
 * Tests the tests: breaks the app lines changed since the last push, one small
 * break at a time, and lists the breaks no test noticed.
 *
 *   npm run breakcheck
 *   npm run breakcheck -- --since=HEAD~3 --seconds=120
 *
 * The files on disk are never touched: a test process is given the broken text
 * as it loads the app. The pre-push hook runs this too, only as advice.
 *
 * 1. `git diff` gives the changed lines, and breaks.js the breaks on them.
 * 2. Every test file runs once, unbroken, to see which of them run those lines.
 * 3. Each break is given to the test files that run it, quickest first, until
 *    one fails. If none does, it is listed.
 */
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { breaksIn } = require('./breaks.js');

const ROOT = path.join(__dirname, '..', '..', '..');
const PRELOAD = path.join(__dirname, 'preload.js');
const WORKERS = Math.max(2, os.availableParallelism() - 2);

const option = (name, usual) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? usual;
const git = (...args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

/** The line numbers changed since `base`, by app file. */
function changedLines(base) {
  const changed = new Map();
  let lines;
  const diff = git(
    'diff',
    '-U0',
    '--no-ext-diff',
    '--relative',
    base,
    '--',
    'src',
  );
  for (const text of diff.split('\n')) {
    const file = text.match(/^\+\+\+ (?:b\/)?(.*)/);
    if (file) {
      lines = new Set();
      if (file[1].endsWith('.mjs')) changed.set(file[1], lines);
    }
    const hunk = text.match(/^@@ \S+ \+(\d+)(?:,(\d+))? @@/);
    if (hunk) {
      for (let i = 0; i < Number(hunk[2] ?? 1); i++)
        lines.add(Number(hunk[1]) + i);
    }
  }
  const added = git('ls-files', '--others', '--exclude-standard', 'src');
  for (const file of added.split('\n').filter((f) => f.endsWith('.mjs')))
    changed.set(file, { has: () => true });
  return changed;
}

/**
 * Every break on a changed line, the first of each line before any second.
 * Otherwise mixed up, the same way each time, so that running out of time
 * leaves some tried in every file.
 */
function plan(changed) {
  const breaks = [];
  for (const [file, lines] of changed) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const rows = source.split('\n');
    const onLine = new Map();
    for (const b of breaksIn(source).filter((b) => lines.has(b.line))) {
      const turn = onLine.get(b.line) ?? 0;
      onLine.set(b.line, turn + 1);
      const url = pathToFileURL(path.join(ROOT, file)).href;
      breaks.push({ ...b, file, url, turn, row: rows[b.line - 1].trim() });
    }
  }
  const mixed = breaks.map((b, i) => ({ ...b, mix: (i * 0.618034) % 1 }));
  mixed.sort((a, b) => a.turn - b.turn || a.mix - b.mix);
  return mixed.map((b, id) => ({ ...b, id }));
}

/** Edits that mark each break's place, so that a test shows what it ran. */
function markers(breaks) {
  const edits = {};
  for (const { id, url, whole } of breaks) {
    const [start, end] = whole;
    edits[url] ??= [];
    edits[url].push(
      { start, end: start, text: `(breakCheckRan.add(${id}), ` },
      { start: end, end, text: ')' },
    );
  }
  for (const list of Object.values(edits))
    list.sort((a, b) => a.start - b.start);
  return edits;
}

/** Runs one test file. `failed` is also true if it hangs. */
function runTest(file, env, limitMs) {
  return new Promise((resolve) => {
    const began = Date.now();
    const child = spawn(process.execPath, ['--require', PRELOAD, file], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: 'ignore',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), limitMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ failed: code !== 0, ms: Date.now() - began });
    });
  });
}

/** Does `job` for each item, WORKERS at a time. */
async function each(items, job) {
  const queue = [...items];
  const work = async () => {
    while (queue.length) await job(queue.shift());
  };
  await Promise.all(Array.from({ length: WORKERS }, work));
}

/** [3, 4, 5, 9] as "3-5, 9". */
function ranges(numbers) {
  const runs = [];
  for (const n of [...new Set(numbers)].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(', ');
}

async function main() {
  const since = option('since', 'origin/main');
  const base = git('merge-base', since, 'HEAD').trim();
  const breaks = plan(changedLines(base));
  if (!breaks.length) {
    console.log(`Break check: no app code to break since ${since}.`);
    return;
  }

  os.setPriority(10); // give way to whatever else the computer is doing
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'break-check-'));
  try {
    const marked = path.join(tmp, 'marked.json');
    fs.writeFileSync(marked, JSON.stringify(markers(breaks)));
    const tests = fs
      .globSync('tests/*/test_*.js', { cwd: ROOT })
      .map((file, i) => ({ file, out: path.join(tmp, `ran_${i}.json`) }));
    console.log(
      `Break check: ${breaks.length} possible breaks on the lines changed since ${since}. Finding the tests that run them...`,
    );
    await each(tests, async (t) => {
      const env = { EDITS: marked, RAN: t.out };
      const { failed, ms } = await runTest(t.file, env, 120_000);
      t.ms = ms;
      t.failed = failed;
      t.ran = new Set(
        fs.existsSync(t.out) ? JSON.parse(fs.readFileSync(t.out, 'utf8')) : [],
      );
    });

    // A test that fails on the app as it is can't show that it noticed a break.
    const usable = tests.filter((t) => !t.failed).sort((a, b) => a.ms - b.ms);
    for (const b of breaks) b.tests = usable.filter((t) => t.ran.has(b.id));

    const reached = breaks.filter((b) => b.tests.length);
    const stopAt = Date.now() + Number(option('seconds', 60)) * 1000;
    await each(reached, async (b) => {
      const broken = path.join(tmp, `break_${b.id}.json`);
      fs.writeFileSync(broken, JSON.stringify({ [b.url]: [b] }));
      for (const t of b.tests) {
        if (Date.now() > stopAt) return;
        const limit = 10_000 + 4 * t.ms;
        if ((await runTest(t.file, { EDITS: broken }, limit)).failed) {
          b.result = 'noticed';
          return;
        }
      }
      b.result = 'missed';
    });
    report(breaks, tests);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function report(breaks, tests) {
  const tried = breaks.filter((b) => b.result);
  const missed = tried.filter((b) => b.result === 'missed');
  const unfinished = breaks.filter((b) => b.tests.length && !b.result);
  console.log(
    `Tests noticed ${tried.length - missed.length} of the ${tried.length} breaks tried.`,
  );
  if (unfinished.length)
    console.log(
      `Out of time for ${unfinished.length} more: --seconds=120 gives it longer.`,
    );
  if (missed.length) {
    console.log('\nNo test noticed:');
    for (const b of missed.sort(
      (x, y) => x.file.localeCompare(y.file) || x.line - y.line,
    ))
      console.log(
        `  ${b.file}:${b.line}  ${b.what}\n      ${b.row.slice(0, 90)}`,
      );
  }
  const files = [...new Set(breaks.map((b) => b.file))];
  const notRun = files
    .map((file) => [
      file,
      breaks.filter((b) => b.file === file && !b.tests.length),
    ])
    .filter(([, list]) => list.length);
  if (notRun.length) {
    console.log('\nNo test runs these changed lines:');
    for (const [file, list] of notRun)
      console.log(`  ${file}: ${ranges(list.map((b) => b.line))}`);
  }
  const failing = tests.filter((t) => t.failed);
  if (failing.length)
    console.log(
      `\nNot used, as they fail anyway: ${failing.map((t) => t.file).join(', ')}`,
    );
  if (missed.length || notRun.length)
    console.log(
      '\nOnly pointers: some of these make no difference to anyone. Read the line, and add a check if breaking it would matter.',
    );
}

main().catch((error) => {
  console.error(`Break check could not run: ${error.message}`);
  process.exitCode = 1;
});
