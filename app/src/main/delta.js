// The main window keeps its own copy of the download list. Each update sends the ids in list order and
// only the rows that changed since the last send. With thousands of finished files, copying the whole
// list to the window on every progress tick cost more than drawing it.
class ListDelta {
  constructor() {
    this.sent = new Map(); // id -> the row as the window last got it
  }

  // The window reloaded or is new, so the next send carries every row.
  reset() {
    this.sent = new Map();
  }

  next(list) {
    const sent = new Map();
    const rows = [];
    for (const d of list) {
      const old = this.sent.get(d.id);
      if (!old || !sameRow(old, d)) rows.push(d);
      sent.set(d.id, d);
    }
    this.sent = sent;
    return { ids: list.map((d) => d.id), rows };
  }
}

// Rows from Manager.public: plain values, with a few small objects and arrays such as segments.
function sameRow(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    if (!(k in b)) return false;
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (x && y && typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y)) continue;
    return false;
  }
  return true;
}

module.exports = { ListDelta, sameRow };
