// Reads video info with yt-dlp and turns it into the list of formats Downy offers.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const tools = require("./tools");

const TTL = 60 * 60 * 1000; // stream URLs stay valid for several hours; one hour is safe.
const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

function isYoutubeUrl(url) {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && YOUTUBE_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

// Video pages on any site go to yt-dlp, which says whether it knows the site.
function isHttpUrl(url) {
  if (typeof url !== "string") return false;
  try {
    return /^https?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
}

// The id of a link to one video: /watch?v=, youtu.be/<id>, /shorts/<id> or /live/<id>. Empty for anything else.
function singleVideoId(url) {
  if (!isYoutubeUrl(url)) return "";
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  let id = "";
  if (/(^|\.)youtu\.be$/i.test(u.hostname)) id = parts[0] || "";
  else if (parts[0] === "watch") id = u.searchParams.get("v") || "";
  else if (parts[0] === "shorts" || parts[0] === "live") id = parts[1] || "";
  return /^[\w-]+$/.test(id) ? id : "";
}

const isSingleVideo = (url) => !!singleVideoId(url);

const CHANNEL_TABS = new Set(["videos", "shorts", "streams"]);

// The canonical link to a playlist or to one listable tab of a channel, or null when the link names neither.
// A link to a video inside a playlist also names the playlist.
function playlistUrl(url) {
  if (!isYoutubeUrl(url)) return null;
  const u = new URL(url);
  const list = u.searchParams.get("list");
  if (list && /^[\w-]+$/.test(list)) return `https://www.youtube.com/playlist?list=${list}`;
  if (!/(^|\.)youtube\.com$/i.test(u.hostname)) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  let base;
  if (/^@[\w.%-]+$/.test(parts[0] || "")) base = parts.splice(0, 1);
  else if (["channel", "c", "user"].includes(parts[0]) && /^[\w.%-]+$/.test(parts[1] || "")) base = parts.splice(0, 2);
  else return null;
  if (parts.length > 1 || (parts.length && !CHANNEL_TABS.has(parts[0]))) return null;
  return `https://www.youtube.com/${base.join("/")}/${parts[0] || "videos"}`;
}

const HIDDEN_TITLE = /^\[(private|deleted) video\]$/i;

// Turns the JSON of `yt-dlp --flat-playlist -J` into the videos Downy can offer.
// Nested playlists, private and deleted videos, and the repeats of a mix are left out.
function parseListing(json) {
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  const seen = new Set();
  const entries = [];
  for (const e of Array.isArray(json?.entries) ? json.entries : []) {
    const id = text(e?.id);
    if (!/^[\w-]{6,}$/.test(id) || seen.has(id)) continue;
    if (e.ie_key ? e.ie_key !== "Youtube" : singleVideoId(e.url) !== id) continue;
    const title = text(e.title);
    if (HIDDEN_TITLE.test(title)) continue;
    seen.add(id);
    entries.push({
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title: title || id,
      duration: Number(e.duration) > 0 ? Math.round(Number(e.duration)) : 0,
      thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    });
  }
  const id = text(json?.id);
  return { id, title: text(json?.title) || id || "Playlist", url: text(json?.webpage_url), channel: text(json?.channel) || text(json?.uploader), entries };
}

// The option a playlist's quality choice means for one video: the same audio option, or the tallest
// video option that is not above the choice (the lowest one when all are). Null when nothing fits.
function pickOption(options, qualityId) {
  const q = quality(qualityId);
  if (!q) return null;
  if (q.kind !== "video") return options.find((o) => o.id === q.id) || null;
  const sized = options.filter((o) => o.kind === "video" && o.height);
  if (!sized.length) return options.find((o) => o.id === "best") || null;
  const fits = sized.filter((o) => o.height <= q.height);
  return fits.length
    ? fits.reduce((a, o) => (o.height > a.height ? o : a))
    : sized.reduce((a, o) => (o.height < a.height ? o : a));
}

function humanSize(n) {
  if (!n) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return (i < 2 ? n.toFixed(0) : n.toFixed(1)) + " " + units[i];
}

const fmtSize = (f) => Math.round(f.filesize || f.filesize_approx || 0);
const isHttp = (f) => /^https?$/.test(f.protocol || "https");

function pickAudio(formats) {
  const audio = formats.filter(
    (f) => f.vcodec === "none" && f.acodec && f.acodec !== "none" && f.ext === "m4a" && isHttp(f),
  );
  const fallback = formats.filter((f) => f.vcodec === "none" && f.acodec && f.acodec !== "none");
  const pool = audio.length ? audio : fallback;
  if (!pool.length) return null;
  const key = (f) => {
    const note = (f.format_note || "").toLowerCase();
    return [
      !String(f.format_id).includes("drc"),
      note.includes("original") || note.includes("default"),
      f.language_preference || 0,
      isHttp(f),
      f.abr || 0,
    ];
  };
  return pool.reduce((best, f) => (cmp(key(f), key(best)) > 0 ? f : best));
}

function cmp(a, b) {
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]), y = Number(b[i]);
    if (x !== y) return x - y;
  }
  return 0;
}

function pickVideo(formats, height) {
  const video = formats.filter(
    (f) => f.height === height && f.vcodec && f.vcodec !== "none" && (!f.acodec || f.acodec === "none") && f.ext !== "mhtml",
  );
  if (!video.length) return null;
  const key = (f) => [isHttp(f), String(f.vcodec || "").startsWith("avc1"), f.ext === "mp4", f.fps || 0, f.tbr || 0];
  return video.reduce((best, f) => (cmp(key(f), key(best)) > 0 ? f : best));
}

function stream(role, f) {
  return {
    role,
    formatId: String(f.format_id),
    ext: f.ext,
    protocol: f.protocol || "https",
    url: f.url,
    headers: f.http_headers || {},
    size: fmtSize(f),
  };
}

// The label of a video option, such as "MP4 file, quality 1080p 60fps HD".
function videoLabel(height, fps = 0) {
  const tag = height >= 2160 ? " 4K" : height >= 1440 ? " 2K" : height >= 720 ? " HD" : "";
  return `MP4 file, quality ${height}p${fps > 30 ? ` ${Math.round(fps)}fps` : ""}${tag}`;
}

// The choices the single picker offers on YouTube. A playlist picks one of them for every
// video, and resolves it to the video's own formats with pickOption() when the file starts.
const QUALITIES = Object.freeze([
  ...[2160, 1440, 1080, 720, 480, 360, 240, 144].map((height) => ({ id: `v${height}`, kind: "video", height, label: videoLabel(height), folder: `${height}p` })),
  { id: "m4a", kind: "audio", label: "M4A audio only", folder: "M4A" },
  { id: "mp3", kind: "mp3", label: "MP3 audio only", folder: "MP3" },
].map((q) => Object.freeze(q)));

const quality = (id) => QUALITIES.find((q) => q.id === id) || null;

const publicQualities = () => QUALITIES.map(({ id, kind, label, folder }) => ({ id, kind, label, folder }));

function buildOptions(info) {
  const formats = info.formats || [];
  const audio = pickAudio(formats);
  const options = [];
  const heights = [...new Set(
    formats.filter((f) => f.height && f.vcodec && f.vcodec !== "none" && f.ext !== "mhtml").map((f) => f.height),
  )].sort((a, b) => b - a);

  for (const h of heights) {
    let video = pickVideo(formats, h);
    let streams;
    if (video && audio) {
      streams = [stream("video", video), stream("audio", audio)];
    } else {
      // Old videos may only have a combined stream at this height.
      const combined = formats.filter((f) => f.height === h && f.acodec && f.acodec !== "none" && f.vcodec && f.vcodec !== "none");
      if (!combined.length) continue;
      video = combined.reduce((best, f) => ((f.tbr || 0) > (best.tbr || 0) ? f : best));
      streams = [stream("combined", video)];
    }
    const size = streams.reduce((s, x) => s + x.size, 0);
    options.push({
      id: `v${h}`,
      kind: "video",
      label: videoLabel(h, video.fps || 0),
      folder: `${h}p`,
      height: h,
      size,
      sizeText: humanSize(size),
      streams,
    });
  }

  // Some sites list formats without a height. yt-dlp picks the best one itself.
  if (!options.length && formats.some((f) => f.vcodec !== "none")) {
    options.push({ id: "best", kind: "video", label: "MP4 file, best quality", folder: "Best", height: null, size: 0, sizeText: "", streams: [], selector: "bv*+ba/b" });
  }

  if (audio) {
    const size = fmtSize(audio);
    for (const id of ["m4a", "mp3"]) {
      const { kind, label, folder } = quality(id);
      options.push({ id, kind, label, folder, size, sizeText: humanSize(size), streams: [stream("audio", audio)] });
    }
  }
  return options;
}

// YouTube's storyboard: sheets of small frames, one frame every few seconds, which the trimmer
// shows as a filmstrip. The biggest frames up to 320 px wide, or null when the site has none.
function storyboard(info) {
  const boards = (info.formats || []).filter((f) => f.format_note === "storyboard" && f.rows > 0 && f.columns > 0 && f.fps > 0
    && f.width > 0 && f.height > 0 && f.fragments?.length && f.fragments.every((x) => /^https:/.test(x.url || "")));
  const fit = boards.filter((f) => f.width <= 320);
  const best = (fit.length ? fit : boards).reduce((a, f) => (!a || (fit.length ? f.width > a.width : f.width < a.width) ? f : a), null);
  if (!best) return null;
  const perSheet = best.rows * best.columns;
  const count = Math.min(best.fragments.length * perSheet, Math.ceil((info.duration || 0) * best.fps) || best.fragments.length * perSheet);
  return { width: best.width, height: best.height, rows: best.rows, cols: best.columns, fps: best.fps, count, sheets: best.fragments.map((x) => x.url) };
}

function publicOptions(options) {
  return options.map(({ id, kind, label, size, sizeText, folder }) => ({ id, kind, label, size, sizeText, folder }));
}

// Cookies from the extension, as chrome.cookies gives them, in the Netscape file format yt-dlp reads.
function cookieFile(list) {
  const lines = ["# Netscape HTTP Cookie File"];
  for (const c of list) {
    if (!c || !c.name || !c.domain) continue;
    const clean = (v) => String(v ?? "").replace(/[\t\r\n]/g, "");
    const domain = c.hostOnly ? c.domain.replace(/^\./, "") : "." + c.domain.replace(/^\./, "");
    lines.push([clean(domain), c.hostOnly ? "FALSE" : "TRUE", clean(c.path || "/"), c.secure ? "TRUE" : "FALSE",
      Math.round(Number(c.expirationDate) || 0), clean(c.name), clean(c.value)].join("\t"));
  }
  return lines.join("\n") + "\n";
}

class InfoCache {
  constructor(dir) {
    this.dir = dir;
    this.entries = new Map();
    this.pending = new Map();
    this.listings = new Map(); // url -> { at, listing }
    this.pendingListings = new Map();
    // Page cookies the extension sent, kept in memory only, for when stream links need refreshing.
    this.cookies = new Map();
    fs.mkdirSync(dir, { recursive: true });
  }

  async get(url, { fresh = false, cookies, sourceAddress } = {}) {
    if (!isHttpUrl(url)) throw new Error("Downy can only read http and https pages");
    for (const [key, e] of this.entries) if (Date.now() - e.at >= TTL) this.entries.delete(key);
    if (Array.isArray(cookies) && cookies.length && !isYoutubeUrl(url)) this.cookies.set(url, cookies);
    const key = sourceAddress ? `${url} via ${sourceAddress}` : url;
    const hit = this.entries.get(key);
    if (!fresh && hit && Date.now() - hit.at < TTL) return hit;
    if (this.pending.has(key)) return this.pending.get(key);
    const job = this.extract(url, this.cookies.get(url), sourceAddress).then((info) => {
      // Named after the cache key, since the video id comes from the site and could hold "..\".
      const name = crypto.createHash("sha256").update(key).digest("hex").slice(0, 32);
      const file = path.join(this.dir, `${name}.info.json`);
      fs.writeFileSync(file, JSON.stringify(info));
      const entry = { at: Date.now(), info, file };
      this.entries.set(key, entry);
      return entry;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }

  // The videos of a playlist or channel tab, from one `--flat-playlist` run. Kept in memory only, so
  // the picker's download call finds it again without asking yt-dlp twice. `fresh` reads it again.
  async listing(url, { fresh = false } = {}) {
    if (!isHttpUrl(url)) throw new Error("Downy can only read http and https pages");
    for (const [key, e] of this.listings) if (Date.now() - e.at >= TTL) this.listings.delete(key);
    const hit = this.listings.get(url);
    if (!fresh && hit) return hit.listing;
    if (this.pendingListings.has(url)) return this.pendingListings.get(url);
    const job = this.extract(url, undefined, undefined, true).then((json) => {
      const listing = parseListing(json);
      this.listings.set(url, { at: Date.now(), listing });
      return listing;
    }).finally(() => this.pendingListings.delete(url));
    this.pendingListings.set(url, job);
    return job;
  }

  // Deletes info files older than the TTL that no download in `keep` (a Set of paths) still needs.
  prune(keep) {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {}
    for (const name of names) {
      if (!name.endsWith(".info.json")) continue;
      const file = path.join(this.dir, name);
      try {
        if (!keep.has(path.resolve(file)) && Date.now() - fs.statSync(file).mtimeMs > TTL) fs.rmSync(file, { force: true });
      } catch {}
    }
  }

  // With `flat`, yt-dlp lists a playlist without opening each video, and a long channel gets more time.
  extract(url, cookies, sourceAddress, flat = false) {
    const bin = tools.find("yt-dlp");
    if (!bin) return Promise.reject(new Error("yt-dlp was not found. Open Settings in Downy and click Install tools."));
    if (!isHttpUrl(url)) return Promise.reject(new Error("Downy can only read http and https pages"));
    // Without the generic extractor, a site yt-dlp has no extractor for fails at once
    // with "Unsupported URL" instead of yt-dlp searching the page for any video.
    // yt-dlp would otherwise load a yt-dlp.conf from the current folder or the user's profile.
    const args = ["--ignore-config", "-J", flat ? "--flat-playlist" : "--no-playlist", "--no-warnings", "--ies", "default,-generic", ...tools.jsRuntimeArgs()];
    // Sites like Reddit and Vimeo only answer signed-in users. The file is deleted once yt-dlp is done.
    let jar = null;
    if (cookies?.length) {
      jar = path.join(this.dir, `cookies-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
      fs.writeFileSync(jar, cookieFile(cookies), { mode: 0o600 });
      args.push("--cookies", jar);
    }
    if (sourceAddress) args.push("--source-address", sourceAddress);
    // After "--" yt-dlp reads the URL as a URL even if it starts with "-".
    args.push("--", url);
    const done = () => jar && fs.rm(jar, { force: true }, () => {});
    return new Promise((resolve, reject) => {
      execFile(bin, args, { windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: flat ? 300000 : 120000, env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } },
        (err, stdout, stderr) => {
          done();
          if (err) {
            const lines = String(stderr || err.message).trim().split(/\r?\n/);
            return reject(new Error(lines[lines.length - 1] || "yt-dlp failed"));
          }
          try {
            resolve(JSON.parse(stdout));
          } catch {
            reject(new Error("yt-dlp returned unreadable output"));
          }
        });
    });
  }
}

module.exports = {
  isYoutubeUrl, isHttpUrl, singleVideoId, isSingleVideo, playlistUrl, parseListing, QUALITIES, quality, publicQualities, pickOption,
  humanSize, buildOptions, publicOptions, storyboard, cookieFile, InfoCache, TTL,
};
