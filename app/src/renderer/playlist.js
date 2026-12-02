/* global $, el, state, call, setHint, defaultHint, closePicker, renderPicker, render, showBatch */
// The playlist picker: the videos of a playlist or channel tab with a check box on each, and one quality
// for the whole set. It fills the composer's #picker panel, like the single-video picker and the ZIP picker.
(() => {
  const videos = (n) => `${n} ${n === 1 ? "video" : "videos"}`;
  // The same shortening the single-video picker uses for its quality buttons.
  const short = (q) => (q.kind === "video" ? q.label.replace(/^MP4 file, quality /, "") : q.kind === "mp3" ? "MP3" : "M4A");

  // Only the newest lookup may open the picker, and only while the box holds what it held at the start.
  let request = 0;

  window.openPlaylist = async (listUrl) => {
    const req = ++request;
    const typed = $("url").value;
    setHint("Reading the playlist", false, "loader");
    const res = await downy.playlist(listUrl);
    if (req !== request || $("url").value !== typed) return;
    if (!res.ok) return setHint(res.error, true, "alert");
    const { qualities, ...listing } = res.data;
    if (!listing.entries.length) return setHint("This playlist has no videos Downy can download", true, "alert");
    // Videos Downy already has start unticked and say so on their row.
    const have = new Set(listing.have || []);
    state.picker = { url: listUrl, playlist: listing, qualities, have, picked: new Set(listing.entries.map((e) => e.id).filter((id) => !have.has(id))), quality: "v1080" };
    renderPicker();
    defaultHint();
  };

  // The "Whole playlist" link in the head of the single-video picker, for a video that sits in a playlist.
  window.playlistLink = (listUrl) => {
    const b = el("button", "link pick-whole", "Whole playlist");
    b.type = "button";
    b.title = "Pick videos from the playlist this video is in";
    b.onclick = () => window.openPlaylist(listUrl);
    return b;
  };

  window.renderPlaylist = (panel) => {
    const pk = state.picker;
    const { playlist: pl, qualities } = pk;
    const ids = pl.entries.map((e) => e.id);

    const head = el("div", "pick-head");
    const cover = el("img");
    cover.src = pl.entries[0].thumbnail;
    cover.alt = "";
    cover.referrerPolicy = "no-referrer";
    const text = el("div");
    text.append(el("div", "pick-title", pl.title), el("div", "pick-sub", [videos(ids.length), pl.channel].filter(Boolean).join(", ")));
    head.append(cover, text);

    const grid = el("div", "pick-grid pl-grid");
    const chips = new Map();
    for (const q of qualities) {
      const b = el("button", "pick");
      b.type = "button";
      b.append(el("b", "", short(q)), el("span", "", q.kind === "video" ? "MP4" : "Audio"));
      b.title = state.settings?.organize ? `${q.label}, saved in a playlist folder inside YouTube / ${q.folder}` : q.label;
      b.onclick = () => {
        pk.quality = q.id;
        paintChips();
      };
      chips.set(q.id, b);
      grid.append(b);
    }

    const all = el("button", "link", "Select all");
    const none = el("button", "link", "Select none");
    for (const b of [all, none]) b.type = "button";
    const count = el("span", "pl-count");
    count.setAttribute("aria-live", "polite");
    const bar = el("div", "pl-bar");
    bar.append(all, none, count);

    // One pass over the entries: the list can hold hundreds of videos.
    const list = el("div", "pl-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Videos to download");
    const rows = document.createDocumentFragment();
    for (const e of pl.entries) {
      const row = el("label", "pl-row");
      const box = el("input", "pl-check");
      box.type = "checkbox";
      box.checked = pk.picked.has(e.id);
      box.dataset.id = e.id;
      const thumb = el("img");
      thumb.loading = "lazy";
      thumb.decoding = "async";
      thumb.referrerPolicy = "no-referrer";
      thumb.alt = "";
      thumb.width = 64;
      thumb.height = 36;
      thumb.src = e.thumbnail;
      const title = el("span", "pl-title", e.title);
      title.title = e.title;
      if (pk.have.has(e.id)) {
        title.prepend(el("span", "pl-have", "Have it"));
        title.title = `${e.title}
Downy already has this video`;
      }
      row.append(box, thumb, title, el("span", "pl-dur", e.duration ? formatTime(e.duration) : ""));
      rows.append(row);
    }
    list.append(rows);
    const boxes = list.querySelectorAll("input");

    const go = el("button", "btn primary");
    const cancel = el("button", "btn ghost", "Cancel");
    for (const b of [go, cancel]) b.type = "button";
    const actions = el("div", "pick-actions");
    actions.append(go, cancel);

    // A tick or a click only changes the count and the button, never the list.
    const paintCount = () => {
      const n = pk.picked.size;
      count.textContent = `${n} of ${ids.length} picked` + (pk.have.size ? `, ${pk.have.size} you already have` : "");
      go.textContent = n ? `Download ${videos(n)}` : "Pick videos to download";
      go.disabled = !n;
    };
    const paintChips = () => {
      for (const [id, b] of chips) b.setAttribute("aria-pressed", String(id === pk.quality));
    };
    const pickAll = (on) => {
      for (const b of boxes) b.checked = on;
      pk.picked = new Set(on ? ids : []);
      paintCount();
    };
    list.addEventListener("change", (e) => {
      if (e.target.checked) pk.picked.add(e.target.dataset.id);
      else pk.picked.delete(e.target.dataset.id);
      paintCount();
    });
    all.onclick = () => pickAll(true);
    none.onclick = () => pickAll(false);
    cancel.onclick = closePicker;
    go.onclick = async () => {
      if (!pk.picked.size) return;
      go.disabled = true;
      let batch;
      try {
        ({ batch } = await call(downy.downloadPlaylist, pk.url, [...pk.picked], pk.quality));
      } catch {
        return paintCount();
      }
      // The picker may have been closed, or the box used for another link, while Downy added the videos.
      if (state.picker === pk) {
        closePicker();
        $("url").value = "";
        defaultHint();
      }
      state.tab = "downloads";
      state.folder = null;
      render();
      showBatch(batch);
    };

    panel.replaceChildren(head, el("div", "pick-group", "Quality for every video"), grid, bar, list, actions);
    panel.hidden = false;
    paintChips();
    paintCount();
    chips.get(pk.quality)?.focus();
  };
})();
