// Downy's testing variables. A "source" variable is ignored in an installed build, so
// another program can't point Downy at other data or run scripts in its windows.
// A new variable must be listed here, which forces that choice.
const WHERE = {
  DOWNY_PORT: "anywhere",
  DOWNY_UPDATE_URL: "anywhere", // the updater only runs in an installed build
  DOWNY_USER_DATA: "source",
  DOWNY_WINDOW_SIZE: "source",
  DOWNY_SCREENSHOT: "source",
  DOWNY_SCREENSHOT_EVERY: "source",
  DOWNY_EVAL: "source",
  DOWNY_PROMPT_EVAL: "source",
  DOWNY_FAKE_POWER: "source",
};

function testVar(name) {
  const where = WHERE[name];
  if (!where) throw new Error(`${name} is not listed in src/main/dev.js`);
  // In plain Node, requiring the Electron package can download the runtime.
  if (where === "source" && process.versions.electron && require("electron").app?.isPackaged) return undefined;
  return process.env[name] || undefined;
}

module.exports = { testVar };
