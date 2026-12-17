const { test } = require("node:test");
const assert = require("node:assert/strict");
const { applyActivity, mergeSnapshot } = require("../media/transcriptState.js");
const { toChatMessages } = require("../dist/chatActivity.js");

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

test("saved text and reasoning use the same per-type ordinals as streamed events", () => {
  const liveReasoning = applyActivity(undefined, {
    id: "r", append: true, part: { type: "reasoning", ordinal: 0, text: "Thinking" }
  });
  const live = applyActivity(liveReasoning, { id: "r", append: true, part: text("Answer") });
  const saved = toChatMessages([{
    id: "r", type: "assistant", time: { created: 1, completed: 2 },
    content: [
      { type: "reasoning", text: "Thinking" },
      { type: "tool", id: "tool", name: "read", state: { status: "completed", input: {}, content: [] } },
      { type: "text", text: "Answer" },
      { type: "text", text: "More" }
    ]
  }]);
  const parts = mergeSnapshot(new Map([["r", live]]), saved).get("r").parts;
  assert.deepEqual([...parts.keys()], ["reasoning:0", "tool:tool", "text:0", "text:1"]);
  assert.equal(parts.get("text:0").text, "Answer");
  assert.equal(applyActivity({ id: "r", role: "assistant", parts }, {
    id: "r", append: true, part: text(" late")
  }).parts.get("text:0").text, "Answer");
});
