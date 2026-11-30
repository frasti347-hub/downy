// Subtitle tracks of a video: which ones yt-dlp lists that Downy can fetch, how a remembered
// choice of languages maps onto them, and the ffmpeg arguments that embed or convert them.
// Everything here is pure, so manager.js only has to fetch the files and run ffmpeg.

const FETCHABLE = /^https?$/;
const ORIGINAL = / \(Original\)$/;

// What a file container stores subtitles as. WebM only takes WebVTT.
const CODECS = { mp4: "mov_text", mkv: "srt", webm: "webvtt" };

// ISO 639-1 to ISO 639-2/T. MP4 reads the three-letter tag of a track and drops a two-letter one.
// The old codes YouTube still uses for Hebrew, Indonesian and Yiddish are listed beside the new ones.
const TERMINOLOGY = Object.fromEntries(`
  aa:aar ab:abk ae:ave af:afr ak:aka am:amh an:arg ar:ara as:asm av:ava ay:aym az:aze
  ba:bak be:bel bg:bul bi:bis bm:bam bn:ben bo:bod br:bre bs:bos
  ca:cat ce:che ch:cha co:cos cr:cre cs:ces cu:chu cv:chv cy:cym
  da:dan de:deu dv:div dz:dzo ee:ewe el:ell en:eng eo:epo es:spa et:est eu:eus
  fa:fas ff:ful fi:fin fj:fij fo:fao fr:fra fy:fry
  ga:gle gd:gla gl:glg gn:grn gu:guj gv:glv
  ha:hau he:heb hi:hin ho:hmo hr:hrv ht:hat hu:hun hy:hye hz:her
  ia:ina id:ind ie:ile ig:ibo ii:iii ik:ipk in:ind io:ido is:isl it:ita iu:iku iw:heb
  ja:jpn ji:yid jv:jav
  ka:kat kg:kon ki:kik kj:kua kk:kaz kl:kal km:khm kn:kan ko:kor kr:kau ks:kas ku:kur kv:kom kw:cor ky:kir
  la:lat lb:ltz lg:lug li:lim ln:lin lo:lao lt:lit lu:lub lv:lav
  mg:mlg mh:mah mi:mri mk:mkd ml:mal mn:mon mr:mar ms:msa mt:mlt my:mya
  na:nau nb:nob nd:nde ne:nep ng:ndo nl:nld nn:nno no:nor nr:nbl nv:nav ny:nya
  oc:oci oj:oji om:orm or:ori os:oss
  pa:pan pi:pli pl:pol ps:pus pt:por qu:que rm:roh rn:run ro:ron ru:rus rw:kin
  sa:san sc:srd sd:snd se:sme sg:sag si:sin sk:slk sl:slv sm:smo sn:sna so:som sq:sqi sr:srp ss:ssw st:sot su:sun sv:swe sw:swa
  ta:tam te:tel tg:tgk th:tha ti:tir tk:tuk tl:tgl tn:tsn to:ton tr:tur ts:tso tt:tat tw:twi ty:tah
  ug:uig uk:ukr ur:urd uz:uzb ve:ven vi:vie vo:vol wa:wln wo:wol xh:xho yi:yid yo:yor za:zha zh:zho zu:zul
`.trim().split(/\s+/).map((pair) => pair.split(":")));

// Matroska wants ISO 639-2/B, which differs from the /T code for these 20 languages.
const BIBLIOGRAPHIC = {
  bod: "tib", ces: "cze", cym: "wel", deu: "ger", ell: "gre", eus: "baq", fas: "per", fra: "fre", hye: "arm", isl: "ice",
  kat: "geo", mkd: "mac", mri: "mao", msa: "may", mya: "bur", nld: "dut", ron: "rum", slk: "slo", sqi: "alb", zho: "chi",
};

// "de-AT" -> "deu" for MP4 and "ger" for MKV. The region is dropped, and an unknown language is "und".
function langTag(lang, container) {
  const primary = String(lang || "").toLowerCase().split(/[-_]/)[0];
  const code = /^[a-z]{3}$/.test(primary) ? primary : TERMINOLOGY[primary] || "und";
  return container === "mkv" ? BIBLIOGRAPHIC[code] || code : code;
}

// The file Downy fetches for a track: SRT if there is one, else VTT. An HLS playlist
// (protocol m3u8_native) has the same ext but is not a subtitle file.
function pickFile(files) {
  const list = Array.isArray(files) ? files : [];
  for (const ext of ["srt", "vtt"]) {
    const f = list.find((x) => x?.ext === ext && FETCHABLE.test(x.protocol || "https") && /^https?:\/\//i.test(x.url || ""));
    if (f) return f;
  }
  return null;
}

// YouTube makes every machine translation by adding tlang to the link of the original captions.
function translated(url) {
  try {
    return new URL(url).searchParams.has("tlang");
  } catch {
    return false;
  }
}

const byName = (a, b) => a.name.localeCompare(b.name, "en");

// The tracks of a yt-dlp info dict that can be fetched, manual ones first, each group by name.
// Machine translations are left out: YouTube offers about 160 of them for every video.
function tracks(info) {
  const make = (dict, auto) => Object.entries(dict || {}).flatMap(([key, files]) => {
    const file = pickFile(files);
    if (!file) return [];
    const lang = key.replace(/-orig$/, "");
    const name = file.name || key;
    return [{ id: auto ? `auto:${lang}` : key, key, lang, name: auto ? name.replace(ORIGINAL, "") : name, auto, url: file.url, ext: file.ext }];
  });
  const hasOriginal = Object.keys(info?.automatic_captions || {}).some((k) => k.endsWith("-orig"));
  const auto = make(info?.automatic_captions, true).filter((t) => (hasOriginal ? t.key.endsWith("-orig") : !translated(t.url)));
  return [...make(info?.subtitles, false).sort(byName), ...auto.sort(byName)];
}

// What the windows get: no links, since they expire and the renderer has no use for them.
function publicTracks(list) {
  return list.map(({ id, lang, name, auto }) => ({ id, lang, name, auto }));
}

// The ids to tick for the languages remembered from earlier downloads. A human-made track wins over a generated one.
function preselect(list, langs) {
  const ids = [];
  for (const lang of langs || []) {
    const t = list.find((x) => x.lang === lang && !x.auto) || list.find((x) => x.lang === lang && x.auto);
    if (t && !ids.includes(t.id)) ids.push(t.id);
  }
  return ids;
}

// The remembered languages after a download. A language this video does not offer stays,
// so choosing German once still holds on the next video that has it.
function remember(prev, list, pickedIds) {
  const offered = new Set(list.map((t) => t.lang));
  const picked = list.filter((t) => pickedIds.includes(t.id)).map((t) => t.lang);
  return [...new Set([...(prev || []).filter((l) => !offered.has(l)), ...picked])];
}

// What a track is called in a player's menu and in a message.
const label = (t) => t.name + (t.auto ? " (auto-generated)" : "");

// ffmpeg arguments for subtitles that are already .srt files: subs is [{ file, lang, name, auto }].
// The inputs go after the video's own inputs, which number firstIndex. The outputs go after
// "-c copy", since ffmpeg lets the last codec option that matches a stream win.
function muxArgs(subs, firstIndex, container) {
  if (!subs.length) return { inputs: [], outputs: [] };
  return {
    inputs: subs.flatMap((s) => ["-i", s.file]),
    outputs: [
      ...subs.flatMap((_, k) => ["-map", `${firstIndex + k}:0`]),
      "-c:s", CODECS[container],
      ...subs.flatMap((s, k) => [
        `-metadata:s:s:${k}`, `language=${langTag(s.lang, container)}`,
        `-metadata:s:s:${k}`, `title=${label(s)}`,
      ]),
    ],
  };
}

// Turns a fetched .srt or .vtt into an .srt. A clip is cut on the output side: on the input side
// ffmpeg gives a subtitle file the wrong cue times.
function convertArgs(src, out, clip) {
  return ["-i", src, ...(clip ? ["-ss", String(clip.start), "-t", String(clip.end - clip.start)] : []), out];
}

module.exports = { CODECS, tracks, publicTracks, preselect, remember, langTag, label, muxArgs, convertArgs };
