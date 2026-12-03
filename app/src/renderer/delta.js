// Applies an update from ListDelta in src/main/delta.js to the rows the window has, by id.
// Returns the list in the order of `ids`, or null when a row is missing and the window must ask for the whole list.
window.applyDelta = (byId, { ids, rows }) => {
  for (const d of rows) byId.set(d.id, d);
  const list = ids.map((id) => byId.get(id));
  if (list.some((d) => !d)) return null;
  if (byId.size !== list.length) {
    const keep = new Set(ids);
    for (const id of byId.keys()) if (!keep.has(id)) byId.delete(id);
  }
  return list;
};
