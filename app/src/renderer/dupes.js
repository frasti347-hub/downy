// The note about a download Downy already has, shared by the main window and the confirm window.
// `dupes` comes from Manager.duplicates(), newest first.

// ["1080p", "MP3", "720p"] -> "1080p, MP3 and 720p"
const joinAnd = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

// "today at 14:05", "yesterday" or "on 2 Dec".
function savedWhen(ts, now = Date.now()) {
  if (!ts) return "";
  const day = new Date(ts).toDateString();
  if (day === new Date(now).toDateString()) return `today at ${new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  if (day === new Date(now - 86400000).toDateString()) return "yesterday";
  return `on ${new Date(ts).toLocaleDateString([], { day: "numeric", month: "short" })}`;
}

function liveState(d) {
  if (d.status === "downloading") return `${Math.round((d.progress || 0) * 100)}% done`;
  if (d.status === "paused") return "paused";
  if (d.status === "scheduled") return "on the schedule";
  if (d.status === "queued") return "waiting in line";
  return "almost done"; // merging or converting
}

// "You already have this as 1080p and MP3, saved yesterday" or "This is already downloading, 45% done".
// Empty when there is nothing to say.
window.dupeNote = (dupes, now = Date.now()) => {
  if (!dupes?.length) return "";
  const as = (list) => {
    const labels = [...new Set(list.filter((d) => d.kind !== "file" && d.label).map((d) => d.label))];
    return labels.length ? ` as ${joinAnd(labels)}` : "";
  };
  const live = dupes.filter((d) => d.status !== "done");
  if (live.length) return `This is already in your downloads${as(live)}, ${liveState(live[0])}`;
  const when = savedWhen(dupes[0].finished, now);
  return `You already have this${as(dupes)}${when ? `, saved ${when}` : ""}`;
};

// The button on the note: a saved file opens its folder, a download still running shows its row.
window.dupeAction = (dupes) => (dupes?.some((d) => d.status !== "done") ? "Show download" : "Show file");
