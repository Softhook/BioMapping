/**
 * Fails any test that finishes without checking anything.
 *
 * `npm test` loads this before each test file. It counts the uses of
 * `node:assert` while a test runs. A test with none proves nothing: its
 * checks were forgotten, or sit in an `if` or a loop that never ran.
 */
const Module = require('node:module');
const { AsyncLocalStorage } = require('node:async_hooks');
const { afterEach } = require('node:test');

const currentTest = new AsyncLocalStorage();
const testRegistrations = new WeakMap();
const before = new WeakMap();
const skipped = new WeakSet();
const counted = new Map();
const countedMethods = new Map();

function countCheck() {
  const state = currentTest.getStore();
  if (state) state.checks++;
}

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
                    countCheck();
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
          countCheck();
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

function trackingTest(test) {
  if (testRegistrations.has(test)) return testRegistrations.get(test);
  const tracked = new Proxy(test, {
    get(target, name) {
      const value = target[name];
      if (
        ['test', 'it', 'skip', 'only', 'todo'].includes(name) &&
        typeof value === 'function'
      ) {
        return trackingTest(value);
      }
      return value;
    },
    apply(target, self, args) {
      const fnIndex = args.findIndex((arg) => typeof arg === 'function');
      if (fnIndex < 0) return Reflect.apply(target, self, args);
      countCheck();
      const fn = args[fnIndex];
      args[fnIndex] = function (...callbackArgs) {
        const t = callbackArgs[0];
        const state = { checks: 0 };
        before.set(t, state);
        if (typeof t?.test === 'function') {
          const nestedTest = t.test;
          t.test = trackingTest(nestedTest);
        }
        if (typeof t?.skip === 'function') {
          const skip = t.skip;
          t.skip = (...skipArgs) => {
            skipped.add(t);
            return skip.apply(t, skipArgs);
          };
        }
        return currentTest.run(state, () => fn.apply(this, callbackArgs));
      };
      return Reflect.apply(target, self, args);
    },
  });
  testRegistrations.set(test, tracked);
  return tracked;
}

const load = Module._load;
Module._load = function (id, ...rest) {
  const loaded = load.call(this, id, ...rest);
  if (/^(node:)?assert(\/strict)?$/.test(id)) return counting(loaded);
  return id === 'node:test' || id === 'test' ? trackingTest(loaded) : loaded;
};

// Only in the processes that run a test file, not in the one that starts them.
if (process.env.NODE_TEST_CONTEXT) {
  afterEach((t) => {
    const state = before.get(t);
    if (!state || state.checks > 0 || skipped.has(t) || t.error) return;
    throw new Error(
      'This test checked nothing: no assert ran. Were its checks forgotten, or inside an `if` or a loop that never ran?',
    );
  });
}
