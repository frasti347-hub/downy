const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, Notification, nativeImage, clipboard, screen } = require("electron");
const tools = require("./tools");
const { InfoCache, isYoutubeUrl, isHttpUrl, isSingleVideo, playlistUrl, quality, publicQualities, buildOptions, publicOptions, storyboard } = require("./formats");
const { Settings } = require("./settings");
const { Manager } = require("./manager");
const { Scheduler } = require("./scheduler");
const { realPower } = require("./power");
const { startServer, PORT } = require("./server");
const { ExtensionCopy, openChrome } = require("./extension");
const { Updater } = require("./updater");
const { Installer } = require("./installer");
const { Prompts } = require("./prompt");
const { parseClip } = require("./clip");
const { readZip, zipView, chooseEntries } = require("./zip");
const subtitles = require("./subtitles");
const { fromApp, lockDown } = require("./guard");
const { testVar } = require("./dev");
const { ListDelta } = require("./delta");

const ASSETS = path.join(__dirname, "..", "renderer", "assets");

app.setAppUserModelId("dev.downy.app");
if (testVar("DOWNY_USER_DATA")) app.setPath("userData", testVar("DOWNY_USER_DATA"));
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Opened from a shortcut, Downy starts in its install folder, which users cannot write to
  // under Program Files. Child processes inherit this folder, and yt-dlp writes temp files
  // into it when testing formats, so move to the data folder.
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    process.chdir(app.getPath("userData"));
  } catch {}
  let win = null;
  const listDelta = new ListDelta();
  let countdownWin = null;
  let tray = null;
  let quitting = false;
  let lastLogin = null;
  let settings, cache, manager, scheduler, extension, updater, installer, prompts;
  let restartForUpdate = false;
  const startHidden = process.argv.includes("--hidden");

  const icon = (name) => nativeImage.createFromPath(path.join(ASSETS, name));

  // Covers the main window and every confirm window. The main window then opens
  // web links in the browser with its own handler.
  app.on("web-contents-created", (_e, contents) => lockDown(contents));

  function createWindow() {
    // For testing: DOWNY_WINDOW_SIZE=960x700 opens the window at another size.
    const [w, h] = (/^\d+x\d+$/.test(testVar("DOWNY_WINDOW_SIZE") || "") ? testVar("DOWNY_WINDOW_SIZE") : "1180x760").split("x").map(Number);
    win = new BrowserWindow({
      width: w,
      height: h,
      minWidth: 820,
      minHeight: 540,
      show: false,
      frame: false,
      backgroundColor: "#000000",
      title: "Downy",
      icon: icon("icon.png"),
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.removeMenu();
    // A new or reloaded page has no rows yet, so the next update sends all of them.
    win.webContents.on("did-start-loading", () => listDelta.reset());
    win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
    win.once("ready-to-show", () => {
      if (!startHidden || !settings.get().onboarded) win.show(); // the first run always shows the welcome screen
    });
    if (testVar("DOWNY_SCREENSHOT")) {
      const shoot = async (n) => {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(`${testVar("DOWNY_SCREENSHOT")}-${n}.png`, img.toPNG());
      };
      let n = 0;
      win.webContents.on("console-message", (e) => console.log("[renderer]", e.message));
      win.webContents.once("did-finish-load", () => {
        if (testVar("DOWNY_EVAL")) setTimeout(() => win.webContents.executeJavaScript(testVar("DOWNY_EVAL")), 800);
        setTimeout(() => shoot(n++), 1500);
        setInterval(() => shoot(n++), Number(testVar("DOWNY_SCREENSHOT_EVERY") || 4000));
      });
    }
    win.on("close", (e) => {
      if (!quitting && settings.get().closeToTray) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on("closed", () => (win = null));
    const sendState = () => win?.webContents.send("window", { maximized: win.isMaximized() });
    win.on("maximize", sendState);
    win.on("unmaximize", sendState);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
  }

  function openCountdown() {
    if (countdownWin) {
      if (countdownWin.isMinimized()) countdownWin.restore();
      countdownWin.show();
      countdownWin.focus();
      return;
    }
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    const w = 380;
    const h = 190;
    countdownWin = new BrowserWindow({
      width: w,
      height: h,
      x: Math.round(x + (width - w) / 2),
      y: Math.round(y + (height - h) / 2),
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      maximizable: false,
      minimizable: false,
      alwaysOnTop: true,
      show: false,
      title: "Downy",
      icon: icon("icon.png"),
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    countdownWin.removeMenu();
    countdownWin.loadFile(path.join(__dirname, "..", "renderer", "countdown.html"));
    countdownWin.once("ready-to-show", () => {
      countdownWin?.show();
      countdownWin?.focus();
    });
    countdownWin.on("closed", () => {
      countdownWin = null;
    });
  }

  function closeCountdown() {
    if (!countdownWin) return;
    countdownWin.close();
  }

  function show(focusId) {
    if (!win) createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (focusId) win.webContents.send("focus-download", focusId);
  }

  // Opens the playlist picker for a link the extension sent. A window that was just created
  // has no page to receive it yet.
  function showPlaylist(url) {
    show();
    const send = () => win?.webContents.send("playlist", url);
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
    else send();
  }

  // The last page from the link grabber: { listing, cookies, userAgent }. Cookies stay in memory only.
  let grabbed = null;

  // Opens the link grabber's picker. Links Downy already has start unticked.
  function showGrab(g) {
    grabbed = g;
    const have = g.listing.entries.filter((e) => dupesOf({ url: e.url }).length).map((e) => e.id);
    show();
    const send = () => win?.webContents.send("grab", { ...g.listing, have });
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
    else send();
  }

  function reveal(id, select = true) {
    const j = id && manager.get(id);
    if (select && j?.filepath && fs.existsSync(j.filepath)) shell.showItemInFolder(j.filepath);
    else if (j?.filepath) openFolder(path.dirname(j.filepath));
    else openFolder();
  }

  // `folder` is a path inside the download folder, such as "Downloads" or "YouTube/1080p".
  function openFolder(folder) {
    const root = path.resolve(settings.get().downloadDir);
    let dir = folder ? path.resolve(root, folder) : root;
    if (dir !== root && !dir.startsWith(root + path.sep)) dir = root;
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
  }

  let trayMenuKey = "";
  function updateTray(list) {
    if (!tray) return;
    const active = list.filter((d) => d.status === "downloading");
    const speed = active.reduce((n, d) => n + d.speed, 0);
    tray.setToolTip(active.length
      ? `Downy: ${active.length} downloading at ${formatSpeed(speed)}`
      : "Downy: no downloads running");
    // Updates come several times a second while files run. The menu is rebuilt only when what it offers changes.
    const canPause = list.some((d) => d.status === "downloading" || d.status === "queued");
    const canResume = list.some((d) => d.status === "paused");
    const menuKey = [canPause, canResume, updater?.ready ? updater.state.version : ""].join("|");
    if (menuKey === trayMenuKey) return;
    trayMenuKey = menuKey;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Downy", click: () => show() },
      { type: "separator" },
      { label: "Pause all", enabled: canPause, click: () => manager.pauseAll() },
      { label: "Resume all", enabled: canResume, click: () => manager.resumeAll() },
      { label: "Open download folder", click: () => openFolder() },
      { type: "separator" },
      ...(updater?.ready ? [{ label: `Restart to update to ${updater.state.version}`, click: restartToUpdate }] : []),
      { label: "Quit Downy", click: () => app.quit() },
    ]));
  }

  function extensionSeen(version) {
    if (extension.markSeen(version)) win?.webContents.send("extension", extension.status());
  }

  function formatSpeed(n) {
    if (!n) return "0 KB/s";
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB/s`;
    return `${(n / 1024 / 1024).toFixed(1)} MB/s`;
  }

  function applyLogin() {
    if (!app.isPackaged) return; // a dev build would register the bare electron.exe
    const openAtLogin = !!(settings.get().openAtLogin || manager.pendingScheduled().length > 0);
    if (openAtLogin === lastLogin) return;
    lastLogin = openAtLogin;
    app.setLoginItemSettings({ openAtLogin, path: process.execPath, args: ["--hidden"] });
  }

  // downy:// links let the extension start Downy when it is not running.
  if (app.isPackaged) app.setAsDefaultProtocolClient("downy", process.execPath, []);
  app.on("second-instance", () => show());

  app.whenReady().then(async () => {
    const dataDir = app.getPath("userData");
    installer = new Installer(dataDir);
    installer.on("change", (st) => win?.webContents.send("install", st));
    settings = new Settings(dataDir);
    cache = new InfoCache(path.join(dataDir, "cache"));
    manager = new Manager({ dataDir, cache, settings });
    scheduler = new Scheduler({ dataDir, manager, power: realPower({ quit: () => app.quit() }) });
    cache.prune(manager.infoFiles());
    prompts = new Prompts({
      manager, cache, settings, icon: icon("icon.png"),
      // A finished file shows in its folder, a download still in the list shows in the window.
      reveal: (id) => (manager.get(id)?.status === "done" ? reveal(id) : show(id)),
      onStart: (d) => {
        if (settings.get().showOnStart) show(d.id);
      },
    });
    extension = new ExtensionCopy(dataDir);
    extension.sync();
    updater = new Updater();
    updater.on("change", (u) => {
      win?.webContents.send("update", u);
      updateTray(manager.list());
    });

    createWindow();
    tray = new Tray(icon("tray.png"));
    tray.on("click", () => show());
    updateTray(manager.list());
    applyLogin();

    manager.on("update", (list) => {
      if (win) win.webContents.send("downloads", listDelta.next(list));
      else listDelta.reset();
      updateTray(list);
      scheduler.tick();
      applyLogin();
    });
    scheduler.on("change", (view) => {
      win?.webContents.send("schedule", view);
      if (view.countdown) {
        openCountdown();
        countdownWin?.webContents.send("schedule", view);
      } else {
        countdownWin?.webContents.send("schedule", view);
        closeCountdown();
      }
      applyLogin();
    });
    // Files in a batch get one notification when the batch ends, not one each.
    manager.on("finished", (d) => {
      if (d.batch || !settings.get().notify || !Notification.isSupported()) return;
      // A folder the user picked outside the download folder ("Other") goes by its own name.
      const where = d.dir === "Other" ? path.basename(path.dirname(d.filepath)) : (d.dir || d.folder).replace(/\//g, " / ");
      const body = [d.title, `Saved to ${where}`, d.note].filter(Boolean).join("\n");
      const n = new Notification({ title: "Download saved", body, icon: path.join(ASSETS, "icon.png") });
      n.on("click", () => reveal(d.id));
      n.show();
    });
    manager.on("failed", (d) => {
      if (d.batch || !settings.get().notify || !Notification.isSupported()) return;
      const n = new Notification({ title: "Download failed", body: `${d.title}\n${d.error}`, icon: path.join(ASSETS, "icon.png") });
      n.on("click", () => show(d.id));
      n.show();
    });
    manager.on("batch-finished", (b) => {
      if (!settings.get().notify || !Notification.isSupported()) return;
      const body = [`${b.saved} saved`, b.failed ? `${b.failed} failed` : ""].filter(Boolean).join(", ");
      const n = new Notification({ title: `Batch of ${b.count} finished`, body, icon: path.join(ASSETS, "icon.png") });
      n.on("click", () => show(manager.batchJobs(b.id)[0]?.id));
      n.show();
    });
    settings.on("change", () => {
      applyLogin();
      manager.sweepParts(); // the download folder may have changed
      manager.schedule();
      win?.webContents.send("settings", settings.get());
    });

    try {
      await startServer({ manager, cache, settings, tools, prompts, token: extension.token, extensionVersion: extension.version, actions: { show, reveal, extensionSeen, playlist: showPlaylist, grab: showGrab } });
    } catch (e) {
      dialog.showErrorBox("Downy could not start its helper",
        `Port ${PORT} is in use. If the old Python helper is running, close it (end pythonw.exe in Task Manager) and start Downy again.\n\n${e.message}`);
    }
    manager.schedule();
    updater.start();
    installer.updateYtdlp();
  });

  function restartToUpdate() {
    if (!updater.ready) return;
    restartForUpdate = true;
    app.quit();
  }

  // With "Keep running in the tray" on, closing only hides the window, so this runs
  // when that setting is off. Quit through before-quit so downloads are saved as paused.
  app.on("window-all-closed", () => {
    if (!settings?.get().closeToTray) app.quit();
  });

  app.on("before-quit", async (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    scheduler?.close();
    closeCountdown();
    // A restart for an update picks the running downloads up again once the new version starts.
    await manager?.shutdown({ resume: restartForUpdate });
    tray?.destroy();
    updater?.install(restartForUpdate); // a downloaded update also installs when Downy quits from the tray
    app.exit(0);
  });

  // ----------------------------------------------------------------- IPC

  const handle = (name, fn) => ipcMain.handle(name, async (e, ...args) => {
    try {
      if (!fromApp(e)) throw new Error("This request did not come from Downy.");
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  handle("state", () => ({
    downloads: manager.list(),
    settings: settings.get(),
    schedule: scheduler.get(),
    tools: tools.status(),
    install: installer.state,
    extension: extension.status(),
    update: updater.state,
    maximized: win?.isMaximized() || false,
  }));
  handle("settings:set", (patch) => settings.set(patch));
  handle("schedule:get", () => scheduler.get());
  handle("schedule:set", (patch) => scheduler.set(patch));
  handle("schedule:cancel", () => scheduler.cancelCountdown());
  handle("settings:choose-folder", async () => {
    const r = await dialog.showOpenDialog(win, {
      title: "Choose where Downy saves videos",
      defaultPath: settings.get().downloadDir,
      properties: ["openDirectory", "createDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return settings.get();
    return settings.set({ downloadDir: r.filePaths[0] });
  });
  handle("tools:recheck", () => {
    tools.resetCache();
    return tools.status();
  });
  handle("extension:open-chrome", () => {
    clipboard.writeText("chrome://extensions");
    return openChrome();
  });
  handle("extension:copy-path", () => clipboard.writeText(extension.dir));
  handle("extension:show-folder", () => {
    extension.sync(); // put the files back if someone deleted them
    shell.openPath(extension.dir);
  });
  handle("tools:install", async () => {
    const st = await installer.install();
    return { install: st, tools: tools.status() };
  });
  handle("update:check", () => updater.check());
  handle("update:restart", () => restartToUpdate());
  handle("formats", async (url) => {
    if (!isYoutubeUrl(url)) throw new Error("Paste a YouTube link, such as youtube.com/watch?v=...");
    // A playlist or channel link has no video to read formats from, so it goes to the playlist picker.
    // A video inside a playlist stays a video, and says which playlist it is in.
    const list = playlistUrl(url);
    if (list && !isSingleVideo(url)) return { list };
    const { info } = await cache.get(url);
    const tracks = subtitles.tracks(info);
    return {
      dupes: dupesOf({ url }),
      title: info.title, thumbnail: info.thumbnail, duration: info.duration, channel: info.channel || info.uploader,
      options: publicOptions(buildOptions(info)), storyboard: storyboard(info), list,
      subtitles: subtitles.publicTracks(tracks),
      subtitlePick: subtitles.preselect(tracks, settings.get().subtitleLangs),
    };
  });
  // Read again each time the picker opens, so a playlist that grew since the last look shows its new videos.
  handle("playlist", async (url) => {
    const list = playlistUrl(url);
    if (!list) throw new Error("That is not a YouTube playlist or channel");
    const listing = await cache.listing(list, { fresh: true });
    // Videos Downy already has start unticked.
    const have = settings.get().warnDuplicates === false ? [] : manager.haveVideos(listing.entries.map((e) => e.id));
    return { ...listing, qualities: publicQualities(), have };
  });
  handle("playlist:download", async (url, ids, qualityId) => {
    const list = playlistUrl(url);
    if (!list) throw new Error("That is not a YouTube playlist or channel");
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw new Error("Pick at least one video");
    if (!quality(qualityId)) throw new Error("Pick a quality first");
    const { batch } = manager.addPlaylist(await cache.listing(list), ids, qualityId);
    return { batch };
  });
  handle("download", (url, option, clip, subs, schedule) => {
    if (!isHttpUrl(url)) throw new Error("Downy can only read http and https pages");
    if (typeof option !== "string") throw new Error("Pick a format first");
    const valid = Array.isArray(subs) && subs.every((x) => typeof x === "string") ? subs : undefined;
    return manager.add(url, option, { schedule: !!schedule }, clip, valid);
  });
  // Says whether a time range can be used for a video that is duration seconds long.
  handle("clip:check", (raw, duration) => parseClip(raw, Number(duration) || 0));
  // The composer's last file link, probed once: a pasted ZIP link shows its files, and Enter
  // on any link the composer already checked starts that draft without a second probe.
  let checked = null; // { url, draft, zip, at }
  async function checkLink(url) {
    if (typeof url !== "string") throw new Error("That is not a valid link"); // draftFile checks the rest
    if (checked?.url !== url || Date.now() - checked.at > 5 * 60 * 1000) {
      const draft = await manager.draftFile({ url });
      checked = { url, draft, zip: await readZip(draft), at: Date.now() };
    }
    return checked;
  }
  // Downloads Downy already has of a link, unless the warning is turned off in Settings.
  const dupesOf = (spec) => (settings.get().warnDuplicates === false ? [] : manager.duplicates(spec));
  const fileDupes = ({ url, draft }) => dupesOf({ url, filename: draft.filename, size: draft.expected });
  const zipOffer = (c) => ({ title: c.draft.filename, size: c.draft.expected, files: zipView(c.zip), dupes: fileDupes(c) });
  handle("file:check", async (url) => {
    const c = await checkLink(url);
    return c.zip ? zipOffer(c) : null;
  });
  // files: undefined asks for the file list of a ZIP, null takes the whole file, or entry indices.
  // A link Downy already has comes back as { dupe } unless `again` says to download it anyway.
  handle("add-file", async (url, files, schedule, again) => {
    const c = await checkLink(url);
    if (c.zip && files === undefined) return { zip: zipOffer(c) };
    if (!again && files === undefined) {
      const dupes = fileDupes(c);
      if (dupes.length) return { dupe: { title: c.draft.filename, size: c.draft.expected, ext: c.draft.ext, dupes } };
    }
    checked = null;
    return manager.commit(c.zip ? chooseEntries(c.draft, c.zip, files) : c.draft, { schedule: !!schedule });
  });
  // The files picked in the link grabber's picker, by their ids in the listing.
  handle("grab:download", async (id, ids, schedule) => {
    if (!grabbed || grabbed.listing.id !== id) throw new Error("This list of links is gone. Grab the page again.");
    if (!Array.isArray(ids) || !ids.length) throw new Error("Pick at least one file");
    const want = new Set(ids.map(String));
    const links = grabbed.listing.entries.filter((e) => want.has(e.id));
    const { listing, cookies, userAgent } = grabbed;
    const result = await manager.addLinks(links, { referrer: listing.page, userAgent, cookies, schedule: !!schedule });
    if (grabbed?.listing.id === id) grabbed = null; // drops the cookies once they are with the downloads
    return result;
  });
  handle("pause", (id) => manager.pause(id));
  handle("resume", (id) => manager.resume(id));
  handle("limit", (id, rate) => manager.setLimit(String(id), Number(rate)));
  handle("pause-all", () => manager.pauseAll());
  handle("resume-all", () => manager.resumeAll());
  handle("cancel", (id) => manager.cancel(id));
  // One id or a list of ids, for clearing a section of the list.
  handle("remove", (ids) => manager.remove(Array.isArray(ids) ? ids.map(String) : String(ids)));
  handle("move", (id, beforeId) => manager.move(String(id), beforeId ? String(beforeId) : null));
  handle("move-to-top", (id) => manager.moveToTop(String(id)));
  handle("batch:start", (ids, mode) => manager.startBatch((Array.isArray(ids) ? ids : [ids]).map(String), mode === "all" ? "all" : "one"));
  handle("batch:pause", (id) => manager.pauseBatch(String(id)));
  handle("batch:resume", (id) => manager.resumeBatch(String(id)));
  handle("batch:retry", (id) => manager.retryBatch(String(id)));
  handle("batch:cancel", (id) => manager.cancelBatch(String(id)));
  handle("batch:dismiss", (id) => manager.dismissBatch(String(id)));
  handle("clear", (scope) => manager.clearFinished(scope));
  handle("open-file", (id) => {
    const j = manager.get(id);
    if (!j?.filepath || !fs.existsSync(j.filepath)) throw new Error("The file was moved or deleted.");
    return shell.openPath(j.filepath);
  });
  handle("reveal", (id) => reveal(id));
  handle("open-folder", (folder) => openFolder(folder));
  handle("folder-counts", () => manager.folderCounts());
  handle("window", (action) => {
    if (!win) return;
    if (action === "minimize") win.minimize();
    else if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (action === "close") win.close();
  });
}
