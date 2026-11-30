const test = require("node:test");
const assert = require("node:assert/strict");

globalThis.window = {};
require("../src/renderer/search.js");
const { parseQuery, siteOf, findTerms, matchFields } = globalThis.window;

test("parseQuery lowercases, splits whitespace, and drops empty and duplicate terms", () => {
  assert.deepEqual(parseQuery(""), []);
  assert.deepEqual(parseQuery("   \t\n  "), []);
  assert.deepEqual(parseQuery("  YouTube   1080P\tmusic  youtube  "), ["youtube", "1080p", "music"]);
});

test("siteOf strips leading www, keeps subdomains, drops port, and handles invalid URLs", () => {
  assert.equal(siteOf("https://www.youtube.com/watch?v=x"), "youtube.com");
  assert.equal(siteOf("https://WWW.Example.com/file.zip"), "example.com");
  assert.equal(siteOf("https://m.youtube.com/watch?v=x"), "m.youtube.com");
  assert.equal(siteOf("https://www.cdn.example.com:8443/a.mp4"), "cdn.example.com");
  assert.equal(siteOf("https://files.example.org:9000/archive.zip"), "files.example.org");
  assert.equal(siteOf(""), "");
  assert.equal(siteOf("not a url"), "");
  assert.equal(siteOf("file:///C:/Downloads/video.mp4"), "");
});

test("findTerms finds all case-insensitive occurrences and merges overlapping or touching ranges", () => {
  assert.deepEqual(findTerms("hello world", []), []);
  assert.deepEqual(findTerms("Cat and catalog", ["cat"]), [[0, 3], [8, 11]]);
  assert.deepEqual(findTerms("abc", ["ab", "bc"]), [[0, 3]]);
  assert.deepEqual(findTerms("abcd", ["ab", "cd"]), [[0, 4]]);
  assert.deepEqual(findTerms("aaaa", ["aa"]), [[0, 4]]);
  assert.deepEqual(findTerms("hello world", ["xyz"]), []);
  assert.deepEqual(findTerms("\u0130stanbul", ["stan"]), []);
});

test("matchFields requires every term across any field", () => {
  const fields = ["My Cool Video", "cool_video.mp4", "youtube.com", "YouTube / 1080p", "YouTube 1080p"];
  assert.equal(matchFields(fields, []), true);
  assert.equal(matchFields(fields, ["cool", "youtube", "1080p", ".mp4"]), true);
  assert.equal(matchFields(fields, ["cool", "missing"]), false);
  assert.equal(matchFields([], ["cool"]), false);
});
