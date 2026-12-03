// Property tests for the Chrome extension's cookie rules. background.js runs in a VM with a fake chrome object.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const fc = require("fast-check");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "..", "extension", "background.js"), "utf8");

// Any chrome.* call the script makes at load works and does nothing. cookies.getAll records its query.
function load() {
  const queries = [];
  const stub = () => new Proxy(function () {}, { get: (_, key) => (key === "then" ? undefined : stub()), apply: () => stub() });
  const chrome = new Proxy({}, {
    get: (_, key) => {
      if (key === "runtime") return new Proxy({}, { get: (_, k) => (k === "getManifest" ? () => ({ version: "1.0" }) : stub()) });
      if (key === "cookies") return { getAll: async (q) => (queries.push(q), [{ domain: q.domain || "x", path: "/", name: "a", value: "1" }, { domain: q.domain || "x", path: "/", name: "a", value: "1" }]) };
      return stub();
    },
  });
  const context = vm.createContext({ chrome, fetch: async () => ({}), setTimeout, clearTimeout, URL, console });
  vm.runInContext(SOURCE, context);
  return { pageCookies: context.pageCookies, queries };
}

const SHARED = ["github.io", "vercel.app", "netlify.app", "blogspot.com", "amazonaws.com", "pages.dev"];

// bad50ee: on someone.github.io the extension sent yt-dlp the cookies for all of github.io.
test("a page only gets its own cookies and those of a parent that is a real site", async () => {
  const label = fc.constantFrom("www", "co", "com", "uk", "player", "vimeo", "user", "abc", "shop", "a", "xn--d1a");
  const host = fc.oneof(
    fc.array(label, { minLength: 1, maxLength: 4 }).map((l) => l.join(".")),
    fc.tuple(fc.array(label, { minLength: 1, maxLength: 2 }), fc.constantFrom(...SHARED)).map(([l, s]) => [...l, s].join(".")),
    fc.constantFrom("youtube.com", "m.youtube.com", "youtu.be", "www.youtube-nocookie.com"),
  );
  await fc.assert(fc.asyncProperty(host, fc.constantFrom("https", "http"), async (h, scheme) => {
    const { pageCookies, queries } = load();
    const url = `${scheme}://${h}/watch`;
    const out = await pageCookies(url);
    const bare = new URL(url).hostname.replace(/^www\./, "");
    if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(bare)) {
      assert.equal(queries.length, 0, "YouTube never gets cookies");
      return;
    }
    assert.equal(JSON.stringify(queries[0]), JSON.stringify({ url }));
    for (const q of queries.slice(1)) {
      const labels = q.domain.split(".");
      assert.ok(labels.length >= 2, `asked for all of ${q.domain}`);
      assert.ok(bare.endsWith("." + q.domain), `${q.domain} is not a parent of ${bare}`);
      assert.ok(labels[0].length > 3, `asked for all of ${q.domain}, like co.uk`);
      assert.ok(!SHARED.some((s) => q.domain === s || q.domain.endsWith("." + s)), `asked for shared hosting ${q.domain}`);
    }
    const keys = out.map((c) => `${c.domain}\t${c.path}\t${c.name}`);
    assert.equal(new Set(keys).size, keys.length, "each cookie once");
  }), { numRuns: 500 });
});
