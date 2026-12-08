const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Manager, linkKey } = require("../src/main/manager");
const { tempDir } = require("./helpers");

// A Manager over saved rows, like Downy after a restart. Nothing in these rows runs.
function withRows(t, rows) {
  const root = tempDir(t, "downy-dupes-");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(root, "saved.bin");
  fs.writeFileSync(file, "x");
  const filled = rows.map((r, i) => ({ id: `j${i}`, created: 1000 + i, downloaded: 0, streams: [], ...r, filepath: r.filepath === "here" ? file : r.filepath || "" }));
  fs.writeFileSync(path.join(dataDir, "downloads.json"), JSON.stringify(filled));
  const m = new Manager({ dataDir, cache: {}, settings: { get: () => ({ downloadDir: path.join(root, "Downy"), connections: 4, maxActive: 3 }) } });
  t.after(() => m.shutdown());
  return m;
}

test("linkKey matches the same YouTube video across link styles and ignores the #part", () => {
  assert.equal(linkKey("https://youtu.be/abc123"), "youtube:abc123");
  assert.equal(linkKey("https://www.youtube.com/watch?v=abc123&list=PLx&t=30"), "youtube:abc123");
  assert.equal(linkKey("https://www.youtube.com/shorts/abc123"), "youtube:abc123");
  assert.equal(linkKey("https://Example.com/files/a.zip#top"), "https://example.com/files/a.zip");
  assert.equal(linkKey("https://example.com/files/"), "https://example.com/files");
  assert.equal(linkKey("not a link"), "");
});

test("duplicates finds a saved file by its link while the file is still on disk", (t) => {
  const m = withRows(t, [
    { kind: "file", source: "web", url: "https://example.com/a.zip", filename: "a.zip", expected: 10, status: "done", filepath: "here", finished: 5000 },
    { kind: "file", source: "web", url: "https://example.com/gone.zip", filename: "gone.zip", expected: 10, status: "done", filepath: "C:/nowhere/gone.zip" },
    { kind: "file", source: "web", url: "https://example.com/bad.zip", filename: "bad.zip", expected: 10, status: "error" },
  ]);
  const [d] = m.duplicates({ url: "https://example.com/a.zip#x" });
  assert.equal(d.id, "j0");
  assert.equal(d.status, "done");
  assert.equal(d.filename, "saved.bin");
  assert.deepEqual(m.duplicates({ url: "https://example.com/gone.zip" }), [], "a deleted file is not a duplicate");
  assert.deepEqual(m.duplicates({ url: "https://example.com/bad.zip" }), [], "a failed download is not a duplicate");
});

test("duplicates matches a file by name and size when its signed link changed", (t) => {
  const m = withRows(t, [
    { kind: "file", source: "web", url: "https://cdn.example.com/x.iso?sig=1", filename: "Setup.ISO", expected: 4096, status: "paused" },
  ]);
  assert.equal(m.duplicates({ url: "https://cdn.example.com/x.iso?sig=2", filename: "setup.iso", size: 4096 }).length, 1);
  assert.deepEqual(m.duplicates({ url: "https://cdn.example.com/x.iso?sig=2", filename: "setup.iso", size: 4097 }), []);
  assert.deepEqual(m.duplicates({ url: "https://cdn.example.com/x.iso?sig=2", filename: "setup.iso", size: 0 }), [], "an unknown size never matches by name");
});

test("duplicates finds every format of a YouTube video, newest first, and haveVideos lists the videos Downy has", (t) => {
  const m = withRows(t, [
    { kind: "video", source: "youtube", videoId: "abc123", url: "https://www.youtube.com/watch?v=abc123", label: "1080p", status: "done", filepath: "here", finished: 2000 },
    { kind: "mp3", source: "youtube", videoId: "abc123", url: "https://youtu.be/abc123", label: "MP3", status: "queued", created: 9000 },
    { kind: "video", source: "youtube", videoId: "zzz999", url: "https://www.youtube.com/watch?v=zzz999", label: "720p", status: "cancelled" },
  ]);
  const found = m.duplicates({ url: "https://youtu.be/abc123?si=share" });
  assert.deepEqual(found.map((d) => d.label), ["MP3", "1080p"]);
  assert.deepEqual(m.haveVideos(["abc123", "zzz999", "nope"]), ["abc123"]);
});

test("dupeNote says what Downy already has and when", () => {
  globalThis.window = {};
  require("../src/renderer/dupes.js");
  const { dupeNote, dupeAction } = globalThis.window;
  const now = new Date(2026, 11, 2, 15, 0).getTime();
  assert.equal(dupeNote([], now), "");
  const saved = [
    { kind: "video", label: "1080p", status: "done", finished: now - 86400000 },
    { kind: "mp3", label: "MP3", status: "done", finished: now - 3 * 86400000 },
  ];
  assert.equal(dupeNote(saved, now), "You already have this as 1080p and MP3, saved yesterday");
  assert.match(dupeNote([{ kind: "file", status: "done", finished: new Date(2026, 10, 20).getTime() }], now), /^You already have this, saved on .*20/);
  assert.equal(dupeNote([{ kind: "file", status: "downloading", progress: 0.456 }, ...saved], now), "This is already in your downloads, 46% done");
  assert.equal(dupeAction(saved), "Show file");
  assert.equal(dupeAction([{ status: "paused" }]), "Show download");
});
