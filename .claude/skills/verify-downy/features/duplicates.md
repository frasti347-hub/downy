# Duplicate checks

When a link, a YouTube video or a file is one Downy already has, Downy says so before it downloads it again. A file counts as the same when its link matches without the `#part`, or when its name and size match, which catches signed links that change on every click. A YouTube video counts by its id, so `youtu.be` and `watch?v=` links match. Finished files count only while they are still on disk. Failed and cancelled downloads never count. The amber note reads "You already have this as 1080p, saved yesterday" or "This is already in your downloads, 45% done", with Show file or Show download. Settings, Chrome, Warn about files you already have turns it off.

## Sub-features

- `dupe-composer` shows Download again and Cancel when a pasted file link is a duplicate, and the note above the formats in the video picker.
- `dupe-confirm` shows the note in the confirm window, and "Already downloaded" on a row when the window holds several files.
- `dupe-direct` opens the confirm window for a duplicate from Chrome even when Ask before each download is off. A new file still starts at once.
- `dupe-playlist` unticks videos Downy has in the playlist picker and marks them "Have it". Needs the real network.
- `dupe-setting` turns all of it off.

## How to get to it (user POV)

- Main window: paste a link to a file Downy already downloaded and press Enter.
- Chrome: download a file Downy already has. The confirm window opens with the note.

## Driving it with downy-verify

Preconditions:

- Baseline from `README.md`.

- **First copy.** `$V type '#url' "$B/file/small.bin"`, `$V key Enter`, wait for a done row.
- **Paste again (`dupe-composer`).** `$V type '#url' "$B/file/small.bin" --replace`, `$V key Enter`, then `$V wait 'document.querySelector("#picker .dup")?.textContent'`. It reads "You already have this, saved today at ...". The buttons are Show file, Download again and Cancel. `$V click '#picker button' --text 'Download again'` adds `Downloads\small (2).bin`.
- **Confirm window (`dupe-confirm`).** `$V api POST api/file '{"url":"'$B'/file/small.bin","filename":"small.bin"}'`, then `$V wait 'document.querySelector("#dup:not([hidden])")?.textContent' --target prompt`.
- **Confirm off (`dupe-direct`).** In Settings, Chrome, click `input[name=confirm]`. `api/file` with `small.bin` answers `{"prompt":...}`; with `norange.bin` it answers the new download row.
- **Off switch (`dupe-setting`).** Click `input[name=warnDuplicates]`, then paste `small.bin` again. It downloads at once and `#picker .dup` never shows. `data/settings.json` holds `"warnDuplicates": false`.

## Gotchas

- Escape in the confirm window closes it, so the helper prints "the window closed".
- Show file opens Explorer. Don't click it in a run.
