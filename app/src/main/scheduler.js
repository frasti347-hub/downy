const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

const COUNTDOWN_MS = 60_000;
const MAX_INTERVAL_MS = 2_147_483_647;
const DEFAULTS = {
  start: "02:00",
  stop: "",
  repeat: "daily",
  after: "nothing",
};
const REPEATS = new Set(["daily", "once"]);
const AFTERS = new Set(["nothing", "sleep", "shutdown"]);

function parseHHMM(value) {
  if (typeof value !== "string") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) return null;
  return [Number(m[1]), Number(m[2])];
}

function atDayOffset(hhmm, ref, dayOffset) {
  const hm = parseHHMM(hhmm);
  if (!hm) return null;
  const d = new Date(ref);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hm[0], hm[1], 0, 0);
  return d.getTime();
}

function lastAt(hhmm, now) {
  const today = atDayOffset(hhmm, now, 0);
  if (today === null) return null;
  return today <= now ? today : atDayOffset(hhmm, now, -1);
}

function nextAt(hhmm, now) {
  const today = atDayOffset(hhmm, now, 0);
  if (today === null) return null;
  return today > now ? today : atDayOffset(hhmm, now, 1);
}

function sanitizeRun(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!Number.isFinite(raw.since)) return null;
  if (raw.until !== null && !Number.isFinite(raw.until)) return null;
  if (!Array.isArray(raw.ids)) return null;
  return {
    since: raw.since,
    until: raw.until,
    ids: [...new Set(raw.ids.filter((id) => typeof id === "string" || typeof id === "number"))],
  };
}

class Scheduler extends EventEmitter {
  constructor({ dataDir, manager, power, now = Date.now, every = 15000 }) {
    super();
    this.file = path.join(dataDir, "schedule.json");
    this.manager = manager;
    this.power = power;
    this.now = now;
    this.countdown = null;
    this._countdownTimer = null;
    this._timer = null;
    this._awake = false;

    const loaded = this._load(this.now());
    this.state = loaded.state;
    if (loaded.needsSave) this._save();
    this._lastViewJson = JSON.stringify(this._view(this.now()));

    this.tick();

    if (Number.isFinite(every) && every > 0) {
      this._timer = setInterval(() => this.tick(), Math.min(every, MAX_INTERVAL_MS));
      this._timer.unref?.();
    }
  }

  _load(t) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { state: { ...DEFAULTS, handled: t, run: null }, needsSave: true };
      }
      const start = parseHHMM(raw.start) ? raw.start : DEFAULTS.start;
      const stop = raw.stop === "" || parseHHMM(raw.stop) ? raw.stop : DEFAULTS.stop;
      const repeat = REPEATS.has(raw.repeat) ? raw.repeat : DEFAULTS.repeat;
      const after = AFTERS.has(raw.after) ? raw.after : DEFAULTS.after;
      const handled = Number.isFinite(raw.handled) ? raw.handled : t;
      const run = sanitizeRun(raw.run);
      return { state: { start, stop, repeat, after, handled, run }, needsSave: false };
    } catch {
      return { state: { ...DEFAULTS, handled: t, run: null }, needsSave: true };
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }

  _view(t = this.now()) {
    return {
      start: this.state.start,
      stop: this.state.stop,
      repeat: this.state.repeat,
      after: this.state.after,
      next: nextAt(this.state.start, t),
      running: !!this.state.run,
      until: this.state.run ? this.state.run.until : null,
      countdown: this.countdown ? { ...this.countdown } : null,
    };
  }

  _emitIfChanged(t) {
    const view = this._view(t);
    const json = JSON.stringify(view);
    if (json !== this._lastViewJson) {
      this._lastViewJson = json;
      this.emit("change", view);
    }
    return view;
  }

  _syncAwake() {
    const want = !!this.state.run;
    if (want !== this._awake) {
      this._awake = want;
      this.power?.keepAwake?.(want);
    }
  }

  _startCountdown(t) {
    if (this._countdownTimer) {
      clearTimeout(this._countdownTimer);
      this._countdownTimer = null;
    }
    const action = this.state.after;
    this.countdown = { action, at: t + COUNTDOWN_MS };
    this._countdownTimer = setTimeout(() => {
      this._countdownTimer = null;
      this.countdown = null;
      this._emitIfChanged(this.now());
      if (action === "sleep" || action === "shutdown") this.power?.[action]?.();
    }, COUNTDOWN_MS);
  }

  get() {
    return this._view(this.now());
  }

  set(patch) {
    const t = this.now();
    if (patch && typeof patch === "object") {
      if (parseHHMM(patch.start)) this.state.start = patch.start;
      if (patch.stop === "" || parseHHMM(patch.stop)) this.state.stop = patch.stop;
      if (REPEATS.has(patch.repeat)) this.state.repeat = patch.repeat;
      if (AFTERS.has(patch.after)) this.state.after = patch.after;
    }
    if (this.state.run) {
      this.state.run.until = this.state.stop ? nextAt(this.state.stop, this.state.run.since) : null;
    }
    this.state.handled = t;
    this._save();
    return this._tick(t);
  }

  tick() {
    return this._tick(this.now());
  }

  _tick(t) {
    const before = JSON.stringify(this.state);

    // Close an expired run before checking for a new start so a multi-day jump still opens the latest window.
    if (this.state.run && this.state.run.until !== null && t >= this.state.run.until) {
      this.manager.parkScheduled(this.state.repeat === "daily");
      this.state.run = null;
    }

    const occ = lastAt(this.state.start, t);
    if (occ !== null && occ > this.state.handled) {
      this.state.handled = occ;
      const until = this.state.stop ? nextAt(this.state.stop, occ) : null;
      if (!this.state.run && (until === null || t < until)) {
        this.state.run = { since: occ, until, ids: [] };
      }
    }

    if (this.state.run) {
      const released = this.manager.releaseScheduled() || [];
      if (released.length) {
        const seen = new Set(this.state.run.ids);
        for (const id of released) {
          if (!seen.has(id)) {
            seen.add(id);
            this.state.run.ids.push(id);
          }
        }
      }
      if (!this.state.run.ids.length) {
        this.state.run = null;
      }
    }

    if (this.state.run) {
      const pending = this.manager.pendingScheduled() || [];
      const pendingIds = new Set(pending.map((j) => j.id));
      const anyPending = this.state.run.ids.some((id) => pendingIds.has(id));
      if (!anyPending) {
        const finishedIds = this.state.run.ids;
        this.state.run = null;
        if (this.state.after !== "nothing" && finishedIds.some((id) => this.manager.get(id)?.status === "done")) {
          this._startCountdown(t);
        }
      }
    }

    this._syncAwake();

    if (JSON.stringify(this.state) !== before) {
      this._save();
    }

    return this._emitIfChanged(t);
  }

  cancelCountdown() {
    if (!this.countdown && !this._countdownTimer) return;
    if (this._countdownTimer) {
      clearTimeout(this._countdownTimer);
      this._countdownTimer = null;
    }
    this.countdown = null;
    this._emitIfChanged(this.now());
  }

  close() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._countdownTimer) {
      clearTimeout(this._countdownTimer);
      this._countdownTimer = null;
    }
    this.countdown = null;
  }
}

module.exports = { Scheduler, parseHHMM, lastAt, nextAt };
