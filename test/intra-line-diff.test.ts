import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findIntraLineChanges } from "../src/intraLineDiff.js";
import type { DiffLine } from "../src/types.js";

describe("findIntraLineChanges", () => {
  it("when one class in a class list changes then only that class is a changed range on both lines", () => {
    const removed = buildLine("removed", '<div class="flex gap-2 p-4">');
    const added = buildLine("added", '<div class="flex gap-4 p-4">');

    const changes = findIntraLineChanges([removed, added]);

    assert.deepEqual(changes.get(0), [{ start: 21, end: 22 }]);
    assert.deepEqual(changes.get(1), [{ start: 21, end: 22 }]);
  });

  it("when a word is inserted then only the added line has a changed range", () => {
    const removed = buildLine("removed", "const total = items.length");
    const added = buildLine("added", "const total = visibleItems.length");

    const changes = findIntraLineChanges([removed, added]);

    assert.deepEqual(changes.get(0), [{ start: 14, end: 19 }]);
    assert.deepEqual(changes.get(1), [{ start: 14, end: 26 }]);
  });

  it("when two separate parts change then each part is its own range", () => {
    const removed = buildLine("removed", "call(alpha, shared, beta)");
    const added = buildLine("added", "call(one, shared, two)");

    const changes = findIntraLineChanges([removed, added]);

    assert.deepEqual(changes.get(0), [
      { start: 5, end: 10 },
      { start: 20, end: 24 },
    ]);
  });

  it("when the lines share almost nothing then there are no changed ranges", () => {
    const removed = buildLine("removed", "return fooBar(argumentOne)");
    const added = buildLine("added", 'throw new Error("nope")');

    const changes = findIntraLineChanges([removed, added]);

    assert.equal(changes.size, 0);
  });

  it("when a block has more removed lines than added lines then no line is paired", () => {
    const removedOne = buildLine("removed", "let value = 1");
    const removedTwo = buildLine("removed", "let other = 2");
    const added = buildLine("added", "let value = 3");

    const changes = findIntraLineChanges([removedOne, removedTwo, added]);

    assert.equal(changes.size, 0);
  });

  it("when lines are unchanged context then they have no changed ranges", () => {
    const context = buildLine("unchanged", "let value = 1");

    const changes = findIntraLineChanges([context]);

    assert.equal(changes.size, 0);
  });
});

function buildLine(type: DiffLine["type"], content: string): DiffLine {
  return { type, content, oldLine: null, newLine: null };
}
