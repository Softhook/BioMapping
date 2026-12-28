/**
 * Fails any test that finishes without checking anything.
 *
 * `npm test` loads this before each test file. It counts the uses of
 * `node:assert` while a test runs. A test with none proves nothing: its
 * checks were forgotten, or sit in an `if` or a loop that never ran.
 */
const Module = require('node:module');
const { beforeEach, afterEach } = require('node:test');

let checks = 0;
const counted = new Map();
const countedMethods = new Map();

/** The same assert, counting each use: `assert.equal(…)` or `assert(…)`. */
function counting(assert) {
  if (!counted.has(assert)) {
    counted.set(
      assert,
      new Proxy(assert, {
        get(target, name) {
          const value = target[name];
          if (name === 'strict' || name === 'ok') return counting(value);
          if (typeof value === 'function') {
            if (!countedMethods.has(value)) {
              countedMethods.set(
                value,
                new Proxy(value, {
                  apply(method, self, args) {
                    checks++;
                    return Reflect.apply(method, self, args);
                  },
                }),
              );
            }
            return countedMethods.get(value);
          }
          return value;
        },
        apply(target, self, args) {
          checks++;
          // assert(…) words its message from the line that called it, which
          // would be this one, so a call with no message gets a plain one.
          if (args.length === 1) args.push('assert(…) was given a false value');
          return Reflect.apply(target, self, args);
        },
      }),
    );
  }
  return counted.get(assert);
}

const load = Module._load;
Module._load = function (id, ...rest) {
  const loaded = load.call(this, id, ...rest);
  return /^(node:)?assert(\/strict)?$/.test(id) ? counting(loaded) : loaded;
};

// Only in the processes that run a test file, not in the one that starts them.
if (process.env.NODE_TEST_CONTEXT) {
  const before = new WeakMap();
  const skipped = new WeakSet();

  beforeEach((t) => {
    before.set(t, checks);
    const skip = t.skip;
    t.skip = (...args) => {
      skipped.add(t);
      return skip.apply(t, args);
    };
  });

  afterEach((t) => {
    if (checks > before.get(t) || skipped.has(t) || t.error) return;
    throw new Error(
      'This test checked nothing: no assert ran. Were its checks forgotten, or inside an `if` or a loop that never ran?',
    );
  });
}
