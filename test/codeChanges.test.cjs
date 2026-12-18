const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function loadCodeChanges() {
  const modulePath = require.resolve("../dist/codeChanges.js");
  delete require.cache[modulePath];
  const load = Module._load;
  Module._load = function (id, ...args) {
    if (id === "vscode") return { l10n: { t: value => value } };
    return load.call(this, id, ...args);
  };
  try { return require(modulePath); }
  finally { Module._load = load; }
}

test("conversation snapshot range spans completed changed assistant messages only", () => {
  const { conversationSnapshotRange } = loadCodeChanges();
  const messages = [
    { type: "user", id: "user1" },
    { type: "assistant", id: "incomplete", time: {}, snapshot: { start: "ignore", end: "ignore2" } },
    { type: "assistant", id: "first", time: { completed: 1 }, snapshot: { start: "before1", end: "after1" } },
    { type: "assistant", id: "unchanged", time: { completed: 2 }, snapshot: { start: "same", end: "same", files: [] } },
    { type: "assistant", id: "last", time: { completed: 3 }, snapshot: { start: "before2", end: "after2" } }
  ];

  assert.deepEqual(conversationSnapshotRange(messages), { from: "before1", to: "after2" });
});

test("conversation snapshot range is absent without effective changes", () => {
  const { conversationSnapshotRange } = loadCodeChanges();
  assert.equal(conversationSnapshotRange([]), undefined);
  assert.equal(conversationSnapshotRange([
    { type: "assistant", id: "unchanged", time: { completed: 1 },
      snapshot: { start: "same", end: "same", files: [] } }
  ]), undefined);
});

test("diff completeness distinguishes complete text, truncated, and non-text files", () => {
  const { diffCompleteness } = loadCodeChanges();
  assert.equal(diffCompleteness({ patch: "@@ -1 +1 @@\n-old\n+new\n" }), "complete");
  assert.equal(diffCompleteness({ patch: "@@ -1 +1 @@\n-old\n+new\n", more: true }), "truncated");
  assert.equal(diffCompleteness({ patch: "@@ -1 +1 @@\n-old\n+new\n@@ -8 +8 @@\n-old\n+new\n" }), "truncated");
  assert.equal(diffCompleteness({ patch: "Binary files differ\n" }), "non-text");
});

test("diff blocks have stable unique identifiers and line counts", () => {
  const { diffBlocks } = loadCodeChanges();
  const patch = "@@ -1 +1 @@\n-old\n+new\n@@ -1 +1 @@\n-old\n+new\n";
  const blocks = diffBlocks("src/app.ts", patch);
  assert.equal(blocks.length, 2);
  assert.notEqual(blocks[0].id, blocks[1].id);
  assert.deepEqual(blocks.map(({ additions, deletions }) => ({ additions, deletions })),
    [{ additions: 1, deletions: 1 }, { additions: 1, deletions: 1 }]);
  assert.deepEqual(diffBlocks("src/app.ts", patch), blocks);
  assert.notEqual(diffBlocks("src/other.ts", patch)[0].id, blocks[0].id);
});

test("hunk reversion restores only matching lines and preserves the document line ending", () => {
  const { parseDiffHunks, prepareHunkRevert } = loadCodeChanges();
  const patch = "@@ -1,3 +1,3 @@\n first\n-old\n+new\n last\n";
  const hunk = parseDiffHunks("src/app.ts", patch)[0];
  assert.ok(hunk);
  const current = "first\r\nnew\r\nlast\r\nuntouched\r\n";
  const plan = prepareHunkRevert(current, hunk, "\r\n");
  assert.ok(plan);
  assert.equal(current.slice(0, plan.start) + plan.text + current.slice(plan.end),
    "first\r\nold\r\nlast\r\nuntouched\r\n");
  assert.equal(prepareHunkRevert(current.replace("new", "user edit"), hunk, "\r\n"), undefined);
});

test("patch sides reconstruct complete contents without hunk headers", () => {
  const { patchSides } = loadCodeChanges();
  const patch = [
    "--- a/file.txt",
    "+++ b/file.txt",
    "@@ -1,3 +1,3 @@",
    " keep",
    "-old",
    "+new",
    " last",
    ""
  ].join("\n");
  assert.deepEqual(patchSides(patch), ["keep\nold\nlast\n", "keep\nnew\nlast\n"]);
});

test("patch sides preserve no-final-newline and CRLF markers", () => {
  const { patchSides } = loadCodeChanges();
  const patch = "--- a/file.txt\r\n+++ b/file.txt\r\n@@ -1 +1 @@\r\n-old\r\n\\ No newline at end of file\r\n+new\r\n\\ No newline at end of file\r\n";
  assert.deepEqual(patchSides(patch), ["old", "new"]);
});

test("session diffs request the full file context", async () => {
  const { OpenCodeGateway } = require("../dist/openCodeGateway.js");
  let request;
  const gateway = new OpenCodeGateway({
    session: { diff: async input => { request = input; return []; } }
  }, "/workspace");
  await gateway.sessionDiff("session", "before", "after");
  assert.deepEqual(request, { sessionID: "session", from: "before", to: "after",
    context: Number.MAX_SAFE_INTEGER });
});
