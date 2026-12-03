// Property tests for ZIP extraction. Each property states a rule that an earlier fix made true,
// and fast-check tries hundreds of archives against it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const fc = require("fast-check");
const { directoryOf, entryParts, extract } = require("../src/main/zip");
const { makeZip, tempDir } = require("./helpers");

// The same cleaning the manager gives extract, from cleanName in manager.js.
// eslint-disable-next-line no-control-regex
const clean = (s) => String(s || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");

// Parts of entry names that broke extraction before or could: parent folders, drive letters,
// device names, names that clean to nothing and folders named like the archive.
const part = fc.constantFrom("..", ".", "", " ", "Pack", "pack", "PACK", "docs", "a", "C:", "CON", "nul.txt", "x?y", "...");
const leaf = fc.constantFrom("a.txt", "b.bin", "CON", "Pack", "c", "lpt1.log", "d e.txt");
const sep = fc.constantFrom("/", "\\", "//", "/./");
const entryName = fc.tuple(fc.constantFrom("", "/", "\\", "C:\\", "../"), fc.array(fc.tuple(part, sep), { maxLength: 4 }), leaf)
  .map(([lead, dirs, file]) => lead + dirs.map(([p, s]) => p + s).join("") + file);

// With the identity function too, so the rule holds without the manager cleaning each part.
test("entryParts never gives a part that climbs out, names a device or holds a separator", () => {
  const cleans = fc.constantFrom(clean, (s) => s);
  fc.assert(fc.property(fc.oneof(entryName, fc.string({ unit: "binary", maxLength: 40 })), cleans, (name, clean) => {
    const parts = entryParts(name, clean);
    for (const p of parts) {
      assert.ok(p.length > 0, "empty part");
      assert.ok(p !== "." && p !== "..", `part ${p}`);
      assert.doesNotMatch(p, /[/\\]/);
      assert.doesNotMatch(p, /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i);
    }
    const root = path.resolve("root");
    const at = path.join(root, ...parts);
    assert.ok(at === root || at.startsWith(root + path.sep), `${name} lands at ${at}`);
  }), { numRuns: 2000 });
});

const place = () => ({
  clean,
  unique: (p) => {
    let q = p;
    for (let k = 2; fs.existsSync(q); k++) q = p.replace(/(\.[^.\\/]*)?$/, ` (${k})$1`);
    return q;
  },
  marked: [],
  mark(f) {
    this.marked.push(f);
  },
});

function listAll(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) out.push(path.join(e.parentPath, e.name));
  return out.sort();
}

// fc7f051: a top folder named like the archive was repeated inside the folder made for it.
// Before that, entry names with "..", drive letters or device names had to stay inside the folder.
test("extract puts every entry inside its folder with its bytes, drops a top folder named like the archive, and leaves nothing on failure", async (t) => {
  const work = tempDir(t);
  let run = 0;
  await fc.assert(fc.asyncProperty(
    fc.constantFrom("Pack.zip", "pack.ZIP", "Other.zip"),
    fc.array(fc.record({ name: entryName, data: fc.string({ maxLength: 50 }), method: fc.constantFrom(0, 8) }), { minLength: 1, maxLength: 5 }),
    fc.boolean(),
    async (archive, list, taken) => {
      const dir = path.join(work, String(run++));
      fs.mkdirSync(dir);
      if (taken) fs.mkdirSync(path.join(dir, clean(archive.replace(/\.zip$/i, ""))));
      const { body } = makeZip(list);
      const runFile = path.join(work, `run-${run}.bin`);
      fs.writeFileSync(runFile, body);
      const directory = await directoryOf(async (start, len) => body.subarray(start, start + len), body.length);
      const job = { zip: { archive, entries: directory.entries }, streams: [{ offset: 0, size: body.length, path: runFile }] };
      const before = listAll(dir);
      const p = place();
      let where;
      try {
        where = await extract(job, { dir, signal: new AbortController().signal, place: p });
      } catch {
        assert.deepEqual(listAll(dir), before, "a failed extract leaves the folder as it was");
        return;
      }
      const single = list.length === 1;
      const root = single ? dir : where;
      const names = list.map((e) => entryParts(e.name, clean));
      const top = clean(archive.replace(/\.zip$/i, "")).toLowerCase();
      const nested = names.every((n) => n.length > 1 && n[0].toLowerCase() === top);
      assert.equal(p.marked.length, list.length);
      p.marked.forEach((file, k) => {
        const rel = path.relative(root, file);
        assert.ok(rel && !rel.startsWith("..") && !path.isAbsolute(rel), `${list[k].name} landed at ${file}`);
        assert.equal(fs.readFileSync(file, "utf8"), list[k].data, list[k].name);
        const want = single ? names[k].slice(-1) : nested ? names[k].slice(1) : names[k];
        assert.equal(rel.replace(/ \(\d+\)(\.[^.\\/]*)?$/, "$1"), path.join(...want), list[k].name);
      });
    },
  ), { numRuns: 300 });
});
