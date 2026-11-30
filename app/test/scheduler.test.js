const fs = require("fs");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { Scheduler, lastAt, nextAt } = require("../src/main/scheduler");
const { realPower } = require("../src/main/power");
const { tempDir } = require("./helpers");

function localMs(year, month, day, hour = 0, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function fakeManager(initial = []) {
  const jobs = new Map(initial.map((j) => [j.id, { ...j }]));
  const calls = { release: 0, park: [] };
  return {
    jobs,
    calls,
    add(job) {
      jobs.set(job.id, { ...job });
    },
    get(id) {
      return jobs.get(id);
    },
    releaseScheduled() {
      calls.release++;
      const ids = [];
      for (const j of jobs.values()) {
        if (j.status === "scheduled" && j.onSchedule) {
          j.status = "queued";
          ids.push(j.id);
        }
      }
      return ids;
    },
    parkScheduled(keep) {
      calls.park.push(keep);
      for (const j of jobs.values()) {
        if (j.onSchedule && (j.status === "queued" || j.status === "downloading")) {
          if (keep) {
            j.status = "scheduled";
          } else {
            j.status = "paused";
            delete j.onSchedule;
          }
        }
      }
    },
    pendingScheduled() {
      return [...jobs.values()].filter((j) => j.onSchedule);
    },
  };
}

function fakePower() {
  const calls = { sleep: 0, shutdown: 0, awake: [] };
  return {
    calls,
    sleep() {
      calls.sleep++;
    },
    shutdown() {
      calls.shutdown++;
    },
    keepAwake(on) {
      calls.awake.push(on);
    },
  };
}

function finishJob(manager, id, status = "done") {
  const j = manager.get(id);
  j.status = status;
  delete j.onSchedule;
}

test("lastAt and nextAt resolve local occurrences before and after now", () => {
  const at0130 = localMs(2026, 11, 30, 1, 30);
  const at0200 = localMs(2026, 11, 30, 2, 0);
  const prev0200 = localMs(2026, 11, 29, 2, 0);
  const next0200 = localMs(2026, 12, 1, 2, 0);

  assert.equal(lastAt("02:00", at0130), prev0200);
  assert.equal(nextAt("02:00", at0130), at0200);
  assert.equal(lastAt("02:00", at0200), at0200);
  assert.equal(nextAt("02:00", at0200), next0200);
});

test("missing or broken schedule.json initializes defaults with handled at now", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "schedule.json"), "{broken json");
  const now = localMs(2026, 11, 30, 3, 0);
  const s = new Scheduler({ dataDir: dir, manager: fakeManager(), power: fakePower(), now: () => now, every: 1e9 });
  t.after(() => s.close());

  const view = s.get();
  assert.equal(view.start, "02:00");
  assert.equal(view.stop, "");
  assert.equal(view.repeat, "daily");
  assert.equal(view.after, "nothing");
  assert.equal(view.running, false);
  assert.equal(view.until, null);
  assert.equal(view.countdown, null);

  const saved = JSON.parse(fs.readFileSync(path.join(dir, "schedule.json"), "utf8"));
  assert.equal(saved.handled, now);
  assert.equal(saved.run, null);
});

test("set validates fields, ignores bad values and unknown keys, and never fires a past start", (t) => {
  const dir = tempDir(t);
  const now = localMs(2026, 11, 30, 3, 0);
  const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const s = new Scheduler({ dataDir: dir, manager, power: fakePower(), now: () => now, every: 1e9 });
  t.after(() => s.close());

  const view = s.set({
    start: "01:00",
    stop: "05:00",
    repeat: "once",
    after: "sleep",
    extra: "ignored",
  });
  assert.equal(view.start, "01:00");
  assert.equal(view.stop, "05:00");
  assert.equal(view.repeat, "once");
  assert.equal(view.after, "sleep");
  assert.equal(view.running, false);
  assert.equal(manager.get("j1").status, "scheduled", "editing schedule must not fire past start");

  const afterBad = s.set({ start: "24:00", stop: "bad", repeat: "hourly", after: "reboot" });
  assert.equal(afterBad.start, "01:00");
  assert.equal(afterBad.stop, "05:00");
  assert.equal(afterBad.repeat, "once");
  assert.equal(afterBad.after, "sleep");

  const edgeTimes = s.set({ start: "00:00", stop: "23:59" });
  assert.equal(edgeTimes.start, "00:00");
  assert.equal(edgeTimes.stop, "23:59");
});

test("nothing happens before start time, and start time fires release and keepAwake", (t) => {
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 59);
  const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  const changes = [];
  s.on("change", (v) => changes.push(v));

  s.tick();
  assert.equal(s.get().running, false);
  assert.equal(manager.get("j1").status, "scheduled");
  assert.deepEqual(power.calls.awake, []);
  assert.equal(changes.length, 0);

  now = localMs(2026, 11, 30, 2, 0);
  s.tick();
  assert.equal(s.get().running, true);
  assert.equal(manager.get("j1").status, "queued");
  assert.deepEqual(power.calls.awake, [true]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].running, true);

  finishJob(manager, "j1", "done");
  s.tick();
  assert.equal(s.get().running, false);
  assert.deepEqual(power.calls.awake, [true, false]);
});

test("start with no scheduled jobs opens no run", (t) => {
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 59);
  const manager = fakeManager([]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  now = localMs(2026, 11, 30, 2, 0);
  s.tick();
  assert.equal(s.get().running, false);
  assert.deepEqual(power.calls.awake, []);
});

test("stop time parks with keep=true for daily and keep=false for once", (t) => {
  for (const [repeat, expectedKeep, expectedStatus, expectedOnSchedule] of [
    ["daily", true, "scheduled", true],
    ["once", false, "paused", undefined],
  ]) {
    const dir = tempDir(t);
    let now = localMs(2026, 11, 30, 1, 0);
    const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
    const power = fakePower();
    const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
    t.after(() => s.close());

    s.set({ start: "02:00", stop: "04:00", repeat, after: "sleep" });

    now = localMs(2026, 11, 30, 2, 0);
    s.tick();
    assert.equal(s.get().running, true);
    assert.equal(s.get().until, localMs(2026, 11, 30, 4, 0));

    now = localMs(2026, 11, 30, 4, 0);
    s.tick();
    assert.equal(s.get().running, false);
    assert.equal(s.get().countdown, null);
    assert.deepEqual(manager.calls.park, [expectedKeep]);
    assert.equal(manager.get("j1").status, expectedStatus);
    assert.equal(manager.get("j1").onSchedule, expectedOnSchedule);
    assert.deepEqual(power.calls.awake, [true, false]);
    assert.equal(power.calls.sleep, 0);
  }
});

test("stop time falls on the next day when stop < start", (t) => {
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 22, 0);
  const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  s.set({ start: "23:00", stop: "06:00", repeat: "daily" });

  now = localMs(2026, 11, 30, 23, 0);
  s.tick();
  assert.equal(s.get().running, true);
  assert.equal(s.get().until, localMs(2026, 12, 1, 6, 0));

  now = localMs(2026, 12, 1, 5, 59);
  s.tick();
  assert.equal(s.get().running, true);

  now = localMs(2026, 12, 1, 6, 0);
  s.tick();
  assert.equal(s.get().running, false);
  assert.deepEqual(manager.calls.park, [true]);
});

test("finish with after sleep counts down and calls power.sleep once after 60 s", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  s.set({ start: "02:00", after: "sleep" });

  now = localMs(2026, 11, 30, 2, 0);
  s.tick();
  assert.equal(s.get().running, true);

  now = localMs(2026, 11, 30, 2, 5);
  finishJob(manager, "j1", "done");
  s.tick();

  assert.equal(s.get().running, false);
  assert.deepEqual(s.get().countdown, { action: "sleep", at: now + 60_000 });
  assert.deepEqual(power.calls.awake, [true, false]);
  assert.equal(power.calls.sleep, 0);

  t.mock.timers.tick(59_999);
  assert.equal(power.calls.sleep, 0);

  t.mock.timers.tick(1);
  assert.equal(power.calls.sleep, 1);
  assert.equal(s.get().countdown, null);
});

test("cancelCountdown stops the pending power action", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  s.set({ start: "02:00", after: "shutdown" });

  now = localMs(2026, 11, 30, 2, 0);
  s.tick();
  finishJob(manager, "j1", "done");
  s.tick();
  assert.equal(s.get().countdown.action, "shutdown");

  s.cancelCountdown();
  assert.equal(s.get().countdown, null);

  t.mock.timers.tick(60_000);
  assert.equal(power.calls.shutdown, 0);
});

test("finish when no released job is done runs no action", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const manager = fakeManager([
    { id: "j1", status: "scheduled", onSchedule: true },
    { id: "j2", status: "scheduled", onSchedule: true },
  ]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  s.set({ start: "02:00", after: "sleep" });
  now = localMs(2026, 11, 30, 2, 0);
  s.tick();

  finishJob(manager, "j1", "error");
  finishJob(manager, "j2", "cancelled");
  s.tick();

  assert.equal(s.get().running, false);
  assert.equal(s.get().countdown, null);
  t.mock.timers.tick(60_000);
  assert.equal(power.calls.sleep, 0);
});

test("after nothing runs no action even when jobs finish done", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const manager = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power = fakePower();
  const s = new Scheduler({ dataDir: dir, manager, power, now: () => now, every: 1e9 });
  t.after(() => s.close());

  s.set({ start: "02:00", after: "nothing" });
  now = localMs(2026, 11, 30, 2, 0);
  s.tick();

  finishJob(manager, "j1", "done");
  s.tick();

  assert.equal(s.get().countdown, null);
  t.mock.timers.tick(60_000);
  assert.equal(power.calls.sleep, 0);
  assert.equal(power.calls.shutdown, 0);
});

test("missed start inside the window fires at once on restart", (t) => {
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const s1 = new Scheduler({ dataDir: dir, manager: fakeManager(), power: fakePower(), now: () => now, every: 1e9 });
  s1.set({ start: "02:00", stop: "06:00" });
  s1.close();

  now = localMs(2026, 11, 30, 3, 30);
  const manager2 = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power2 = fakePower();
  const s2 = new Scheduler({ dataDir: dir, manager: manager2, power: power2, now: () => now, every: 1e9 });
  t.after(() => s2.close());

  assert.equal(s2.get().running, true);
  assert.equal(manager2.get("j1").status, "queued");
  assert.deepEqual(power2.calls.awake, [true]);
});

test("missed start after the stop time does not fire and waits for the next day", (t) => {
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const s1 = new Scheduler({ dataDir: dir, manager: fakeManager(), power: fakePower(), now: () => now, every: 1e9 });
  s1.set({ start: "02:00", stop: "06:00" });
  s1.close();

  now = localMs(2026, 11, 30, 7, 0);
  const manager2 = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const power2 = fakePower();
  const s2 = new Scheduler({ dataDir: dir, manager: manager2, power: power2, now: () => now, every: 1e9 });
  t.after(() => s2.close());

  assert.equal(s2.get().running, false);
  assert.equal(manager2.get("j1").status, "scheduled");
  assert.equal(s2.get().next, localMs(2026, 12, 1, 2, 0));

  now = localMs(2026, 12, 1, 2, 0);
  s2.tick();
  assert.equal(s2.get().running, true);
  assert.equal(manager2.get("j1").status, "queued");
});

test("schedule.json survives restart including an open run, which keeps releasing", (t) => {
  const dir = tempDir(t);
  let now = localMs(2026, 11, 30, 1, 0);
  const manager1 = fakeManager([{ id: "j1", status: "scheduled", onSchedule: true }]);
  const s1 = new Scheduler({ dataDir: dir, manager: manager1, power: fakePower(), now: () => now, every: 1e9 });
  s1.set({ start: "02:00", stop: "06:00", repeat: "daily", after: "sleep" });

  now = localMs(2026, 11, 30, 2, 0);
  s1.tick();
  assert.equal(s1.get().running, true);
  s1.close();

  // Simulate Downy restart: manager.load() restores interrupted scheduled jobs back to "scheduled".
  now = localMs(2026, 11, 30, 2, 30);
  const manager2 = fakeManager([
    { id: "j1", status: "scheduled", onSchedule: true },
    { id: "j2", status: "scheduled", onSchedule: true },
  ]);
  const power2 = fakePower();
  const s2 = new Scheduler({ dataDir: dir, manager: manager2, power: power2, now: () => now, every: 1e9 });
  t.after(() => s2.close());

  const view = s2.get();
  assert.equal(view.start, "02:00");
  assert.equal(view.stop, "06:00");
  assert.equal(view.repeat, "daily");
  assert.equal(view.after, "sleep");
  assert.equal(view.running, true);
  assert.equal(view.until, localMs(2026, 11, 30, 6, 0));
  assert.equal(manager2.get("j1").status, "queued");
  assert.equal(manager2.get("j2").status, "queued");
  assert.deepEqual(power2.calls.awake, [true]);
});

test("realPower records fake sleep and shutdown when DOWNY_FAKE_POWER is set", (t) => {
  const dir = tempDir(t);
  const logFile = path.join(dir, "power.log");
  const prev = process.env.DOWNY_FAKE_POWER;
  process.env.DOWNY_FAKE_POWER = logFile;
  t.after(() => {
    if (prev === undefined) delete process.env.DOWNY_FAKE_POWER;
    else process.env.DOWNY_FAKE_POWER = prev;
  });

  let quitCalls = 0;
  const power = realPower({ quit: () => quitCalls++ });
  power.sleep();
  power.shutdown();

  const lines = fs.readFileSync(logFile, "utf8").trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^sleep \d{4}-\d{2}-\d{2}T/);
  assert.match(lines[1], /^shutdown \d{4}-\d{2}-\d{2}T/);
  assert.equal(quitCalls, 0);
});
