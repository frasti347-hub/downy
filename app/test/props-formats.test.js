// Property tests for reading video info with yt-dlp. Each property states a rule that an earlier fix made true.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");
const fc = require("fast-check");
const { tempDir } = require("./helpers");

// formats.js takes execFile when it loads, so the fake goes in first. It records each yt-dlp call.
const calls = [];
childProcess.execFile = (bin, args, opts, cb) => {
  const jar = args[args.indexOf("--cookies") + 1];
  calls.push({ args, jar: args.includes("--cookies") ? jar : null, jarExisted: args.includes("--cookies") && fs.existsSync(jar) });
  setImmediate(() => cb(null, "{}", ""));
};
const tools = require("../src/main/tools");
tools.find = () => "yt-dlp";
tools.jsRuntimeArgs = () => [];
const { InfoCache, cookieFile, isHttpUrl } = require("../src/main/formats");

// Links as Chrome or a pasted text could give them, including ones that look like options.
const anyUrl = fc.oneof(
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.string({ maxLength: 30 }),
  fc.constantFrom("-o x", "--exec=calc", "file:///C:/x", "javascript:alert(1)", "https://x/ --exec calc", "ftp://x/a"),
);

// dd4cae2: yt-dlp loaded a yt-dlp.conf from the folder it ran in.
// ae762d7: a link starting with "-" was read as an option, and anything but http(s) reached yt-dlp.
// e052a2a: the cookie file is deleted once yt-dlp is done.
test("yt-dlp never loads a config file, reads the link only as a link and only gets http(s) links", async (t) => {
  const cache = new InfoCache(tempDir(t));
  const cookie = fc.record({ name: fc.string({ minLength: 1 }), domain: fc.domain(), value: fc.string() });
  await fc.assert(fc.asyncProperty(anyUrl, fc.array(cookie, { maxLength: 3 }), fc.boolean(), async (url, cookies, flat) => {
    calls.length = 0;
    const run = cache.extract(url, cookies, undefined, flat);
    if (!isHttpUrl(url)) {
      await assert.rejects(run);
      assert.equal(calls.length, 0, "yt-dlp ran for a link that is not http(s)");
      return;
    }
    await run;
    const { args, jar, jarExisted } = calls[0];
    assert.equal(args[0], "--ignore-config");
    assert.deepEqual(args.slice(-2), ["--", url]);
    assert.equal(args.indexOf(url), args.length - 1, "the link shows up once, after --");
    if (cookies.length) {
      assert.ok(jarExisted && path.dirname(jar) === cache.dir);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(fs.existsSync(jar), false, "the cookie file is gone after yt-dlp");
    } else assert.equal(jar, null);
  }), { numRuns: 300 });
});

// 160b60f: the info file was named after the site's video id, so an id with "..\" wrote outside the cache folder.
test("the info file lands in the cache folder whatever id the site gives", async (t) => {
  const root = tempDir(t);
  const dir = path.join(root, "cache");
  const cache = new InfoCache(dir);
  const hostile = fc.oneof(fc.string({ unit: "binary", maxLength: 40 }), fc.constantFrom("..\\..\\x", "../../x", "C:\\x", "CON", "a/b", ""));
  await fc.assert(fc.asyncProperty(fc.webUrl(), hostile, async (url, id) => {
    cache.extract = async () => ({ id, title: "t" });
    const entry = await cache.get(url, { fresh: true });
    assert.equal(path.dirname(entry.file), dir);
    assert.match(path.basename(entry.file), /^[0-9a-f]{32}\.info\.json$/);
    assert.deepEqual(fs.readdirSync(root), ["cache"], "nothing is written next to the cache folder");
  }), { numRuns: 300 });
});

// Cookie values come from any site. A tab or line break in one would add fields or lines to the file yt-dlp reads.
test("the cookie file has one line of seven fields per usable cookie, whatever the cookies hold", () => {
  const text = fc.string({ unit: "binary", maxLength: 20 });
  const cookie = fc.oneof(
    fc.record({ name: text, domain: text, value: text, path: fc.option(text), hostOnly: fc.boolean(), secure: fc.boolean(), expirationDate: fc.option(fc.double({ min: 0, max: 4e9, noNaN: true })) }),
    fc.constantFrom(null, undefined, {}, "junk"),
  );
  fc.assert(fc.property(fc.array(cookie, { maxLength: 6 }), (list) => {
    const lines = cookieFile(list).split("\n");
    assert.equal(lines.pop(), "");
    assert.equal(lines.shift(), "# Netscape HTTP Cookie File");
    assert.equal(lines.length, list.filter((c) => c && c.name && c.domain).length);
    for (const line of lines) assert.equal(line.split("\t").length, 7, JSON.stringify(line));
  }), { numRuns: 1000 });
});
