// Property tests for the local API and the window guard. Each property states a rule that an earlier fix made true.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const net = require("net");
const path = require("path");
const { pathToFileURL } = require("url");
const fc = require("fast-check");
const { fromApp } = require("../src/main/guard");

const TOKEN = "t".repeat(32);
const VERSION = /^\d+(\.\d+){0,3}$/;

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

function get(port, pathname, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, agent: false, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

// 8d598b7: any website could send a GET with an ext parameter and its text showed up in the window.
test("only a version number from a Chrome extension reaches the window, whatever a request sends", async (t) => {
  process.env.DOWNY_PORT = String(await freePort());
  const { startServer, PORT } = require("../src/main/server");
  const seen = [];
  const running = await startServer({
    token: TOKEN,
    extensionVersion: "2.2.1",
    settings: { get: () => ({}) },
    tools: { status: () => ({}) },
    cache: {},
    manager: { list: () => [] },
    prompts: {},
    actions: { extensionSeen: (v) => seen.push(v) },
  });
  t.after(() => new Promise((resolve) => {
    running.closeAllConnections();
    running.close(resolve);
  }));

  const ext = fc.oneof(fc.string({ maxLength: 20 }), fc.constantFrom("2.1.0", "2.2.1", "1", "1.2.3.4.5", "<b>hi</b>", "2.1.0\n", " 2.1"));
  const origin = fc.constantFrom(undefined, "chrome-extension://abcdefghijklmnop", "https://evil.example", "null", "chrome-extension-evil://x");
  await fc.assert(fc.asyncProperty(ext, origin, fc.boolean(), async (v, from, withToken) => {
    seen.length = 0;
    const headers = {};
    if (from) headers.Origin = from;
    if (withToken) headers["X-Downy-Token"] = TOKEN;
    await get(PORT, `/api/status?ext=${encodeURIComponent(v)}`, headers);
    for (const s of seen) assert.ok(s === null || VERSION.test(s), `the window got ${JSON.stringify(s)}`);
    if (!withToken && !from?.startsWith("chrome-extension://")) assert.deepEqual(seen, [], "a request with neither token nor extension origin counts");
  }), { numRuns: 300 });
});

// ae762d7: a dropped link or HTML file loaded in a window and used the preload API.
test("fromApp answers only the top frame of a page inside the renderer folder", () => {
  const RENDERER = path.join(__dirname, "..", "src", "renderer");
  const part = fc.constantFrom("index.html", "prompt.html", "..", ".", "main", "renderer", "renderer-evil", "a b", "%2e%2e");
  const where = fc.tuple(fc.constantFrom(RENDERER, RENDERER + "-evil", path.dirname(RENDERER), "C:\\"), fc.array(part, { maxLength: 4 }));
  const event = (url, sub) => {
    const mainFrame = { url };
    return { sender: { mainFrame }, senderFrame: sub ? { url } : mainFrame };
  };
  fc.assert(fc.property(where, fc.boolean(), fc.constantFrom("", "?id=1", "#x"), ([base, parts], sub, tail) => {
    const file = path.resolve(base, ...parts);
    const inside = file.startsWith(RENDERER + path.sep);
    assert.equal(fromApp(event(pathToFileURL(file).href + tail, sub)), inside && !sub, file);
    // The same path under any other scheme never counts.
    assert.equal(fromApp(event(`https://x${pathToFileURL(file).pathname}`, false)), false);
  }), { numRuns: 1000 });
});
