const { test } = require("node:test");
const assert = require("node:assert/strict");
const { applyActivity, mergeSnapshot } = require("../media/transcriptState.js");

const text = (value, complete = false) => ({ type: "text", ordinal: 0, text: value, complete });

test("a stale snapshot preserves streamed text until the saved part is complete", () => {
  const prompt = { id: "p", role: "user", text: "Hello" };
  const delta = { id: "r", append: true, part: text(" world") };
  const incomplete = { id: "r", role: "assistant", parts: [text("Hello")] };
  const initial = mergeSnapshot(new Map(), [prompt, incomplete]);
  const live = applyActivity(initial.get("r"), delta);
  const streamed = new Map(initial).set("r", live);
  const stale = mergeSnapshot(streamed, [prompt, incomplete]);
  assert.equal(stale.get("r").parts.get("text:0").text, "Hello world");
  assert.equal(initial.get("r").parts.get("text:0").text, "Hello");
  const saved = mergeSnapshot(stale, [prompt, { ...incomplete, parts: [text("Hello world!", true)] }]);
  assert.equal(applyActivity(saved.get("r"), delta).parts.get("text:0").text, "Hello world!");
});

test("an unsaved partial answer stays between the corresponding turns", () => {
  const first = { id: "first", role: "user", text: "First prompt" };
  const second = { id: "second", role: "user", text: "Second prompt" };
  const interrupted = applyActivity(undefined, { id: "partial", part: text("Interrupted") });
  const previous = new Map([["first", first], ["partial", interrupted]]);
  assert.deepEqual([...mergeSnapshot(previous, [first, second]).keys()], ["first", "partial", "second"]);
});
