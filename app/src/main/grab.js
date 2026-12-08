// The link grabber: the extension sends every link on a page, and this keeps the ones that
// point at files, sorted into types the picker can filter by.
const crypto = require("crypto");
const path = require("path");

const MAX_LINKS = 1000;

const TYPES = [
  ["archive", "Archives", "zip rar 7z tar gz tgz bz2 xz zst iso img cab"],
  ["program", "Programs", "exe msi msix appx apk dmg pkg deb rpm appimage jar"],
  ["document", "Documents", "pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt csv epub mobi djvu"],
  ["video", "Video", "mp4 mkv webm avi mov wmv flv m4v ts mpg mpeg 3gp"],
  ["audio", "Audio", "mp3 m4a aac flac wav ogg opus wma"],
  ["image", "Images", "jpg jpeg png gif webp bmp tif tiff svg avif heic psd"],
];
const TYPE_OF = new Map(TYPES.flatMap(([id, , exts]) => exts.split(" ").map((x) => [x, id])));
// Links to these are web pages, not files.
const PAGES = new Set("html htm shtml xhtml php asp aspx jsp cgi pl cfm".split(" "));

// The name and type of a link to a file, or null for a page, a link with no file name, or another scheme.
function classify(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  let name;
  try {
    name = decodeURIComponent(u.pathname.split("/").pop() || "");
  } catch {
    name = u.pathname.split("/").pop() || "";
  }
  const ext = path.extname(name).slice(1).toLowerCase();
  // An extension has a letter in it, so "/v1.2" is not a file.
  if (!ext || ext.length > 8 || !/[a-z]/.test(ext) || !/^[a-z0-9]+$/.test(ext) || PAGES.has(ext)) return null;
  u.hash = "";
  return { url: u.href, name, ext, type: TYPE_OF.get(ext) || "other" };
}

// page: { url, title }, links: [{ url, text }] as the extension collected them, in page order.
// Returns the listing the picker shows, without cookies.
function parseGrab(page, links) {
  const seen = new Set();
  const entries = [];
  for (const l of Array.isArray(links) ? links : []) {
    if (entries.length >= MAX_LINKS) break;
    const c = classify(String(l?.url || ""));
    if (!c || seen.has(c.url)) continue;
    seen.add(c.url);
    const text = String(l.text || "").replace(/\s+/g, " ").trim().slice(0, 200);
    entries.push({ id: String(entries.length), ...c, text: text && text !== c.name ? text : "", host: new URL(c.url).hostname.replace(/^www\./, "") });
  }
  let site = "";
  try {
    site = new URL(String(page?.url || "")).hostname.replace(/^www\./, "");
  } catch {}
  const types = TYPES.map(([id, label]) => ({ id, label })).concat({ id: "other", label: "Other" })
    .map((t) => ({ ...t, count: entries.filter((e) => e.type === t.id).length }))
    .filter((t) => t.count);
  return {
    id: crypto.randomUUID().replace(/-/g, "").slice(0, 12),
    title: String(page?.title || "").trim().slice(0, 200) || site || "This page",
    page: String(page?.url || ""), site, entries, types,
  };
}

// Runs fn over items with at most `limit` running at once, and keeps each result or error in order.
async function eachLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { ok: true, value: await fn(items[i], i) };
      } catch (e) {
        out[i] = { ok: false, error: e.message || String(e) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

module.exports = { classify, parseGrab, eachLimited, MAX_LINKS };
