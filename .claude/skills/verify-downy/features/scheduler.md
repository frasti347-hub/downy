# Download scheduler

A download can go on the schedule instead of starting. The clock button in the composer turns schedule mode on for the next links, and the confirm window has a Schedule button. Scheduled rows say when they start, for example "Starts today at 09:48 PM", and so does the status header. Settings, Schedule has a start time, Repeat (Every day or Once), an optional stop time, and what to do when the scheduled downloads finish: nothing, Sleep or Shut down. Sleep and Shut down open a small countdown window with 60 seconds and a Cancel button.

## Sub-features

- `sched-composer` adds a pasted link to the schedule with the composer's clock button on.
- `sched-confirm` adds a Chrome handover to the schedule with the confirm window's Schedule button.
- `sched-start` starts the scheduled downloads at the start time, up to Downloads at the same time.
- `sched-stop` pauses them at the stop time and keeps their progress. Every day keeps them scheduled for the next start, Once leaves them paused.
- `sched-restart` picks the run up again after Downy restarts between the start and stop times.
- `sched-countdown` shows the countdown when the scheduled downloads finish. Cancel closes it and nothing happens.
- `sched-power` runs the action when the countdown runs out. In a verify run it only writes a line to `evidence/power.log`.

## How to get to it (user POV)

- Click the clock button left of the send button, then paste a link and press Enter.
- In the confirm window that a Chrome download opens, click Schedule.
- Click the sliders icon at the top right (Settings), then Schedule on the left.

## Driving it with downy-verify

Preconditions:

- Baseline from `README.md`. Every launch sets `DOWNY_FAKE_POWER=<run>/evidence/power.log`, so Sleep and Shut down never act on the machine.
- For `sched-stop` and `sched-restart`, set connections to 1 first (Settings, Speed, minus 7 times) so `slow.bin` runs for about 6 minutes.

- **Composer (`sched-composer`).** Run `$V click '#scheduleBtn'`, then `$V type '#url' "$B/file/slow.bin"` and `$V key Enter`. `#composerHint` reads "Adds to the schedule. Starts at ...". Wait for `document.querySelector("[data-status=scheduled]")?.innerText`, which reads "Starts tomorrow at 02:00 AM" with the default schedule. Take a shot.
- **Set the times.** Open Settings, `$V click '#setNav [data-page=schedule]'`, `$V click '#schStart'`, press ArrowLeft 3 times to reach the hour, then type the time with key presses, for example `0 9 4 8 P` for 21:48. Use a time 2 minutes ahead. For a stop time, `$V click '#schStopOn'`, `$V click '#schStop'` and type it the same way. For Sleep, `$V click '#schAfter'`, `$V key ArrowDown`, `$V key Enter`. `downy.getSchedule()` and `data/schedule.json` hold the new values. Close Settings. The row now reads "Starts today at 09:48 PM".
- **Start (`sched-start`).** `$V wait 'downy.state().then(r => r.data.downloads.find(d => d.status === "downloading") && new Date().toLocaleTimeString())' --timeout 200000` prints a time within 15 s after the start time.
- **Restart (`sched-restart`).** `$V restart` prints READY within a few seconds, the row goes back to downloading, and `$V serverlog slow.bin` shows a Range request that starts past 0.
- **Stop (`sched-stop`).** Wait for `status === "scheduled"` at the stop time. With Every day the row reads "Starts tomorrow at ..." and `downloaded` is above 0. Save it with `$V state --save after-stop`.
- **Countdown (`sched-countdown`).** Cancel the slow row, add `$B/file/small.bin` to the schedule, turn the stop time off and set the start to the next minute. Wait for `downy.getSchedule().then(r => r.data.countdown)`. `$V shot countdown --target countdown` shows "Windows goes to sleep in 0:58". `$V click '#cancel' --target countdown` closes it, `countdown` is null, and `evidence/power.log` does not exist.
- **Confirm window (`sched-confirm`).** `$V api POST api/file '{"url":"'$B'/file/norange.bin","filename":"norange.bin"}'`, wait for `#title` with `--target prompt`, then `$V click '#schedule' --target prompt`. The new row is scheduled.
- **Power (`sched-power`).** Set the start to the next minute and wait for the countdown, then wait about 60 s for `!r.data.countdown`. `evidence/power.log` holds one line, `sleep <time>`.

## Gotchas

- The scheduler checks every 15 s and on every change to the list, so a start can come up to 15 s after the minute.
- The time fields use the Windows 12-hour layout here. Type digits and A or P with `$V key`, since `type` inserts text, which a time field ignores.
- Saving the schedule marks start times that already passed as handled. A start time set to the current minute does not fire until the next day.
- The composer's schedule mode lasts until the window reloads. After `$V restart` the clock button is off again.
- Start with Windows while downloads are scheduled only registers in an installed build, so a verify run never touches the login items.
