# Link grabber

The extension popup has Grab links to files on this page on every web page. It collects the links in every frame whose path ends in a file name, plus the sources of video and audio elements, and sends them with each site's cookies to `api/grab`. Downy keeps links to files (pages like `.html` and `.php` and links without a file name are dropped), sorts them into Archives, Programs, Documents, Video, Audio, Images and Other, and opens a picker in the composer. Links Downy already has start unticked and read "Have it". Download N files checks each link, 6 at a time, and adds the ones that work as one batch that runs as many at once as Speed allows. Links that fail are named in a toast.

## Sub-features

- `grab-api` answers `{ ok, count }` and opens the picker, or 400 with "This page has no links to files".
- `grab-picker` lists the files with check boxes, Select all and Select none, and the count.
- `grab-filter` shows one type at a time with the chips. Ticks stay as they are.
- `grab-batch` downloads the picked files as one batch into `Downloads\`, and names the links that failed.
- `grab-popup` is the button in the Chrome popup. Branded Chrome ignores `--load-extension`, so drive it in Playwright's Chromium: copy `<run>/data/Chrome extension` (it holds the token), change `BASE` in its `background.js` to the run's API port, load it with `--load-extension`, call `chrome.action.openPopup()` from the service worker, find the `popup.html` target in `/json/list` and click `#grab` with `Input.dispatchMouseEvent`. The popup closes when Downy takes the links.

## How to get to it (user POV)

- In Chrome, open the Downy popup on any web page and click Grab links to files on this page. Downy comes up with the list.

## Driving it with downy-verify

Preconditions:

- Baseline from `README.md`.

- **Send a page (`grab-api`).** `$V api POST api/grab '{"page":{"url":"https://files.example/drivers","title":"Driver downloads"},"links":[{"url":"'$B'/file/Sample.zip","text":"Sample archive"},{"url":"'$B'/file/missing.pdf"},{"url":"'$B'/page.html"}],"cookies":{},"userAgent":"Test"}'` answers `{"ok":true,"count":2}`.
- **The list (`grab-picker`).** `$V wait 'document.querySelectorAll("#picker .gr-row").length'` gives 2. Rows hold `.pl-title` and a checked `.pl-check`.
- **Filter (`grab-filter`).** `$V click '#picker .gr-types .pick:nth-child(2)'` shows only the first type's rows.
- **Download (`grab-batch`).** `$V click '#picker .pick-actions .btn.primary'`. `Sample.zip` ends done and `$V files` matches `/file/Sample.zip`. `#toasts .toast.bad` reads "1 file added. 1 could not be downloaded: missing.pdf (The server answered 404)".

## Gotchas

- Chip text includes its count ("Archives1 file"), so `--text` does not match. Click chips by position.
- The picker forgets the cookies once its files are added. A second Download from a stale picker says "This list of links is gone".
