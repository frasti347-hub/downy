const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { once } = require("events");
const { Manager } = require("../src/main/manager");
const tools = require("../src/main/tools");
const { fileServer, randomBytes } = require("./helpers");

// Videos the fake YouTube knows. Each has video files at its heights and one audio file.
const VIDEOS = {
  aaaaaaaaaaa: { title: "Alpha", heights: [1080, 720, 360] },
  bbbbbbbbbbb: { title: "Bravo", heights: [360] },
  ddddddddddd: { title: "Delta", heights: [720] },
};

const entry = (id, title) => ({
  id, title, duration: 60, url: `https://www.youtube.com/watch?v=${id}`, thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
});
const LISTING = {
  id: "PLmix", title: "My: Mix?", url: "https://www.youtube.com/playlist?list=PLmix", channel: "Someone",
  entries: [
    entry("aaaaaaaaaaa", "Alpha"), entry("bbbbbbbbbbb", "Bravo"), entry("ccccccccccc", "Charlie, private"), entry("ddddddddddd", "Delta"),
  ],
};
const files = () => {
  const out = { "/a.m4a": { body: randomBytes(3000) } };
  for (const [id, v] of Object.entries(VIDEOS)) for (const h of v.heights) out[`/${id}.${h}.mp4`] = { body: randomBytes(4000 + h) };
  return out;
};

function info(base, id) {
  const v = VIDEOS[id];
  return {
    id, title: v.title, duration: 60, thumbnail: "",
    formats: [
      ...v.heights.map((h) => ({ format_id: `v${h}`, ext: "mp4", protocol: "https", url: `${base}/${id}.${h}.mp4`, vcodec: "avc1.64001f", acodec: "none", height: h, fps: 30, filesize: 4000 + h })),
      { format_id: "140", ext: "m4a", protocol: "https", url: `${base}/a.m4a`, vcodec: "none", acodec: "mp4a.40.2", abr: 128, filesize: 3000 },
    ],
  };
}

// `hold()` keeps every format lookup waiting until the function it returns is called.
function setup(t, base, { saved, root, settings } = {}) {
  root ||= fs.mkdtempSync(path.join(os.tmpdir(), "downy-playlist-"));
  const values = { downloadDir: path.join(root, "Downy"), connections: 4, maxActive: 3, organize: true, ...settings };
  const gets = [];
  let held = null;
  const cache = {
    get: async (url) => {
      gets.push(url);
      if (held) await held;
      const id = new URL(url).searchParams.get("v");
      if (!VIDEOS[id]) throw new Error(`ERROR: [youtube] ${id}: Private video. Sign in if you've been granted access to this video`);
      return { info: info(base, id), file: "" };
    },
  };
  const dataDir = path.join(root, "data");
  if (saved) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "downloads.json"), JSON.stringify(saved));
  }
  const m = new Manager({ dataDir, cache, settings: { get: () => values } });
  // ffmpeg is replaced by a stand-in that writes the output file.
  const calls = [];
  m.ffmpeg = async (args) => {
    calls.push(args);
    fs.writeFileSync(args[args.length - 1], "merged");
  };
  t.mock.method(tools, "find", () => "ffmpeg");
  let release = () => {};
  const hold = () => {
    held = new Promise((resolve) => (release = resolve));
    return () => {
      held = null;
      release();
    };
  };
  t.after(async () => {
    release(); // a lookup that is still waiting would keep shutdown waiting
    await m.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { m, values, gets, calls, hold, root, dataDir };
}

const until = async (check, what) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(check(), what);
};
const statusOf = (m) => Object.fromEntries(m.list().map((d) => [d.title, d.status]));
const finishedAfter = (m, n) => new Promise((resolve) => {
  const done = [];
  m.on("finished", (d) => {
    done.push(d);
    if (done.length === n) resolve(done);
  });
});

test("the picked videos become one batch in the playlist's order, in a folder named after the playlist", async (t) => {
  const srv = await fileServer(t, files());
  const { m, values, gets, hold } = setup(t, srv.base);
  hold();
  const { batch, downloads } = m.addPlaylist(LISTING, ["ddddddddddd", "aaaaaaaaaaa", "not in the list"], "v720");

  // Listing order, not the order the ids came in, and only the picked ones.
  assert.deepEqual(downloads.map((d) => [d.title, d.batchIndex, d.batch]), [["Alpha", 1, batch], ["Delta", 2, batch]]);
  assert.deepEqual(downloads.map((d) => d.batchMode), ["one", "one"]);
  assert.deepEqual(m.batchJobs(batch).map((j) => j.title), ["Alpha", "Delta"]);
  assert.deepEqual(downloads.map((d) => [d.kind, d.folder, d.label, d.source]), Array(2).fill(["video", "720p", "MP4 file, quality 720p HD", "youtube"]));
  assert.equal(downloads[0].thumbnail, "https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg");

  // The first video starts, the second waits its turn, and nothing was read from YouTube for the rest.
  assert.deepEqual(gets, ["https://www.youtube.com/watch?v=aaaaaaaaaaa"]);
  assert.equal(m.get(downloads[1].id).status, "queued");

  const job = m.get(downloads[0].id);
  assert.equal(m.dirFor(job).rel, "YouTube/720p/My Mix");
  assert.equal(m.dirFor(job).abs, path.join(values.downloadDir, "YouTube", "720p", "My Mix"));
  values.organize = false;
  assert.equal(m.dirFor(job).rel, "YouTube/My Mix");
  assert.deepEqual(m.target(job), { dir: path.join(values.downloadDir, "YouTube", "My Mix"), name: "Alpha (720p).mp4" });
});

test("audio qualities keep their own format folder inside the playlist folder", (t) => {
  const { m } = setup(t, "http://unused");
  const draft = (quality) => m.draftEntry(entry("aaaaaaaaaaa", "Alpha"), quality, "My: Mix?");
  assert.equal(m.dirFor(draft("mp3")).rel, "YouTube/MP3/My Mix");
  assert.equal(m.dirFor(draft("m4a")).rel, "YouTube/M4A/My Mix");
  assert.equal(m.targetName(draft("mp3")), "Alpha.mp3");
  assert.throws(() => m.draftEntry(entry("aaaaaaaaaaa", "Alpha"), "v999", "x"), /not available/);
});

test("addPlaylist refuses a pick that matches no video", (t) => {
  const { m } = setup(t, "http://unused");
  assert.throws(() => m.addPlaylist(LISTING, [], "v720"), /Pick at least one video/);
  assert.throws(() => m.addPlaylist(LISTING, ["zzzzzzzzzzz"], "v720"), /Pick at least one video/);
  assert.throws(() => m.addPlaylist(LISTING, ["aaaaaaaaaaa"], "v999"), /not available/);
  assert.deepEqual(m.list(), []);
});

test("each video reads its formats when its turn comes and then downloads like any other file", async (t) => {
  const srv = await fileServer(t, files());
  const { m, values, gets, calls } = setup(t, srv.base);
  const finished = finishedAfter(m, 2);
  const ended = once(m, "batch-finished");
  m.addPlaylist(LISTING, ["aaaaaaaaaaa", "ddddddddddd"], "v720");
  const [alpha, delta] = await finished;

  assert.equal(alpha.status, "done");
  const folder = path.join(values.downloadDir, "YouTube", "720p", "My Mix");
  assert.deepEqual([alpha.filepath, delta.filepath], [path.join(folder, "Alpha (720p).mp4"), path.join(folder, "Delta (720p).mp4")]);
  assert.equal(fs.readFileSync(alpha.filepath, "utf8"), "merged");
  assert.equal(alpha.dir, "YouTube/720p/My Mix");
  assert.deepEqual(gets, ["aaaaaaaaaaa", "ddddddddddd"].map((id) => `https://www.youtube.com/watch?v=${id}`));
  assert.equal(calls.length, 2);

  // The 720p video and the audio of each video were fetched, and no other height.
  assert.deepEqual(srv.requested().sort(), ["/a.m4a", "/aaaaaaaaaaa.720.mp4", "/ddddddddddd.720.mp4"]);
  const [summary] = await ended;
  assert.deepEqual([summary.count, summary.saved, summary.failed], [2, 2, 0]);
});

test("a video without the height asked for takes the next height down and stays in the same folder", async (t) => {
  const srv = await fileServer(t, files());
  const { m, values } = setup(t, srv.base);
  const finished = finishedAfter(m, 2);
  m.addPlaylist(LISTING, ["aaaaaaaaaaa", "bbbbbbbbbbb"], "v720");
  const [, bravo] = await finished;

  // Bravo only has 360p. It keeps the 720p folder and says what it really is.
  assert.equal(bravo.filepath, path.join(values.downloadDir, "YouTube", "720p", "My Mix", "Bravo (360p).mp4"));
  assert.equal(bravo.label, "MP4 file, quality 360p");
  assert.ok(srv.requested().includes("/bbbbbbbbbbb.360.mp4"));
});

test("a video that cannot be read fails alone and the batch goes on with the next file", async (t) => {
  const srv = await fileServer(t, files());
  const { m } = setup(t, srv.base);
  const ended = once(m, "batch-finished", { signal: AbortSignal.timeout(5000) });
  const { batch } = m.addPlaylist(LISTING, ["aaaaaaaaaaa", "ccccccccccc", "ddddddddddd"], "v720");
  const [summary] = await ended;

  assert.deepEqual(summary, { id: batch, count: 3, saved: 2, failed: 1 });
  assert.deepEqual(statusOf(m), { Alpha: "done", "Charlie, private": "error", Delta: "done" });
  const failed = m.list().find((d) => d.title === "Charlie, private");
  assert.match(failed.error, /Private video/);
  assert.equal(srv.requested().some((p) => p.startsWith("/ccc")), false);
});

test("pausing a video while its formats are read stops it, and resuming starts it over", async (t) => {
  const srv = await fileServer(t, files());
  const { m, hold } = setup(t, srv.base);
  const release = hold();
  const { downloads } = m.addPlaylist(LISTING, ["aaaaaaaaaaa"], "v720");
  const id = downloads[0].id;
  m.pause(id);
  release();
  await until(() => m.get(id).status === "paused", "the video paused");
  assert.deepEqual(srv.requested(), [], "nothing was downloaded");

  m.resume(id);
  await until(() => m.get(id).status === "done", "the video finished after resuming");
  assert.ok(srv.requested().includes("/aaaaaaaaaaa.720.mp4"));
});

test("a playlist video that was waiting when Downy closed reads its formats when Downy starts again", async (t) => {
  const srv = await fileServer(t, files());
  const before = setup(t, srv.base);
  const release = before.hold();
  before.m.addPlaylist(LISTING, ["aaaaaaaaaaa", "ddddddddddd"], "v720");
  const stopped = before.m.shutdown({ resume: true }); // an update restarts Downy
  release();
  await stopped;
  const saved = JSON.parse(fs.readFileSync(path.join(before.dataDir, "downloads.json"), "utf8"));
  assert.deepEqual(saved.map((r) => [r.title, r.pick, r.sub, r.status]), [["Alpha", "v720", "My Mix", "queued"], ["Delta", "v720", "My Mix", "queued"]]);

  const { m, values } = setup(t, srv.base, { saved, root: before.root });
  const finished = finishedAfter(m, 2);
  m.schedule();
  const done = await finished;
  assert.deepEqual(done.map((d) => path.basename(d.filepath)).sort(), ["Alpha (720p).mp4", "Delta (720p).mp4"]);
  assert.equal(path.dirname(done[0].filepath), path.join(values.downloadDir, "YouTube", "720p", "My Mix"));
});
