const test = require("node:test");
const assert = require("node:assert/strict");
const { tracks, publicTracks, preselect, remember, langTag, muxArgs, convertArgs, CODECS } = require("../src/main/subtitles");

// The shape yt-dlp gives for YouTube: every format of a language listed under one key.
const T = "https://www.youtube.com/api/timedtext?v=abc&expire=9999999999&lang=";
const files = (name, query = "") => ["json3", "srv3", "ttml", "srt", "vtt"].map((ext) => ({ ext, name, url: `${T}${name}${query}&fmt=${ext}` }));
const hls = { ext: "vtt", protocol: "m3u8_native", url: "https://manifest.googlevideo.com/api/manifest/hls_timedtext_playlist/x" };

const info = {
  subtitles: {
    fr: files("French"),
    de: files("German"),
    en: [hls, ...files("English")],
    live_chat: [{ ext: "json", protocol: "youtube_live_chat_replay", url: "https://www.youtube.com/live_chat_replay" }],
    "pt-BR": [hls],
  },
  automatic_captions: {
    // YouTube lists the original as "<lang>-orig", again as plain "<lang>" and then a translation into every language.
    "en-orig": files("English (Original)"),
    en: [hls, ...files("English")],
    de: [hls, ...files("German", "&tlang=de")],
    fr: files("French", "&tlang=fr"),
  },
};

test("tracks lists manual tracks first, then generated ones, each by name", () => {
  const list = tracks(info);
  assert.deepEqual(list.map((t) => [t.id, t.name, t.auto]), [
    ["en", "English", false], ["fr", "French", false], ["de", "German", false],
    ["auto:en", "English", true],
  ]);
});

test("a track carries the yt-dlp key, the language, and the SRT link", () => {
  const de = tracks(info).find((t) => t.id === "de");
  assert.equal(de.key, "de");
  assert.equal(de.lang, "de");
  assert.equal(de.ext, "srt");
  assert.equal(de.url, `${T}German&fmt=srt`);
});

test("a language yt-dlp only offers as an HLS playlist or as live chat is not listed", () => {
  const ids = tracks(info).map((t) => t.key);
  assert.ok(!ids.includes("live_chat"));
  assert.ok(!ids.includes("pt-BR"));
  assert.equal(tracks({ subtitles: { zh: [hls] }, automatic_captions: { en: [hls] } }).length, 0);
});

test("VTT is used when a track has no SRT, and a file without http or https is skipped", () => {
  const list = tracks({ subtitles: {
    de: [{ ext: "vtt", url: "https://x/de.vtt" }, { ext: "ttml", url: "https://x/de.ttml" }],
    fr: [{ ext: "srt", url: "ftp://x/fr.srt" }, { ext: "vtt", url: "https://x/fr.vtt" }],
    es: [{ ext: "srt", protocol: "m3u8_native", url: "https://x/es.srt" }],
  } });
  assert.deepEqual(list.map((t) => [t.key, t.ext]), [["de", "vtt"], ["fr", "vtt"]]);
});

test("generated tracks are the original language, which YouTube names with -orig", () => {
  const list = tracks(info).filter((t) => t.auto);
  assert.deepEqual(list.map((t) => [t.id, t.key, t.lang, t.name]), [["auto:en", "en-orig", "en", "English"]]);
});

test("without an -orig key, generated tracks are the ones whose link has no tlang", () => {
  const list = tracks({ automatic_captions: {
    de: files("German", "&tlang=de"),
    pt: files("Portuguese"),
    fr: files("French", "&tlang=fr"),
  } });
  assert.deepEqual(list.map((t) => [t.id, t.key, t.name, t.auto]), [["auto:pt", "pt", "Portuguese", true]]);
});

test("a track without a name goes by its key", () => {
  const list = tracks({ subtitles: { xx: [{ ext: "srt", url: "https://x/a.srt" }] } });
  assert.equal(list[0].name, "xx");
});

test("a video without subtitles, or an odd info dict, has no tracks", () => {
  assert.deepEqual(tracks({}), []);
  assert.deepEqual(tracks({ subtitles: null, automatic_captions: null }), []);
  assert.deepEqual(tracks({ subtitles: { en: "nope" } }), []);
  assert.deepEqual(tracks(null), []);
});

test("a manual and a generated track of one language do not share an id", () => {
  const list = tracks(info);
  assert.equal(new Set(list.map((t) => t.id)).size, list.length);
  assert.ok(list.some((t) => t.id === "en" && !t.auto));
  assert.ok(list.some((t) => t.id === "auto:en" && t.auto));
});

test("publicTracks leaves the links out", () => {
  const out = publicTracks(tracks(info));
  assert.deepEqual(out.find((t) => t.id === "de"), { id: "de", lang: "de", name: "German", auto: false });
  assert.doesNotMatch(JSON.stringify(out), /timedtext|https/);
});

test("preselect takes the human-made track of a remembered language, else the generated one", () => {
  const list = tracks(info);
  assert.deepEqual(preselect(list, ["de"]), ["de"]);
  assert.deepEqual(preselect(list, ["en"]), ["en"], "English has both, so the manual one wins");
  const onlyAuto = list.filter((t) => t.id !== "en");
  assert.deepEqual(preselect(onlyAuto, ["en", "de"]), ["auto:en", "de"]);
});

test("preselect skips languages the video does not offer and tolerates no memory", () => {
  const list = tracks(info);
  assert.deepEqual(preselect(list, ["ja", "fr", "ja"]), ["fr"]);
  assert.deepEqual(preselect(list, []), []);
  assert.deepEqual(preselect(list, undefined), []);
  assert.deepEqual(preselect([], ["de"]), []);
});

test("remember keeps languages this video did not offer and adds the ones picked", () => {
  const list = tracks(info);
  assert.deepEqual(remember([], list, ["de"]), ["de"]);
  assert.deepEqual(remember(["ja"], list, ["de", "auto:en"]), ["ja", "de", "en"]);
});

test("remember drops an offered language that was unticked, so choosing German survives a video without German", () => {
  const list = tracks(info);
  assert.deepEqual(remember(["de", "ja"], list, []), ["ja"]);
  const noGerman = list.filter((t) => t.lang !== "de");
  assert.deepEqual(remember(["de"], noGerman, ["fr"]), ["de", "fr"]);
});

test("remember ignores ids the video does not have and lists a language once", () => {
  const list = tracks(info);
  assert.deepEqual(remember(undefined, list, ["zz", "en", "auto:en"]), ["en"]);
});

test("langTag gives MP4 the ISO 639-2/T code and MKV the /B code", () => {
  assert.equal(langTag("de", "mp4"), "deu");
  assert.equal(langTag("de", "mkv"), "ger");
  assert.equal(langTag("en", "mp4"), "eng");
  assert.equal(langTag("en", "mkv"), "eng");
  for (const [two, mkv] of [["fr", "fre"], ["zh", "chi"], ["nl", "dut"], ["cs", "cze"], ["el", "gre"], ["fa", "per"], ["ro", "rum"], ["sk", "slo"],
    ["sq", "alb"], ["hy", "arm"], ["eu", "baq"], ["my", "bur"], ["ka", "geo"], ["is", "ice"], ["mk", "mac"], ["mi", "mao"], ["ms", "may"], ["bo", "tib"], ["cy", "wel"]]) {
    assert.equal(langTag(two, "mkv"), mkv, `${two} in MKV`);
    assert.notEqual(langTag(two, "mp4"), mkv, `${two} in MP4`);
  }
});

test("langTag drops the region, handles the old codes, and passes three letters through", () => {
  assert.equal(langTag("pt-BR", "mp4"), "por");
  assert.equal(langTag("zh-TW", "mp4"), "zho");
  assert.equal(langTag("zh-Hans", "mkv"), "chi");
  assert.equal(langTag("fa_IR", "mp4"), "fas");
  assert.equal(langTag("iw", "mp4"), "heb");
  assert.equal(langTag("in", "mp4"), "ind");
  assert.equal(langTag("ji", "mp4"), "yid");
  assert.equal(langTag("fil", "mp4"), "fil");
  assert.equal(langTag("FIL", "mkv"), "fil");
  assert.equal(langTag("haw", "mp4"), "haw");
});

test("langTag says und for a language it does not know", () => {
  for (const bad of ["xx", "", undefined, null, "x-custom", "1", "12", "123"]) assert.equal(langTag(bad, "mp4"), "und", String(bad));
});

test("langTag knows every language YouTube offers subtitles in", () => {
  const youtube = `ab aa af ak sq am ar hy as ay az ba eu be bn bs br bg my ca zh co hr cs da dv nl dz en eo et ee fo fj fi fr gl lg ka de el gn gu ht ha
    iw hi hu is ig id iu ga it ja jv kl kn kk km rw ko ku ky lo la lv ln lt lb mk mg ms ml mt gv mi mr mn ne no ny oc or om os ps fa pl pt pa qu rn ro ru sm sg
    sa gd sr sn sd si sk sl so st es su sw ss sv tg ta tt te th bo ti to ts tn tr tk ug uk ur uz ve vi cy fy wo xh yi yo zu`.split(/\s+/);
  for (const lang of youtube) assert.match(langTag(lang, "mp4"), /^[a-z]{3}$/);
  assert.deepEqual(youtube.filter((lang) => langTag(lang, "mp4") === "und"), []);
  // Each language gets its own tag, except the old and new codes of one language.
  const tags = youtube.map((lang) => langTag(lang, "mp4"));
  assert.equal(new Set(tags).size, tags.length);
});

test("CODECS names what each container stores", () => {
  assert.deepEqual(CODECS, { mp4: "mov_text", mkv: "srt", webm: "webvtt" });
});

const SUBS = [
  { file: "a.srt", lang: "de", name: "German", auto: false },
  { file: "b.srt", lang: "pt-BR", name: "Portuguese (Brazil)", auto: true },
];

test("muxArgs for MP4 adds the inputs, maps after the video's own inputs, mov_text, three-letter tags and titles", () => {
  assert.deepEqual(muxArgs(SUBS, 2, "mp4"), {
    inputs: ["-i", "a.srt", "-i", "b.srt"],
    outputs: [
      "-map", "2:0", "-map", "3:0", "-c:s", "mov_text",
      "-metadata:s:s:0", "language=deu", "-metadata:s:s:0", "title=German",
      "-metadata:s:s:1", "language=por", "-metadata:s:s:1", "title=Portuguese (Brazil) (auto-generated)",
    ],
  });
});

test("muxArgs for MKV uses the srt codec and the bibliographic tags", () => {
  const { outputs } = muxArgs(SUBS.slice(0, 1), 1, "mkv");
  assert.deepEqual(outputs, ["-map", "1:0", "-c:s", "srt", "-metadata:s:s:0", "language=ger", "-metadata:s:s:0", "title=German"]);
});

test("muxArgs for no subtitles adds nothing, so a video merges as before", () => {
  assert.deepEqual(muxArgs([], 2, "mp4"), { inputs: [], outputs: [] });
});

test("convertArgs turns a fetched file into an SRT and cuts a clip on the output side", () => {
  assert.deepEqual(convertArgs("in.vtt", "out.srt"), ["-i", "in.vtt", "out.srt"]);
  assert.deepEqual(convertArgs("in.vtt", "out.srt", { start: 2.5, end: 4.5 }), ["-i", "in.vtt", "-ss", "2.5", "-t", "2", "out.srt"]);
});
