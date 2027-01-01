const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isIncoming, isOutgoing } = require("../media/chatProtocol.js");

test("commands require the fields of their own variant", () => {
  assert.ok(isIncoming({ type: "retry", sessionID: "s1", messageID: "m1" }));
  assert.equal(isIncoming({ type: "retry", sessionID: "s1", text: "not an ID" }), false);
  assert.equal(isIncoming({ type: "stop" }), false);
  assert.ok(isIncoming({ type: "send", text: "Hello", attachmentIDs: ["file-1"] }));
  assert.equal(isIncoming({ type: "send", text: "Hello" }), false);
  assert.ok(isIncoming({ type: "send", text: "Next", attachmentIDs: [], delivery: "steer", sessionID: "s1" }));
  assert.equal(isIncoming({ type: "send", text: "Next", attachmentIDs: [], delivery: "invalid" }), false);
  assert.equal(isIncoming({ type: "cancelInbox", sessionID: "s1" }), false);
  assert.ok(isIncoming({ type: "attachActive", sessionID: "" }));
  assert.equal(isIncoming({ type: "attachDroppedFile", sessionID: "", name: "x.txt", mimeType: "text/plain" }), false);
  assert.ok(isIncoming({ type: "attachDroppedUris", sessionID: "", uris: ["file:///workspace/a.py"] }));
  assert.equal(isIncoming({ type: "attachDroppedUris", sessionID: "", uris: "file:///workspace/a.py" }), false);
  assert.ok(isIncoming({ type: "openFile", path: "src/app.ts", line: 12 }));
  assert.equal(isIncoming({ type: "openFile", path: "../outside.ts", line: "12" }), false);
  assert.ok(isIncoming({ type: "agent", sessionID: "s1", agentName: "plan" }));
  assert.equal(isIncoming({ type: "agent", sessionID: "s1" }), false);
  assert.ok(isIncoming({ type: "rename", sessionID: "s1" }));
  assert.equal(isIncoming({ type: "permission", requestID: "p", decision: "unknown" }), false);
  assert.ok(isIncoming({ type: "permission", requestID: "p", decision: "always", scope: "workspace", sessionID: "s1" }));
  assert.ok(isIncoming({ type: "permission", requestID: "p", decision: "always", scope: "session" }));
  assert.equal(isIncoming({ type: "permission", requestID: "p", decision: "always", scope: "global" }), false);
  assert.equal(isIncoming({ type: "permission", requestID: "p", decision: "once", scope: "session" }), true);
  assert.ok(isIncoming({ type: "formReply", sessionID: "s1", formID: "f1", answer: { name: "Ada", enabled: true, tags: ["a"] } }));
  assert.equal(isIncoming({ type: "formReply", sessionID: "s1", formID: "f1", answer: { tags: [1] } }), false);
  assert.ok(isIncoming({ type: "formCancel", sessionID: "s1", formID: "f1" }));
  assert.ok(isIncoming({ type: "editMessage", sessionID: "s1", messageID: "m1" }));
  assert.equal(isIncoming({ type: "editMessage", sessionID: "s1" }), false);
  assert.ok(isIncoming({ type: "searchSessions", query: "bug" }));
  assert.ok(isIncoming({ type: "saveDraft", text: "Draft" }));
  assert.ok(isIncoming({ type: "saveDraft", text: "Draft", sessionID: "s1" }));
  assert.equal(isIncoming({ type: "saveDraft" }), false);
  assert.equal(isIncoming({ type: "saveDraft", text: 42 }), false);
  assert.equal(isIncoming({ type: "saveDraft", text: "Draft", sessionID: 2 }), false);
  assert.equal(isIncoming({ type: "archive" }), false);
  assert.ok(isIncoming({ type: "unarchive", sessionID: "s1" }));
  assert.equal(isIncoming({ type: "unarchive" }), false);
  assert.ok(isIncoming({ type: "loadMoreSessions" }));
  assert.ok(isIncoming({ type: "archivedSessions" }));
  assert.ok(isIncoming({ type: "archivedSessions", archived: true }));
  assert.ok(isIncoming({ type: "archivedSessions", archived: false }));
  assert.equal(isIncoming({ type: "archivedSessions", archived: "yes" }), false);
  assert.ok(isIncoming({ type: "loadReview", sessionID: "s1" }));
  assert.ok(isIncoming({ type: "loadReview", sessionID: "s1", background: true }));
  assert.equal(isIncoming({ type: "loadReview", sessionID: "s1", background: "yes" }), false);
  assert.equal(isIncoming({ type: "loadReview" }), false);
  assert.ok(isIncoming({ type: "reviewAll", sessionID: "s1", reviewed: true }));
  assert.equal(isIncoming({ type: "reviewAll", sessionID: "s1", reviewed: "yes" }), false);
  assert.ok(isIncoming({ type: "reviewDecision", sessionID: "s1", path: "src/app.ts",
    target: "block", id: "block-1", reviewed: true }));
  assert.equal(isIncoming({ type: "reviewDecision", sessionID: "s1", path: "src/app.ts",
    target: "hunk", id: "block-1", reviewed: true }), false);
  assert.ok(isIncoming({ type: "undoReviewFile", sessionID: "s1", path: "src/app.ts" }));
  assert.ok(isIncoming({ type: "undoReviewBlock", sessionID: "s1", path: "src/app.ts", blockID: "block-1" }));
  assert.equal(isIncoming({ type: "undoReviewBlock", sessionID: "s1", path: "src/app.ts" }), false);
  assert.ok(isIncoming({ type: "restoreReviewFile", sessionID: "s1", path: "src/app.ts" }));
  assert.equal(isIncoming({ type: "restoreReviewFile", sessionID: "s1" }), false);
  assert.equal(isIncoming({ type: "constructor" }), false);
  assert.ok(isIncoming({ type: "service", action: "start" }));
  assert.ok(isIncoming({ type: "service", action: "stop" }));
  assert.equal(isIncoming({ type: "service" }), false);
  assert.equal(isIncoming({ type: "service", action: "restart" }), false);
  assert.ok(isIncoming({ type: "serviceHelp", action: "install" }));
  assert.ok(isIncoming({ type: "serviceHelp", action: "diagnostics" }));
  assert.equal(isIncoming({ type: "serviceHelp", action: "other" }), false);
});

test("snapshots and stream updates validate their nested data", () => {
  const part = { type: "text", ordinal: 0, text: "Hello" };
  const message = { type: "activity", sessionID: "s1", id: "m1", part };
  assert.ok(isOutgoing(message));
  assert.ok(isOutgoing({ type: "agents", agents: [{ name: "plan", label: "Plan", description: "Plan the task" }] }));
  assert.ok(isOutgoing({ type: "inbox", sessionID: "s1", supported: true, items: [{ id: "q", text: "hi", delivery: "queue" }] }));
  assert.ok(isOutgoing({ type: "forms", sessionID: "s1", supported: true, forms: [{ id: "f1", title: "Choose", fields: [
    { key: "choice", type: "string", options: [{ value: "a", label: "A" }], when: [{ key: "yes", op: "eq", value: true }] }
  ] }] }));
  assert.equal(isOutgoing({ type: "forms", sessionID: "s1", supported: true, forms: [{ id: "f1", title: "Choose", fields: [
    { key: "choice", type: "unknown" }
  ] }] }), false);
  assert.equal(isOutgoing({ type: "inbox", sessionID: "s1", supported: true, items: [{ id: "q", text: "hi", delivery: "bad" }] }), false);
  assert.ok(isOutgoing({ type: "settings", reviewBehavior: "automatic" }));
  assert.ok(isOutgoing({ type: "settings", reviewBehavior: "on-demand" }));
  assert.equal(isOutgoing({ type: "settings", reviewBehavior: "manual" }), false);
  assert.equal(isOutgoing({ type: "settings" }), false);
  assert.ok(isOutgoing({ type: "selected", sessionID: "s1", title: "Conversation" }));
  assert.equal(isOutgoing({ type: "selected", sessionID: "s1" }), false);
  assert.ok(isOutgoing({ type: "draft", sessionID: "s1", text: "Draft" }));
  assert.ok(isOutgoing({ type: "draft", sessionID: "s1", text: "Draft", attachments: [{ id: "a1", label: "src/app.ts" }] }));
  assert.equal(isOutgoing({ type: "draft", sessionID: "s1", text: "Draft", attachments: [{ id: "a1" }] }), false);
  assert.equal(isOutgoing({ type: "draft", sessionID: "s1", text: "Draft", attachments: "src/app.ts" }), false);
  assert.equal(isOutgoing({ ...message, part: { ...part, ordinal: "0" } }), false);
  assert.equal(isOutgoing({ type: "messages", sessionID: "s1", messages: [{ role: "assistant", id: "m1" }] }), false);
  const usage = { type: "usage", sessionID: "s1", tokens: 10, cost: 0.01, compacting: false };
  assert.ok(isOutgoing({ ...usage, context: 5, contextLimit: 100 }));
  assert.equal(isOutgoing({ ...usage, tokens: 1.5 }), false);
  assert.equal(isOutgoing({ ...usage, cost: -1 }), false);
  assert.equal(isOutgoing({ type: "sessions", sessions: [], truncated: false, query: 3 }), false);
  assert.ok(isOutgoing({ type: "sessions", sessions: [{ id: "s1", title: "One", attention: true }], truncated: false }));
  assert.equal(isOutgoing({ type: "sessions", sessions: [{ id: "s1", title: "One", attention: "yes" }], truncated: false }), false);
  assert.ok(isOutgoing({ type: "sessionAttention", sessionID: "s1", attention: true }));
  assert.ok(isOutgoing({ type: "sessionAttention", sessionID: "s1", attention: false }));
  assert.equal(isOutgoing({ type: "sessionAttention", sessionID: "s1" }), false);
  assert.ok(isOutgoing({ type: "sessions", sessions: [], truncated: false, archived: true }));
  assert.equal(isOutgoing({ type: "sessions", sessions: [], truncated: false, archived: "yes" }), false);
  assert.ok(isOutgoing({ type: "selected", sessionID: "s1", title: "Conversation", archived: true }));
  assert.equal(isOutgoing({ type: "selected", sessionID: "s1", title: "Conversation", archived: "yes" }), false);
  assert.ok(isOutgoing({ type: "archivedChanged", sessionID: "s1", archived: true }));
  assert.ok(isOutgoing({ type: "archivedChanged", sessionID: "s1", archived: false }));
  assert.equal(isOutgoing({ type: "archivedChanged", sessionID: "s1" }), false);
  assert.equal(isOutgoing({ type: "archivedChanged", archived: true }), false);
  const reviewFile = {
    path: "src/app.ts", status: "modified", additions: 2, deletions: 1, textDiff: true,
    complete: true, reviewed: false, restoreAvailable: false, blocks: []
  };
  assert.ok(isOutgoing({ type: "conversationChanges", sessionID: "s1", files: [reviewFile] }));
  assert.ok(isOutgoing({ type: "conversationChanges", sessionID: "s1",
    files: [{ ...reviewFile, ignored: true, undoable: false }] }));
  assert.equal(isOutgoing({ type: "conversationChanges", sessionID: "s1",
    files: [{ ...reviewFile, ignored: "yes" }] }), false);
  assert.equal(isOutgoing({ type: "conversationChanges", sessionID: "s1",
    files: [{ ...reviewFile, undoable: "no" }] }), false);
  assert.ok(isOutgoing({ type: "responseChanges", sessionID: "s1", messageID: "a1", files: [
    { path: "ignored.log", additions: 1, deletions: 0, textDiff: true, ignored: true }
  ] }));
  assert.equal(isOutgoing({ type: "responseChanges", sessionID: "s1", messageID: "a1", files: [
    { path: "ignored.log", additions: 1, deletions: 0, textDiff: true, ignored: "yes" }
  ] }), false);
  assert.ok(isOutgoing({ type: "conversationChanges", sessionID: "s1", files: [{
    ...reviewFile, blocks: [{ id: "block-1", line: 1, additions: 1, deletions: 1, reviewed: true }]
  }] }));
  assert.equal(isOutgoing({ type: "conversationChanges", sessionID: "s1", files: [{
    ...reviewFile, blocks: [{ id: "block-1", line: 0, additions: 1, deletions: 1, reviewed: true }]
  }] }), false);
  assert.ok(isOutgoing({ type: "reviewActionFinished", sessionID: "s1" }));
  assert.ok(isOutgoing({ type: "reviewLoadFailed", sessionID: "s1", message: "Unavailable" }));
  assert.equal(isOutgoing({ type: "reviewLoadFailed", sessionID: "s1" }), false);
  assert.equal(isOutgoing({ type: "conversationChanges", sessionID: "s1",
    files: [{ ...reviewFile, status: "unknown" }] }), false);
  assert.equal(isOutgoing({ type: "conversationChanges", sessionID: "s1",
    files: [{ ...reviewFile, restoreAvailable: undefined }] }), false);
  for (const state of ["connected", "starting", "stopping", "stopped", "error", "unmanaged"]) {
    assert.ok(isOutgoing({ type: "serviceState", state }), state);
  }
  assert.ok(isOutgoing({ type: "serviceState", state: "error", action: "start", error: "Failed",
    help: ["install", "diagnostics"] }));
  assert.ok(isOutgoing({ type: "serviceState", state: "unmanaged", reason: "Custom endpoint", help: ["diagnostics"] }));
  assert.equal(isOutgoing({ type: "serviceState", state: "unknown" }), false);
  assert.equal(isOutgoing({ type: "serviceState", state: "connected", action: "restart" }), false);
  assert.equal(isOutgoing({ type: "serviceState", state: "connected", help: ["other"] }), false);
  assert.equal(isOutgoing({ type: "serviceState", state: "connected", error: 1 }), false);
  assert.ok(isOutgoing({ type: "serviceNotice" }));
  assert.ok(isOutgoing({ type: "serviceNotice", message: "Notice" }));
  assert.equal(isOutgoing({ type: "serviceNotice", message: 1 }), false);
  assert.ok(isOutgoing({ type: "models", models: [
    { id: "m", key: '["p","m"]', providerID: "p", name: "Model" },
    { id: "m", key: '["p","m","fast"]', providerID: "p", name: "Model", variant: "fast" }
  ] }));
  assert.equal(isOutgoing({ type: "models", models: [
    { id: "m", key: '["p","m"]', providerID: "p", name: "Model", variant: 1 }
  ] }), false);
});
