const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isIncoming, isOutgoing } = require("../media/chatProtocol.js");

test("commands require the fields of their own variant", () => {
  assert.ok(isIncoming({ type: "retry", sessionID: "s1", messageID: "m1" }));
  assert.equal(isIncoming({ type: "retry", sessionID: "s1", text: "not an ID" }), false);
  assert.equal(isIncoming({ type: "stop" }), false);
  assert.equal(isIncoming({ type: "permission", requestID: "p", decision: "unknown" }), false);
  assert.equal(isIncoming({ type: "constructor" }), false);
});

test("snapshots and stream updates validate their nested data", () => {
  const part = { type: "text", ordinal: 0, text: "Hello" };
  const message = { type: "activity", sessionID: "s1", id: "m1", part };
  assert.ok(isOutgoing(message));
  assert.equal(isOutgoing({ ...message, part: { ...part, ordinal: "0" } }), false);
  assert.equal(isOutgoing({ type: "messages", sessionID: "s1", messages: [{ role: "assistant", id: "m1" }] }), false);
});
