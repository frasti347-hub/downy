/* global $, el, state, toast, setHint, defaultHint, closePicker, renderPicker, render, showBatch */
// The link grabber's picker: the links to files on a page the Chrome extension sent, with a check box on
// each and a filter by type. It fills the composer's #picker panel, like the playlist picker.
(() => {
  const files = (n) => `${n} ${n === 1 ? "file" : "files"}`;

  window.openGrab = (listing) => {
    const have = new Set(listing.have || []);
    state.picker = {
      grab: listing, have, type: "all",
      // Files Downy already has start unticked, so grabbing the same page again picks only what is new.
      picked: new Set(listing.entries.map((e) => e.id).filter((id) => !have.has(id))),
    };
    $("url").value = "";
    renderPicker();
    defaultHint();
  };

  window.renderGrab = (panel) => {
    const pk = state.picker;
    const g = pk.grab;
    const shown = () => g.entries.filter((e) => pk.type === "all" || e.type === pk.type);

    const head = el("div", "pick-head");
    const text = el("div");
    text.append(el("div", "pick-title", g.title), el("div", "pick-sub", `${files(g.entries.length)} linked on ${g.site}`));
    head.append(el("span", "ft-tile", "LINKS"), text);

    // One chip per type on the page, and All. A chip shows only that type; ticks stay as they are.
    const chips = el("div", "pick-grid gr-types");
    const chipOf = new Map();
    for (const t of [{ id: "all", label: "All", count: g.entries.length }, ...(g.types.length > 1 ? g.types : [])]) {
      const b = el("button", "pick");
      b.type = "button";
      b.append(el("b", "", t.label), el("span", "", files(t.count)));
      b.onclick = () => {
        pk.type = t.id;
        paintList();
      };
      chipOf.set(t.id, b);
      chips.append(b);
    }

    const all = el("button", "link", "Select all");
    const none = el("button", "link", "Select none");
    for (const b of [all, none]) b.type = "button";
    const count = el("span", "pl-count");
    count.setAttribute("aria-live", "polite");
    const bar = el("div", "pl-bar");
    bar.append(all, none, count);

    const list = el("div", "pl-list gr-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Files to download");
    const rows = new Map();
    const frag = document.createDocumentFragment();
    for (const e of g.entries) {
      const row = el("label", "pl-row gr-row");
      const box = el("input", "pl-check");
      box.type = "checkbox";
      box.checked = pk.picked.has(e.id);
      box.dataset.id = e.id;
      const name = el("span", "pl-title", e.name);
      if (pk.have.has(e.id)) name.prepend(el("span", "pl-have", "Have it"));
      const where = el("span", "gr-where", e.text ? `${e.text}, ${e.host}` : e.host);
      const words = el("span", "gr-text");
      words.append(name, where);
      row.title = e.url;
      row.append(box, el("span", "gr-ext", e.ext.toUpperCase().slice(0, 4)), words);
      rows.set(e.id, row);
      frag.append(row);
    }
    list.append(frag);

    const go = el("button", "btn primary");
    const cancel = el("button", "btn ghost", "Cancel");
    for (const b of [go, cancel]) b.type = "button";
    const actions = el("div", "pick-actions");
    actions.append(go, cancel);

    const paintCount = () => {
      const n = pk.picked.size;
      count.textContent = `${n} of ${g.entries.length} picked` + (pk.have.size ? `, ${pk.have.size} you already have` : "");
      go.textContent = n ? `Download ${files(n)}` : "Pick files to download";
      go.disabled = !n;
    };
    const paintList = () => {
      const show = new Set(shown().map((e) => e.id));
      for (const [id, row] of rows) row.hidden = !show.has(id);
      for (const [id, b] of chipOf) b.setAttribute("aria-pressed", String(id === pk.type));
    };
    // Select all and Select none act on the rows the chip shows.
    const pickShown = (on) => {
      for (const e of shown()) {
        rows.get(e.id).querySelector("input").checked = on;
        if (on) pk.picked.add(e.id);
        else pk.picked.delete(e.id);
      }
      paintCount();
    };
    list.addEventListener("change", (ev) => {
      if (ev.target.checked) pk.picked.add(ev.target.dataset.id);
      else pk.picked.delete(ev.target.dataset.id);
      paintCount();
    });
    all.onclick = () => pickShown(true);
    none.onclick = () => pickShown(false);
    cancel.onclick = closePicker;
    go.onclick = async () => {
      if (!pk.picked.size) return;
      go.disabled = true;
      cancel.disabled = true;
      // In page order, which is the order the batch runs in.
      const ids = g.entries.filter((e) => pk.picked.has(e.id)).map((e) => e.id);
      go.textContent = `Checking ${files(ids.length)}`;
      setHint(`Checking ${ids.length === 1 ? "the link" : `${ids.length} links`}`, false, "loader");
      const res = await downy.downloadLinks(g.id, ids, state.scheduleMode);
      if (!res.ok) {
        cancel.disabled = false;
        setHint(res.error, true, "alert");
        return paintCount();
      }
      const { batch, added, failed } = res.data;
      if (state.picker === pk) closePicker();
      defaultHint();
      if (failed.length) {
        const first = failed[0];
        toast(`${files(added)} added. ${failed.length} could not be downloaded: ${first.name} (${first.error})${failed.length > 1 ? " and more" : ""}`, true);
      }
      state.tab = "downloads";
      state.folder = null;
      render();
      showBatch(batch);
    };

    panel.replaceChildren(head, ...(chipOf.size > 1 ? [chips] : []), bar, list, actions);
    panel.hidden = false;
    paintList();
    paintCount();
    go.focus();
  };
})();
