const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { once } = require("events");
const { classify, parseGrab, eachLimited, MAX_LINKS } = require("../src/main/grab");
const { Manager } = require("../src/main/manager");
const { fileServer, randomBytes, tempDir } = require("./helpers");

test("classify keeps links to files and sorts them by type", () => {
  assert.deepEqual(classify("https://example.com/dl/Setup%20v2.EXE#top"), { url: "https://example.com/dl/Setup%20v2.EXE", name: "Setup v2.EXE", ext: "exe", type: "program" });
  assert.equal(classify("https://example.com/a/book.pdf?x=1").type, "document");
  assert.equal(classify("https://example.com/a/b.torrent").type, "other");
  for (const url of ["https://example.com/", "https://example.com/about.html", "https://example.com/index.php?f=a.zip", "https://example.com/v1.2", "mailto:a@b.c", "javascript:void(0)", "nope"]) {
    assert.equal(classify(url), null, url);
  }
});

test("parseGrab drops repeats and pages, counts each type and caps the list", () => {
  const g = parseGrab({ url: "https://www.files.example/list", title: "  Driver downloads " }, [
    { url: "https://files.example/a.zip", text: "Get   the archive" },
    { url: "https://files.example/a.zip#again", text: "again" },
    { url: "https://files.example/b.pdf", text: "b.pdf" },
    { url: "https://files.example/next.html", text: "Next page" },
  ]);
  assert.equal(g.title, "Driver downloads");
  assert.equal(g.site, "files.example");
  assert.deepEqual(g.entries.map((e) => [e.id, e.name, e.text]), [["0", "a.zip", "Get the archive"], ["1", "b.pdf", ""]]);
  assert.deepEqual(g.types, [{ id: "archive", label: "Archives", count: 1 }, { id: "document", label: "Documents", count: 1 }]);

  const many = Array.from({ length: MAX_LINKS + 5 }, (_, i) => ({ url: `https://x.example/${i}.bin` }));
  assert.equal(parseGrab({ url: "https://x.example/" }, many).entries.length, MAX_LINKS);
  assert.equal(parseGrab({}, "not a list").title, "This page");
});

test("eachLimited runs at most `limit` at once and keeps results in order", async () => {
  let running = 0;
  let most = 0;
  const out = await eachLimited([1, 2, 3, 4, 5], 2, async (n) => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    if (n === 3) throw new Error("three");
    return n * 10;
  });
  assert.equal(most, 2);
  assert.deepEqual(out.map((r) => (r.ok ? r.value : r.error)), [10, 20, "three", 40, 50]);
});

test("addLinks downloads the links that work as one batch, with each site's cookies, and lists the rest", async (t) => {
  const a = randomBytes(300 * 1024);
  const b = randomBytes(200 * 1024);
  const srv = await fileServer(t, {
    "/a.bin": { body: a },
    "/b.bin": { body: b },
    "/page.zip": { body: Buffer.from("<html>"), type: "text/html" },
  });
  const root = tempDir(t, "downy-grab-");
  const values = { downloadDir: path.join(root, "Downy"), connections: 2, maxActive: 3, organize: true };
  const m = new Manager({ dataDir: path.join(root, "data"), cache: {}, settings: { get: () => values } });
  t.after(() => m.shutdown());

  const finished = once(m, "batch-finished");
  const origin = new URL(srv.base).origin;
  const res = await m.addLinks(
    [{ url: `${srv.base}/a.bin`, name: "a.bin" }, { url: `${srv.base}/page.zip`, name: "page.zip" }, { url: `${srv.base}/b.bin`, name: "b.bin" }],
    { referrer: "https://files.example/list", cookies: { [origin]: "sid=1" } },
  );
  assert.equal(res.added, 2);
  assert.deepEqual(res.failed.map((f) => f.name), ["page.zip"]);
  assert.match(res.failed[0].error, /web page/);
  const [b0] = await finished;
  assert.equal(b0.saved, 2);
  const files = m.list().filter((d) => d.batch === res.batch);
  assert.deepEqual(files.map((d) => d.title).sort(), ["a.bin", "b.bin"]);
  assert.equal(files[0].batchMode, "all");
  for (const d of files) assert.ok(fs.readFileSync(d.filepath).equals(d.title === "a.bin" ? a : b));
  assert.ok(srv.log.every((r) => r.headers.cookie === "sid=1" && r.headers.referer === "https://files.example/list"));

  await assert.rejects(m.addLinks([{ url: `${srv.base}/page.zip`, name: "page.zip" }]), /web page/);
});
