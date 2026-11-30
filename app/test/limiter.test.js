const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Limiter, tightest } = require("../src/main/limiter");
const { AbortError } = require("../src/main/segmented");
const { Settings } = require("../src/main/settings");

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pending = (p) => Promise.race([p.then(() => false), sleep(0).then(() => true)]);

// How long a take takes, in milliseconds.
async function timed(p) {
  const t0 = performance.now();
  await p;
  return performance.now() - t0;
}

test("a limiter with rate 0 lets every chunk through at once", async () => {
  const lim = new Limiter(0);
  assert.equal(lim.rate, 0);
  assert.equal(await timed(Promise.all([lim.take(100 * MB), lim.take(100 * MB)])) < 50, true);
  lim.charge(100 * MB); // nothing to charge against
  assert.equal(await timed(lim.take(1)) < 50, true);
});

test("waiters go in the order they asked", async () => {
  const lim = new Limiter(4 * MB);
  const order = [];
  // The bucket starts full with a quarter second of bytes, so the first two chunks go at once and the others queue.
  const asks = [0, 1, 2, 3].map((i) => lim.take(512 * 1024).then(() => order.push(i)));
  await Promise.all(asks);
  assert.deepEqual(order, [0, 1, 2, 3]);
});

test("a chunk bigger than the bucket still passes, and the next one pays for it", async () => {
  const lim = new Limiter(MB); // the bucket holds 256 KiB
  assert.equal(await timed(lim.take(512 * 1024)) < 50, true, "the first chunk goes at once");
  // 256 KiB of debt at 1 MiB/s is a quarter second.
  const wait = await timed(lim.take(512 * 1024));
  assert.ok(wait > 200 && wait < 450, `the second chunk waited ${wait.toFixed(0)} ms`);
});

test("a waiter whose signal aborts rejects with AbortError and the others are not held up", async () => {
  const lim = new Limiter(MB);
  await lim.take(512 * 1024); // 256 KiB of debt, a quarter second at 1 MiB/s
  const ctrl = new AbortController();
  const blocked = lim.take(256 * 1024, ctrl.signal);
  const next = lim.take(1024);
  assert.equal(await pending(blocked), true);
  ctrl.abort();
  await assert.rejects(blocked, AbortError);
  // The next waiter pays the debt only. Had the dead waiter kept its place, it would also wait for its 256 KiB, another quarter second.
  const wait = await timed(next);
  assert.ok(wait < 400, `the next waiter waited ${wait.toFixed(0)} ms`);
  await assert.rejects(lim.take(1, ctrl.signal), AbortError, "a signal that is already aborted rejects at once");
});

test("setRate takes effect at once for waiters that are already queued", async () => {
  const lim = new Limiter(64 * 1024); // 16 KiB bucket, so a 1 MiB chunk is 16 s of debt
  await lim.take(MB);
  const blocked = lim.take(1024);
  assert.equal(await pending(blocked), true);
  const t0 = performance.now();
  lim.setRate(64 * MB);
  await blocked;
  assert.ok(performance.now() - t0 < 200, "the waiter left within a moment of the faster rate");
});

test("setRate to 0 releases every waiter", async () => {
  const lim = new Limiter(64 * 1024);
  await lim.take(MB);
  const waiting = [lim.take(MB), lim.take(MB), lim.take(MB)];
  assert.equal(await pending(Promise.all(waiting)), true);
  lim.setRate(0);
  assert.equal(await timed(Promise.all(waiting)) < 50, true);
  assert.equal(lim.rate, 0);
});

test("a rate that is not a positive number means no limit", () => {
  for (const bad of [-5, NaN, Infinity, "fast", undefined, null]) assert.equal(new Limiter(bad).rate, 0, String(bad));
  assert.equal(new Limiter(1234).rate, 1234);
});

test("charge makes the next waiter wait for bytes that passed elsewhere", async () => {
  const lim = new Limiter(4 * MB); // the bucket holds 1 MiB
  lim.charge(1.5 * MB); // 0.5 MiB of debt is 125 ms at 4 MiB/s
  const wait = await timed(lim.take(1024));
  assert.ok(wait > 90 && wait < 300, `waited ${wait.toFixed(0)} ms`);
});

test("tightest picks the smallest rate that is set", () => {
  assert.equal(tightest(0, 0), 0);
  assert.equal(tightest(undefined, 5), 5);
  assert.equal(tightest(300, 100, 0), 100);
});

// ---------------------------------------------------------------- settings

test("the speed limit is off by default, and its size is kept between 1 KB/s and 1 TB/s", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "downy-limit-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = new Settings(dir);
  assert.equal(s.get().limitOn, false);
  assert.equal(s.get().speedLimit, 5 * MB);
  assert.equal(s.get().limitUnit, "MB");
  assert.equal(s.set({ limitOn: 1, speedLimit: 12.6 * MB, limitUnit: "KB" }).limitOn, true);
  assert.equal(s.get().speedLimit, Math.round(12.6 * MB));
  assert.equal(s.set({ speedLimit: 10 }).speedLimit, 1024);
  assert.equal(s.set({ speedLimit: -3 }).speedLimit, 1024);
  assert.equal(s.set({ speedLimit: 1e15 }).speedLimit, 1024 ** 4);
  assert.equal(s.set({ speedLimit: "fast" }).speedLimit, 1024 ** 4, "text that is not a number leaves the value alone");
  assert.equal(new Settings(dir).get().limitUnit, "KB", "the choice is saved");
});
