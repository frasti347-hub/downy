const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Limiter, tightest } = require("../src/main/limiter");
const { downloadStream, streamDone, AbortError } = require("../src/main/segmented");
const { Manager } = require("../src/main/manager");
const { Settings } = require("../src/main/settings");
const { tempDir, fileServer, randomBytes } = require("./helpers");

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

// ------------------------------------------------------------- throughput

function windowRate(samples, fromMs, toMs) {
  let start = samples[0];
  let end = samples[0];
  for (const s of samples) {
    if (s[0] <= fromMs) start = s;
    if (s[0] <= toMs) end = s;
  }
  const dt = (end[0] - start[0]) / 1000;
  return { rate: dt > 0 ? (end[1] - start[1]) / dt : 0, dt, bytes: end[1] - start[1] };
}

function makeRecorder(t0) {
  const samples = [[0, 0]];
  let total = 0;
  let maxChunk = 0;
  return {
    samples,
    total: () => total,
    maxChunk: () => maxChunk,
    onBytes: (n) => {
      total += n;
      if (n > maxChunk) maxChunk = n;
      samples.push([performance.now() - t0, total]);
    },
  };
}

function rateTolerance(connections, maxChunk, rate, windowSec, burstRate = rate) {
  return (connections * maxChunk + 0.25 * burstRate + 0.1 * rate) / (rate * windowSec);
}

test("shared limiter caps 3 concurrent 8-connection downloads at R", async (t) => {
  const R = 8 * MB;
  const body = randomBytes(64 * MB);
  const { base } = await fileServer(t, { "/a": { body }, "/b": { body }, "/c": { body } });
  const dir = tempDir(t);
  const lim = new Limiter(R);
  const ctrl = new AbortController();
  const t0 = performance.now();
  const rec = makeRecorder(t0);

  const runs = ["/a", "/b", "/c"].map((p, i) => downloadStream(
    { url: `${base}${p}`, headers: {}, path: path.join(dir, `f${i}.bin`), size: 0, segments: null },
    {
      connections: 8,
      signal: ctrl.signal,
      onBytes: rec.onBytes,
      throttle: (n, s) => lim.take(n, s),
      refresh: async () => {},
    },
  ));

  await sleep(4150);
  ctrl.abort();
  await Promise.all(runs.map((r) => assert.rejects(r, AbortError)));

  const { rate, dt } = windowRate(rec.samples, 1000, 4000);
  const maxChunk = rec.maxChunk();
  // Each of the 24 connections can hold at most one chunk past the limiter before it waits,
  // plus the 0.25 s burst and 0.1 s timer jitter, divided by R times the 3 s window.
  const tol = rateTolerance(24, maxChunk, R, 3);
  t.diagnostic(`shared cap: rate=${(rate / MB).toFixed(2)} MiB/s, window=${dt.toFixed(3)} s, tol=+/-${(tol * 100).toFixed(1)}%, maxChunk=${maxChunk} B`);
  assert.ok(
    Math.abs(rate - R) <= R * tol,
    `combined rate ${(rate / MB).toFixed(2)} MiB/s must stay within ${(tol * 100).toFixed(1)}% of ${(R / MB).toFixed(2)} MiB/s`,
  );
});

test("per-download limiter holds A at 1 MiB/s while B takes the rest of the 8 MiB/s global cap", async (t) => {
  const globalRate = 8 * MB;
  const rateA = 1 * MB;
  const expectedB = globalRate - rateA;
  const body = randomBytes(64 * MB);
  const { base } = await fileServer(t, { "/a": { body }, "/b": { body } });
  const dir = tempDir(t);
  const globalLim = new Limiter(globalRate);
  const limA = new Limiter(rateA);
  const ctrl = new AbortController();
  const t0 = performance.now();
  const recA = makeRecorder(t0);
  const recB = makeRecorder(t0);

  const runA = downloadStream(
    { url: `${base}/a`, headers: {}, path: path.join(dir, "a.bin"), size: 0, segments: null },
    {
      connections: 8,
      signal: ctrl.signal,
      onBytes: recA.onBytes,
      throttle: async (n, s) => {
        await limA.take(n, s);
        await globalLim.take(n, s);
      },
      refresh: async () => {},
    },
  );
  const runB = downloadStream(
    { url: `${base}/b`, headers: {}, path: path.join(dir, "b.bin"), size: 0, segments: null },
    {
      connections: 8,
      signal: ctrl.signal,
      onBytes: recB.onBytes,
      throttle: (n, s) => globalLim.take(n, s),
      refresh: async () => {},
    },
  );

  await sleep(4150);
  ctrl.abort();
  await Promise.all([assert.rejects(runA, AbortError), assert.rejects(runB, AbortError)]);

  const winA = windowRate(recA.samples, 1000, 4000);
  const winB = windowRate(recB.samples, 1000, 4000);
  const tolA = rateTolerance(8, recA.maxChunk(), rateA, 3);
  const tolB = rateTolerance(8, recB.maxChunk(), expectedB, 3, globalRate);
  t.diagnostic(`per-download: A=${(winA.rate / MB).toFixed(2)} MiB/s (tol +/-${(tolA * 100).toFixed(1)}%), B=${(winB.rate / MB).toFixed(2)} MiB/s (tol +/-${(tolB * 100).toFixed(1)}%), window=${winA.dt.toFixed(3)}/${winB.dt.toFixed(3)} s, maxChunk=${recA.maxChunk()}/${recB.maxChunk()} B`);
  assert.ok(
    Math.abs(winA.rate - rateA) <= rateA * tolA,
    `A rate ${(winA.rate / MB).toFixed(2)} MiB/s must stay within ${(tolA * 100).toFixed(1)}% of 1.00 MiB/s`,
  );
  assert.ok(
    Math.abs(winB.rate - expectedB) <= expectedB * tolB,
    `B rate ${(winB.rate / MB).toFixed(2)} MiB/s must stay near ${(expectedB / MB).toFixed(2)} MiB/s within ${(tolB * 100).toFixed(1)}%`,
  );
});

test("setRate changes throughput live without restarting segments or duplicating bytes", async (t) => {
  const r1 = 2 * MB;
  const r2 = 8 * MB;
  const body = randomBytes(28 * MB + 123);
  const { base, log } = await fileServer(t, { "/v": { body } });
  const dir = tempDir(t);
  const st = { url: `${base}/v`, headers: {}, path: path.join(dir, "live.bin"), size: 0, segments: null };
  const lim = new Limiter(r1);
  const t0 = performance.now();
  const rec = makeRecorder(t0);

  const run = downloadStream(st, {
    connections: 8,
    signal: new AbortController().signal,
    onBytes: rec.onBytes,
    throttle: (n, s) => lim.take(n, s),
    refresh: async () => {},
  });

  await sleep(1500);
  const logAtChange = log.length;
  lim.setRate(r2);
  await run;

  const before = windowRate(rec.samples, 500, 1500);
  const after = windowRate(rec.samples, 2000, 4000);
  const tolBefore = rateTolerance(8, rec.maxChunk(), r1, 1);
  const tolAfter = rateTolerance(8, rec.maxChunk(), r2, 2);
  t.diagnostic(`live change: before=${(before.rate / MB).toFixed(2)} MiB/s (w=${before.dt.toFixed(3)}s, tol +/-${(tolBefore * 100).toFixed(1)}%), after=${(after.rate / MB).toFixed(2)} MiB/s (w=${after.dt.toFixed(3)}s, tol +/-${(tolAfter * 100).toFixed(1)}%), maxChunk=${rec.maxChunk()} B`);

  assert.ok(
    Math.abs(before.rate - r1) <= r1 * tolBefore,
    `rate before change ${(before.rate / MB).toFixed(2)} MiB/s must be near 2.00 MiB/s`,
  );
  assert.ok(
    Math.abs(after.rate - r2) <= r2 * tolAfter,
    `rate after change ${(after.rate / MB).toFixed(2)} MiB/s must be near 8.00 MiB/s`,
  );
  assert.ok(fs.readFileSync(st.path).equals(body), "file on disk must match source byte-for-byte");
  assert.equal(rec.total(), body.length, "onBytes total must equal file size so no byte was fetched twice");
  const priorStarts = new Set(log.slice(0, logAtChange).map((r) => r.range).filter((r) => r && r !== "bytes=0-0"));
  for (const r of log.slice(logAtChange)) {
    assert.equal(priorStarts.has(r.range), false, `range ${r.range} after setRate must not restart an existing segment`);
  }
});

test("pausing a throttled download resumes from saved progress without restarting", async (t) => {
  const body = randomBytes(12 * MB + 17);
  const { base } = await fileServer(t, { "/v": { body } });
  const dir = tempDir(t);
  const st = { url: `${base}/v`, headers: {}, path: path.join(dir, "resume.bin"), size: 0, segments: null };
  const lim = new Limiter(2 * MB);
  const ctrl1 = new AbortController();
  let bytes1 = 0;

  const run1 = downloadStream(st, {
    connections: 8,
    signal: ctrl1.signal,
    onBytes: (n) => (bytes1 += n),
    throttle: (n, s) => lim.take(n, s),
    refresh: async () => {},
  });
  await sleep(1000);
  ctrl1.abort();
  await assert.rejects(run1, AbortError);

  let bytes2 = 0;
  await downloadStream(st, {
    connections: 8,
    signal: new AbortController().signal,
    onBytes: (n) => (bytes2 += n),
    refresh: async () => {},
  });

  assert.ok(fs.readFileSync(st.path).equals(body), "resumed file must match source byte-for-byte");
  assert.equal(streamDone(st), true, "stream must be marked done after resume");
  assert.ok(bytes1 > 0 && bytes2 > 0 && bytes2 < body.length, `second run counted ${bytes2} B of ${body.length} B after ${bytes1} B in first run`);
});

test("work stealing splits slow tails even when a limiter caps total throughput", async (t) => {
  const body = randomBytes(12 * MB);
  const slow = 512 * 1024;
  const { base } = await fileServer(t, { "/v": { body } }, { rate: { "127.0.0.1": slow } });
  const dir = tempDir(t);
  const st = { url: `${base}/v`, headers: {}, path: path.join(dir, "steal.bin"), size: 0, segments: null };
  const routes = [
    { name: "Slow", address: "127.0.0.1", primary: true },
    { name: "Fast", address: "127.0.0.2", primary: false },
  ];
  const lim = new Limiter(6 * MB);
  const initialCount = 2 * routes.length;
  const t0 = performance.now();

  await downloadStream(st, {
    connections: 2,
    routes,
    signal: new AbortController().signal,
    onBytes: () => {},
    throttle: (n, s) => lim.take(n, s),
    refresh: async () => {},
  });
  const took = performance.now() - t0;
  const alone = (body.length / initialCount / slow) * 1000;

  assert.ok(fs.readFileSync(st.path).equals(body), "downloaded file must match source");
  assert.equal(streamDone(st), true, "stream must finish completely");
  assert.ok(st.segments.length > initialCount, `segments grew from ${initialCount} to ${st.segments.length} via work stealing`);
  assert.ok(took < alone / 2, `finished in ${took.toFixed(0)} ms, faster than waiting ${alone} ms on slow route`);
});

test("Manager setLimit persists job cap, clears invalid values, and computes ytdlpRate", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downy-mgr-limit-"));
  const dataDir = path.join(root, "data");
  const settings = new Settings(root);
  const managers = [];
  t.after(async () => {
    for (const m of managers) await m.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });

  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "downloads.json"), JSON.stringify([
    { id: "j1", status: "paused", kind: "video", mode: "ytdlp", created: 1, order: 1, streams: [] },
  ]));

  const m1 = new Manager({ dataDir, cache: {}, settings });
  managers.push(m1);

  assert.equal(m1.ytdlpRate(m1.get("j1"), 4), 0, "ytdlpRate is 0 with no global or job cap");

  m1.setLimit("j1", 512 * 1024);
  assert.equal(m1.get("j1").limit, 512 * 1024, "setLimit stores the cap on the job");
  assert.equal(m1.public(m1.get("j1")).limit, 512 * 1024, "public() reports the stored limit");

  const m2 = new Manager({ dataDir, cache: {}, settings });
  managers.push(m2);
  assert.equal(m2.public(m2.get("j1")).limit, 512 * 1024, "per-download limit survives save and reload");

  settings.set({ limitOn: true, speedLimit: 5 * MB });
  assert.equal(m2.ytdlpRate(m2.get("j1"), 4), Math.floor((512 * 1024) / 4), "ytdlpRate uses job cap when smaller than global");

  m2.setLimit("j1", 10 * MB);
  assert.equal(m2.ytdlpRate(m2.get("j1"), 4), Math.floor((5 * MB) / 4), "ytdlpRate uses global cap when smaller than job");

  m2.setLimit("j1", 10000);
  assert.equal(m2.ytdlpRate(m2.get("j1"), 3), 3333, "ytdlpRate floors per-connection rate");

  assert.equal(m2.ytdlpRate({ ...m2.get("j1"), clip: { start: 5, end: 15 } }, 4), 0, "ytdlpRate is 0 for a clip");

  for (const bad of [0, -1024, "fast", NaN, null]) {
    m2.setLimit("j1", 2 * MB);
    m2.setLimit("j1", bad);
    assert.equal(m2.public(m2.get("j1")).limit, 0, `setLimit(${String(bad)}) clears the job cap`);
  }
  assert.equal(m2.ytdlpRate(m2.get("j1"), 4), Math.floor((5 * MB) / 4), "clearing job cap leaves global cap in ytdlpRate");

  settings.set({ limitOn: false });
  assert.equal(m2.ytdlpRate(m2.get("j1"), 4), 0, "turning global limit off brings ytdlpRate back to 0");
});
