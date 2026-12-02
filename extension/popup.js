// Rejects while the service worker restarts; treat that as no answer so polling goes on.
const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function size(n) {
  if (!n) return "";
  const u = ["B", "KB", "MB", "GB"]; let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return (i < 2 ? n.toFixed(0) : n.toFixed(1)) + " " + u[i];
}

const STATUS = {
  queued: "Waiting", paused: "Paused", merging: "Joining video and audio", converting: "Converting to MP3",
  done: "Saved", cancelled: "Cancelled", error: "Failed",
};

async function refresh() {
  const res = await send({ type: "list" });
  const list = $("list"), status = $("status");
  if (!res?.ok) {
    status.className = "bad"; status.textContent = "Not running";
    list.replaceChildren(el("li", "note bad", res?.error || "Downy is not running. Open the Downy app."));
    return setTimeout(refresh, 2000);
  }
  status.className = "ok"; status.textContent = "Running";
  const items = res.data.downloads.slice(0, 6);
  if (!items.length) {
    list.replaceChildren(el("li", "note", "Open a YouTube video and use the Download this video button."));
  } else {
    list.replaceChildren(...items.map((d) => {
      const li = el("li");
      const pct = Math.round(d.progress * 100);
      const meta = d.status === "downloading"
        ? `${pct}%  ${size(d.downloaded)} of ${size(d.expected)}  ${size(d.speed)}/s`
        : `${STATUS[d.status] || d.status}  ${d.label}`;
      li.append(el("div", "t", d.title), el("div", "m", d.status === "error" ? d.error : meta));
      if (["queued", "downloading", "merging", "converting"].includes(d.status)) {
        const track = el("div", "track"), fill = el("div", "fill");
        fill.style.width = pct + "%";
        track.append(fill); li.append(track);
      }
      return li;
    }));
  }
  setTimeout(refresh, 1000);
}

$("manager").onclick = () => send({ type: "manager" });

// A YouTube playlist, a channel's videos, shorts or live tab, or a video in a playlist. Downy checks the link again.
const CHANNEL = /^\/(@[^/]+|(channel|c|user)\/[^/]+)(\/(videos|shorts|streams))?\/?$/;
function listable(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return false;
    return u.searchParams.has("list") || CHANNEL.test(u.pathname);
  } catch {
    return false;
  }
}
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  if (!/^https?:/i.test(tab?.url || "")) return;
  // Every web page can have links to files. Downy opens a list of them to pick from.
  const g = $("grab");
  g.hidden = false;
  g.onclick = async () => {
    g.disabled = true;
    g.textContent = "Reading the page";
    const res = await send({ type: "grab", tabId: tab.id });
    if (res?.ok) return window.close();
    g.disabled = false;
    g.textContent = "Grab links to files on this page";
    $("list").replaceChildren(el("li", "note bad", res?.error || "Downy is not running. Open the Downy app."));
  };
  if (!listable(tab.url)) return;
  const b = $("playlist");
  b.hidden = false;
  b.onclick = async () => {
    const res = await send({ type: "playlist", url: tab.url });
    if (res?.ok) return window.close();
    $("list").replaceChildren(el("li", "note bad", res?.error || "Downy is not running. Open the Downy app."));
  };
});
chrome.storage.local.get("catchDownloads").then(({ catchDownloads = true }) => ($("catch").checked = catchDownloads));
$("catch").onchange = (e) => chrome.storage.local.set({ catchDownloads: e.target.checked });
refresh();
