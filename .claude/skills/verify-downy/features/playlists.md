# Playlists and channels

A user who pastes a YouTube playlist link or a channel link gets a list of its videos under the box instead of a format picker. Each row has a check box, a thumbnail, the title and the length. Select all and Select none sit above the list with a count such as "2 of 182 picked", and one row of quality chips (2160p down to 144p, M4A and MP3) applies to every picked video. Download queues the picked videos as one batch that runs one at a time in playlist order, into a folder named after the playlist inside the quality's folder, such as `YouTube\144p\Popular Music Videos\`. A link to one video inside a playlist still opens the normal picker, with a Whole playlist button beside Trim.

## Sub-features

- `pl-list` lists a playlist (`playlist?list=`) or a channel tab (`@handle`, `/videos`, `/shorts`, `/streams`) with one `yt-dlp --flat-playlist -J` call, without blocking the window.
- `pl-pick` changes the picked rows with the check boxes, Select all and Select none, and updates the count and the Download button's label.
- `pl-quality` picks one quality chip for the whole set. A video without that height gets the next lower one and still lands in the chip's folder.
- `pl-batch` queues the picked videos as one batch in mode "one". The batch row reads "file 1 of N" with Next, and the batch-finished message reads "Batch of N finished. N saved".
- `pl-whole` is the Whole playlist button on a `watch?v=...&list=...` link, which opens the playlist list.
- `pl-api` is `POST api/playlist`, which the extension popup button and the overlay menu item call. It opens the list in the main window and refuses links that are not playlists or channels with a 400.

## How to get to it (user POV)

- Main window: paste a playlist or channel link and press Enter. The list replaces the format picker.
- Main window: paste a video link that carries `&list=`, press Enter, then click Whole playlist at the top right of the format picker.
- Chrome: on a playlist or channel page, open the Downy popup and click Download this playlist in Downy. On a video inside a playlist, open the quality menu and click Whole playlist in Downy. Both bring Downy's window up with the list open.

## Driving it with downy-verify

Preconditions:

- Baseline from `README.md`, plus the real network and yt-dlp (`$V doctor` lists them). The local file server has no playlists, so this feature can't run offline.
- Playlist `https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI` (Popular Music Videos, about 180 entries) and channel `https://www.youtube.com/@veritasium/videos` (about 455 entries).
- `ffprobe` on PATH to measure the result.

- **Long list without a freeze (`pl-list`).** Before pressing Enter, install an observer with `$V eval 'window.__long=[];new PerformanceObserver(l=>l.getEntries().forEach(e=>__long.push(Math.round(e.duration)))).observe({type:"longtask",buffered:true});1'`. Then `$V type '#url' "https://www.youtube.com/@veritasium/videos" --replace`, `$V key Enter` and `$V wait 'document.querySelectorAll(".pl-row").length' --timeout 60000`. The hint reads "Reading the playlist" while yt-dlp runs (about 7 s for 455 videos). `$V eval '__long'` prints only short tasks; the 2026-11-30 run had one of 59 ms. Check the observer itself with `$V eval 'const t=performance.now();while(performance.now()-t<120);1'` and see a 120 entry appear in `__long`.
- **Pick (`pl-pick`).** Paste the playlist link the same way. Run `$V click '#picker .pl-bar button' --text "Select none"`, then `$V click '.pl-row:nth-child(1) .pl-check'` and `$V click '.pl-row:nth-child(3) .pl-check'`. `.pl-count` reads "2 of 182 picked" (the total moves as YouTube edits the list) and the primary button reads "Download 2 videos".
- **Quality (`pl-quality`).** Run `$V click '#picker .pl-grid .pick' --text "144pMP4"`. That chip has `aria-pressed="true"` and the others "false".
- **Batch (`pl-batch`).** Run `$V click '#picker .pick-actions .primary' --shot batch-queued`. `$V wait 'document.querySelector(".batch-row")'` passes and the row reads "file 1 of 2". Wait with `$V wait 'downy.state().then(r=>{const b=r.data.downloads.filter(d=>d.batch);return b.length===2&&b.every(d=>d.status==="done")})' --timeout 120000`. `$V files --save after-batch` lists both files under `downloads/YouTube/144p/Popular Music Videos/`, and ffprobe on each shows a video stream of height 144 and an audio stream.
- **Whole playlist (`pl-whole`).** Run `$V type '#url' "https://www.youtube.com/watch?v=fOT0BUpITw8&list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI" --replace` and `$V key Enter`. The normal tiles show, with `.pick-whole` reading Whole playlist next to Trim. `$V click '.pick-whole'` opens the list. Select none, check row 2, click the chip `--text "MP3Audio"` and the primary button. The MP3 lands in `downloads/YouTube/MP3/Popular Music Videos/`.
- **Extension call (`pl-api`).** Run `$V api POST api/playlist '{"url":"https://www.youtube.com/@3blue1brown"}'`. It answers 200 and the main window opens the list (155 entries on 2026-11-30), with the link in `#url`. `{"url":"https://www.youtube.com/watch?v=abc"}` and `{"url":"https://example.com/?list=x"}` answer 400 with "That is not a YouTube playlist or channel".

## Gotchas

- `--text` matches the whole textContent, so the quality chips are "144pMP4", "1080pMP4", "MP3Audio" and "M4AAudio", with no space.
- Each video reads its formats only when its turn comes, so the rows sit at Waiting with no size until they start. A row that fails to read its formats fails alone and the batch goes on.
- Private and deleted videos are left out of the list, so the count can be lower than the number YouTube shows.
- The composer's `.composer input` rule styles the link field. The check boxes undo it in `playlist.css`; a change to that rule can break the rows again, so take a shot of the list after touching composer styles.
- After `location.reload()` the window can keep old CSS and the old link in `#url`. Use `--replace` when typing, and relaunch after CSS changes.
- The extension popup button and the overlay menu item were not clicked in real Chrome on 2026-11-30. `pl-api` covers the call they make, not the buttons.
