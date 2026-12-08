const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { testVar } = require("./dev");

const SLEEP_CMD =
  "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)";

function realPower({ quit } = {}) {
  let blockerId = null;

  function recordFake(action) {
    const file = testVar("DOWNY_FAKE_POWER");
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${action} ${new Date().toISOString()}\n`);
    return true;
  }

  return {
    sleep() {
      if (recordFake("sleep")) return;
      // rundll32 SetSuspendState hibernates when hibernation is enabled; Forms.SetSuspendState requests S3/modern sleep.
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", SLEEP_CMD],
        { windowsHide: true },
        () => {},
      );
    },

    shutdown() {
      if (recordFake("shutdown")) return;
      execFile("shutdown", ["/s", "/t", "0"], { windowsHide: true }, () => {
        if (typeof quit === "function") quit();
      });
    },

    keepAwake(on) {
      if (!on && blockerId === null) return;
      const { powerSaveBlocker } = require("electron");
      if (!powerSaveBlocker) return;
      if (on) {
        if (blockerId === null) blockerId = powerSaveBlocker.start("prevent-app-suspension");
      } else {
        if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
        blockerId = null;
      }
    },
  };
}

module.exports = { realPower };
