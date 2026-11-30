const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { once } = require("events");
const { Manager } = require("../src/main/manager");
const { Settings } = require("../src/main/settings");
const { AbortError } = require("../src/main/segmented");
const tools = require("../src/main/tools");
const { fileServer } = require("./helpers");

const FFMPEG = tools.find("ffmpeg");
const FFPROBE = tools.find("ffprobe");
const HAS_FFMPEG = !!(FFMPEG && FFPROBE);

const SRT_EN = [
  "1",
  "00:00:01,000 --> 00:00:02,500",
  "Hello world",
  "",
  "2",
  "00:00:04,000 --> 00:00:06,000",
  "Second line",
  "",
].join("\n");

const VTT_DE = [
  "WEBVTT",
  "",
  "00:00:01.000 --> 00:00:03.000",
  "Hallo Welt",
  "",
].join("\n");

// Generates tiny real MP4/M4A streams once for all tests in this file.
function makeMedia(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, "video.mp4");
  const audio = path.join(dir, "audio.m4a");
  const combined = path.join(dir, "combined.mp4");
  const wav = path.join(dir, "audio.wav");
  execFileSync(FFMPEG, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=black:s=64x48:r=10:d=8",
    "-c:v", "mpeg4", "-pix_fmt", "yuv420p", video,
  ], { windowsHide: true });
  execFileSync(FFMPEG, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "8",
    "-c:a", "aac", audio,
  ], { windowsHide: true });
  execFileSync(FFMPEG, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-i", video, "-i", audio, "-c", "copy", combined,
  ], { windowsHide: true });
  execFileSync(FFMPEG, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "2",
    "-c:a", "pcm_u8", wav,
  ], { windowsHide: true });
  return {
    video: fs.readFileSync(video),
    audio: fs.readFileSync(audio),
    combined: fs.readFileSync(combined),
    pcm: fs.readFileSync(wav),
  };
}

function probeStreams(file) {
  const out = execFileSync(FFPROBE, [
    "-v", "error", "-show_entries", "stream=codec_type,codec_name:stream_tags=language,title,name",
    "-of", "json", file,
  ], { encoding: "utf8", windowsHide: true });
  return JSON.parse(out).streams || [];
}

function setup(t, infoFn, extraSettings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downy-sub-mgr-"));
  const dataDir = path.join(root, "data");
  const settings = new Settings(dataDir);
  settings.set({ downloadDir: path.join(root, "Downy"), connections: 2, maxActive: 3, organize: true, ...extraSettings });
  let freshCalls = 0;
  const cache = {
    get: async (_url, opts) => {
      if (opts?.fresh) freshCalls++;
      return { info: infoFn(!!opts?.fresh), file: "" };
    },
  };
  const m = new Manager({ dataDir, cache, settings });
  t.after(async () => {
    await m.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { m, settings, dataDir, freshCount: () => freshCalls };
}

let media;
if (HAS_FFMPEG) {
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "downy-sub-media-"));
  media = makeMedia(mediaDir);
  test.after(() => fs.rmSync(mediaDir, { recursive: true, force: true }));
}

function baseInfo(base, { combined = false, pcm = false, subs = {} } = {}) {
  return {
    id: "vid",
    title: "Test Video",
    duration: 8,
    thumbnail: "",
    formats: combined
      ? [{ format_id: "c1", ext: "mp4", protocol: "https", url: `${base}/c.mp4`, vcodec: "mp4v", acodec: "mp4a", height: 720, filesize: media.combined.length, http_headers: {} }]
      : [
        { format_id: "v1", ext: "mp4", protocol: "https", url: `${base}/v.mp4`, vcodec: "mp4v", acodec: "none", height: 720, filesize: media.video.length, http_headers: {} },
        { format_id: "a1", ext: pcm ? "wav" : "m4a", protocol: "https", url: `${base}/${pcm ? "p.wav" : "a.m4a"}`, vcodec: "none", acodec: pcm ? "pcm_u8" : "mp4a", abr: 128, filesize: (pcm ? media.pcm : media.audio).length, http_headers: {} },
      ],
    ...subs,
  };
}

test("embed mode muxes picked subtitles as mov_text tagged with language and title", { skip: !HAS_FFMPEG && "ffmpeg/ffprobe not found" }, async (t) => {
  const srv = await fileServer(t, {
    "/v.mp4": { body: media.video },
    "/a.m4a": { body: media.audio },
    "/en.srt": { body: Buffer.from(SRT_EN) },
    "/de.vtt": { body: Buffer.from(VTT_DE) },
  });
  const { m, settings } = setup(t, () => baseInfo(srv.base, {
    subs: {
      subtitles: { en: [{ ext: "srt", name: "English", url: `${srv.base}/en.srt` }] },
      automatic_captions: { "de-orig": [{ ext: "vtt", name: "German (Original)", url: `${srv.base}/de.vtt` }] },
    },
  }));

  const finished = once(m, "finished");
  await m.add("http://video.test/watch", "v720", {}, null, ["en", "auto:de"]);
  const [done] = await finished;

  assert.equal(done.status, "done");
  assert.equal(done.note, "");
  assert.deepEqual(settings.get().subtitleLangs, ["en", "de"]);
  assert.deepEqual(fs.readdirSync(m.partsDir()), [], "raw and converted subtitle files are cleaned up");

  const streams = probeStreams(done.filepath);
  const subs = streams.filter((s) => s.codec_type === "subtitle");
  assert.equal(subs.length, 2);
  assert.deepEqual(subs[0], { codec_name: "mov_text", codec_type: "subtitle", tags: { language: "eng", name: "English" } });
  assert.deepEqual(subs[1], { codec_name: "mov_text", codec_type: "subtitle", tags: { language: "deu", name: "German (auto-generated)" } });
});

test("combined-stream video keeps video, audio and embedded subtitles", { skip: !HAS_FFMPEG && "ffmpeg/ffprobe not found" }, async (t) => {
  const srv = await fileServer(t, {
    "/c.mp4": { body: media.combined },
    "/en.srt": { body: Buffer.from(SRT_EN) },
  });
  const { m } = setup(t, () => baseInfo(srv.base, {
    combined: true,
    subs: { subtitles: { en: [{ ext: "srt", name: "English", url: `${srv.base}/en.srt` }] } },
  }));

  const finished = once(m, "finished");
  await m.add("http://video.test/watch", "v720", {}, null, ["en"]);
  const [done] = await finished;

  const streams = probeStreams(done.filepath);
  assert.deepEqual(streams.map((s) => s.codec_type), ["video", "audio", "subtitle"]);
  assert.equal(streams[2].tags.language, "eng");
});

test("MKV fallback rebuilds subtitle mux args with srt codec and bibliographic tags", { skip: !HAS_FFMPEG && "ffmpeg/ffprobe not found" }, async (t) => {
  const srv = await fileServer(t, {
    "/v.mp4": { body: media.video },
    "/p.wav": { body: media.pcm },
    "/de.vtt": { body: Buffer.from(VTT_DE) },
  });
  const { m } = setup(t, () => baseInfo(srv.base, {
    pcm: true,
    subs: { subtitles: { de: [{ ext: "vtt", name: "German", url: `${srv.base}/de.vtt` }] } },
  }));

  const finished = once(m, "finished");
  await m.add("http://video.test/watch", "v720", {}, null, ["de"]);
  const [done] = await finished;

  assert.ok(done.filepath.endsWith(".mkv"));
  const subs = probeStreams(done.filepath).filter((s) => s.codec_type === "subtitle");
  assert.equal(subs.length, 1);
  assert.equal(subs[0].codec_name, "subrip");
  assert.equal(subs[0].tags.language, "ger");
  assert.equal(subs[0].tags.title, "German");
});

test("files mode saves .srt files beside the video without embedding them, and shifts cues on a clip", { skip: !HAS_FFMPEG && "ffmpeg/ffprobe not found" }, async (t) => {
  const srv = await fileServer(t, {
    "/v.mp4": { body: media.video },
    "/a.m4a": { body: media.audio },
    "/en.srt": { body: Buffer.from(SRT_EN) },
    "/de.vtt": { body: Buffer.from(VTT_DE) },
  });
  const { m } = setup(t, () => baseInfo(srv.base, {
    subs: {
      subtitles: { en: [{ ext: "srt", name: "English", url: `${srv.base}/en.srt` }] },
      automatic_captions: { "de-orig": [{ ext: "vtt", name: "German (Original)", url: `${srv.base}/de.vtt` }] },
    },
  }), { subtitleFiles: true });

  const finished = once(m, "finished");
  await m.add("http://video.test/watch", "v720", {}, { start: 3, end: 7 }, ["en", "auto:de"]);
  const [done] = await finished;

  const streams = probeStreams(done.filepath);
  assert.equal(streams.filter((s) => s.codec_type === "subtitle").length, 0);

  const { dir, name } = path.parse(done.filepath);
  const enFile = path.join(dir, `${name}.en.srt`);
  const deFile = path.join(dir, `${name}.de.auto.srt`);
  assert.ok(fs.existsSync(enFile), "manual .srt written beside video");
  assert.ok(fs.existsSync(deFile), "auto .auto.srt written beside video");

  const enText = fs.readFileSync(enFile, "utf8");
  assert.match(enText, /00:00:01,000 --> 00:00:03,000/, "cue at 4-6s shifts to 1-3s after 3s clip start");
  assert.match(enText, /Second line/);
  assert.doesNotMatch(enText, /Hello world/, "cue before clip start is excluded");
  assert.deepEqual(fs.readdirSync(m.partsDir()), []);
});

test("stale subtitle link refreshes once and failing track skips with a note while saving the video", { skip: !HAS_FFMPEG && "ffmpeg/ffprobe not found" }, async (t) => {
  const srv = await fileServer(t, {
    "/v.mp4": { body: media.video },
    "/a.m4a": { body: media.audio },
    "/en-fresh.srt": { body: Buffer.from(SRT_EN) },
  });
  const { m, freshCount } = setup(t, (fresh) => baseInfo(srv.base, {
    subs: {
      subtitles: {
        en: [{ ext: "srt", name: "English", url: `${srv.base}/${fresh ? "en-fresh.srt" : "missing.srt"}` }],
        de: [{ ext: "srt", name: "German", url: `${srv.base}/always-404.srt` }],
      },
    },
  }));

  const finished = once(m, "finished");
  await m.add("http://video.test/watch", "v720", {}, null, ["en", "de"]);
  const [done] = await finished;

  assert.equal(done.status, "done");
  assert.equal(freshCount(), 1);
  assert.equal(done.note, "Saved without the German subtitles");
  const subs = probeStreams(done.filepath).filter((s) => s.codec_type === "subtitle");
  assert.equal(subs.length, 1);
  assert.equal(subs[0].tags.language, "eng");
});

test("audio jobs never carry subtitles and preselects follow remembered languages", async (t) => {
  const srv = await fileServer(t, {});
  const { m, settings } = setup(t, () => ({
    id: "vid",
    title: "Song",
    duration: 10,
    formats: [
      { format_id: "v1", ext: "mp4", protocol: "https", url: `${srv.base}/v.mp4`, vcodec: "mp4v", acodec: "none", height: 720, http_headers: {} },
      { format_id: "a1", ext: "m4a", protocol: "https", url: `${srv.base}/a.m4a`, vcodec: "none", acodec: "mp4a", abr: 128, http_headers: {} },
    ],
    subtitles: { en: [{ ext: "srt", name: "English", url: `${srv.base}/en.srt` }] },
  }));

  settings.set({ subtitleLangs: ["en"] });
  const videoDraft = await m.draftVideo("http://video.test/watch", "v720");
  assert.equal(videoDraft.subtitles.length, 1);
  assert.equal(videoDraft.subtitles[0].id, "en");

  const audioDraft = await m.draftVideo("http://video.test/watch", "m4a", null, ["en"]);
  assert.equal(audioDraft.subtitles, undefined);
  const mp3Draft = await m.draftVideo("http://video.test/watch", "mp3", null, ["en"]);
  assert.equal(mp3Draft.subtitles, undefined);
});

test("abort during subtitle fetch propagates AbortError and cleanup removes leftover sub files", async (t) => {
  const srv = await fileServer(t, {
    "/en.srt": { body: Buffer.from(SRT_EN), hold: true },
  });
  const { m } = setup(t, () => ({
    id: "vid",
    title: "Test",
    duration: 8,
    formats: [],
    subtitles: { en: [{ ext: "srt", name: "English", url: `${srv.base}/en.srt` }] },
  }));

  const ctrl = new AbortController();
  const job = { id: "abort1", url: "http://video.test/watch", kind: "video", subtitles: [{ id: "en", key: "en", lang: "en", name: "English", auto: false }] };
  const p = m.fetchSubtitles(job, { ctrl, proc: null });
  await srv.asked("/en.srt", 1);
  ctrl.abort();
  await assert.rejects(p, (e) => e instanceof AbortError);

  const subTemp = path.join(m.partsDir(), "abort1.sub.0.srt");
  const outside = path.join(path.dirname(m.partsDir()), "abort1.sub.0.srt");
  fs.writeFileSync(subTemp, "temp");
  fs.writeFileSync(outside, "keep");
  m.cleanup(job);
  assert.equal(fs.existsSync(subTemp), false);
  assert.equal(fs.existsSync(outside), true);
});
