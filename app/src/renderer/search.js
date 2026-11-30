// Search helpers for the Finished tab.

window.parseQuery = (text) => {
  const seen = new Set();
  for (const part of String(text || "").toLocaleLowerCase().split(/\s+/)) {
    if (part) seen.add(part);
  }
  return [...seen];
};

window.siteOf = (url) => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return "";
  }
};

window.findTerms = (text, terms) => {
  if (!text || !terms || !terms.length) return [];
  const lower = text.toLocaleLowerCase();
  // Skip highlights when case folding changes string length so indexes stay aligned.
  if (lower.length !== text.length) return [];
  const ranges = [];
  for (const term of terms) {
    const needle = String(term || "").toLocaleLowerCase();
    if (!needle) continue;
    let from = 0;
    while (true) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) break;
      ranges.push([idx, idx + needle.length]);
      from = idx + 1;
    }
  }
  if (!ranges.length) return [];
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const [start, end] = ranges[i];
    const last = merged[merged.length - 1];
    if (start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
};

window.matchFields = (fields, terms) => {
  if (!terms || !terms.length) return true;
  const hay = fields.map((f) => String(f || "").toLocaleLowerCase());
  return terms.every((term) => {
    const needle = String(term || "").toLocaleLowerCase();
    return !needle || hay.some((f) => f.includes(needle));
  });
};
