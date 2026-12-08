// Property tests for the segmented downloader. Each property states a rule that an earlier fix made true.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const path = require("path");
const fc = require("fast-check");
const { downloadStream, streamDone, streamBytes, AbortError } = require("../src/main/segmented");
const { tempDir, fileServer, randomBytes } = require("./helpers");

const KB = 1024;
const roundTrip = (st) => JSON.parse(JSON.stringify(st)); // what the manager saves and reads back

function opts(signal, onBytes = () => {}) {
  return { connections: 4, signal, onBytes, refresh: async () => assert.fail("refresh was not expected") };
}

// Pauses after `at` bytes, like the Pause button, and returns the saved stream.
async function pausedRun(st, connections, at) {
  const ctrl = new AbortController();
  let bytes = 0;
  const o = { ...opts(ctrl.signal, (n) => (bytes += n) >= at && ctrl.abort()), connections };
  try {
    await downloadStream(st, o);
  } catch (e) {
    assert.ok(e instanceof AbortError, e.message);
  }
  return roundTrip(st);
}

// The resume path saved segments across pauses, and the offset path came with clips: any pause point,
// any number of connections and any part of the file give the exact bytes and ask only for that part.
test("a download paused anywhere and resumed gives the exact bytes and asks only for its part", async (t) => {
  const body = randomBytes(3 * 1024 * KB + 77);
  const { base, log } = await fileServer(t, { "/v": { body } });
  const dir = tempDir(t);
  let run = 0;
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: body.length - 1 }), fc.integer({ min: 1, max: body.length }),
    fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }), fc.double({ min: 0, max: 1, noNaN: true }),
    async (from, len, first, second, when) => {
      const size = Math.min(len, body.length - from);
      const part = body.subarray(from, from + size);
      log.length = 0;
      let st = { url: `${base}/v`, headers: {}, path: path.join(dir, `p${run++}.bin`), offset: from, size, ranges: true, segments: null };
      st = await pausedRun(st, first, Math.floor(size * when));
      assert.ok(streamBytes(st) <= size);
      if (!streamDone(st)) await downloadStream(st, { ...opts(new AbortController().signal), connections: second });
      assert.equal(streamDone(st), true);
      assert.ok(fs.readFileSync(st.path).equals(part), "the file matches the part byte for byte");
      for (const r of log) {
        const [a, b] = /^bytes=(\d+)-(\d+)$/.exec(r.range).slice(1).map(Number);
        assert.ok(a >= from && b < from + size, `${r.range} stays inside ${from}-${from + size - 1}`);
      }
    },
  ), { numRuns: 40 });
});

// 0f58ed1: a download from a server without Range support or a size was cut off and counted as finished.
test("a cut off download from a server without ranges or a size is never done, and the next run gets every byte", async (t) => {
  let body = Buffer.alloc(0);
  let cutAt = -1;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    if (cutAt < 0) return res.end(body);
    res.write(body.subarray(0, cutAt), () => setTimeout(() => res.destroy(), 20));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const url = `http://127.0.0.1:${server.address().port}/v`;
  const dir = tempDir(t);
  let run = 0;
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 300 * KB }), fc.double({ min: 0, max: 0.99, noNaN: true }), async (size, cut) => {
    body = randomBytes(size);
    cutAt = Math.floor(size * cut);
    let st = { url, headers: {}, path: path.join(dir, `c${run++}.bin`), size: 0, segments: null };
    await downloadStream(st, opts(new AbortController().signal)).catch(() => {});
    st = roundTrip(st);
    assert.equal(streamDone(st), false, `cut at ${cutAt} of ${size} counts as finished`);
    cutAt = -1;
    await downloadStream(st, opts(new AbortController().signal));
    assert.equal(streamDone(st), true);
    assert.ok(fs.readFileSync(st.path).equals(body));
  }), { numRuns: 40 });
});
