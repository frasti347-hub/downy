// The window rebuilds the download list from updates that carry only changed rows. Whatever the list does
// between updates, the window's copy must equal what main has.
const test = require("node:test");
const assert = require("node:assert/strict");
const fc = require("fast-check");
const { ListDelta, sameRow } = require("../src/main/delta");

globalThis.window = {};
require("../src/renderer/delta.js");
const { applyDelta } = globalThis.window;

// Rows shaped like Manager.public, with nested objects that change in place between updates.
const rowArb = (id) => fc.record({
  id: fc.constant(id),
  status: fc.constantFrom("queued", "downloading", "paused", "done", "error"),
  downloaded: fc.nat(1000),
  speed: fc.nat(10),
  error: fc.option(fc.string({ maxLength: 4 })),
  segments: fc.array(fc.record({ s: fc.nat(3), live: fc.boolean() }), { maxLength: 3 }),
  stream: fc.option(fc.record({ role: fc.constantFrom("video", "audio"), index: fc.nat(2) })),
});
const listArb = fc.uniqueArray(fc.constantFrom("a", "b", "c", "d", "e", "f"), { maxLength: 6 })
  .chain((ids) => fc.tuple(...ids.map(rowArb)).map((rows) => rows));

test("the window's copy equals main's list after every update, from any start", () => {
  fc.assert(fc.property(fc.array(listArb, { minLength: 1, maxLength: 8 }), fc.nat(7), (lists, resetAt) => {
    const delta = new ListDelta();
    let byId = new Map();
    lists.forEach((list, k) => {
      // A reload: main sends everything again and the page starts from nothing.
      if (k === resetAt) {
        delta.reset();
        byId = new Map();
      }
      // Main builds fresh row objects for every update, like Manager.list does.
      const fresh = structuredClone(list);
      const msg = structuredClone(delta.next(fresh)); // what crosses IPC
      const got = applyDelta(byId, msg);
      assert.deepEqual(got, fresh);
      assert.equal(byId.size, list.length);
    });
  }), { numRuns: 2000 });
});

test("an unchanged row is not sent again", () => {
  fc.assert(fc.property(listArb, (list) => {
    const delta = new ListDelta();
    delta.next(structuredClone(list));
    assert.deepEqual(delta.next(structuredClone(list)).rows, []);
    for (const d of list) assert.ok(sameRow(d, structuredClone(d)));
  }));
});

test("a window that missed a row asks for the whole list", () => {
  assert.equal(applyDelta(new Map(), { ids: ["a"], rows: [] }), null);
});
