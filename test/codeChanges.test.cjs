const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function loadCodeChanges(vscode = {}) {
  const modulePath = require.resolve("../dist/codeChanges.js");
  delete require.cache[modulePath];
  const load = Module._load;
  Module._load = function (id, ...args) {
    if (id === "vscode") return { l10n: { t: value => value }, ...vscode };
    return load.call(this, id, ...args);
  };
  try { return require(modulePath); }
  finally { Module._load = load; }
}

const modified = { file: "src/app.ts", status: "modified", additions: 1, deletions: 1,
  patch: "@@ -1 +1 @@\n-old\n+new\n" };

test("one summary per prompt and inclusive first/last user IDs per changed path", async () => {
  const { responseSnapshots, conversationChanges } = loadCodeChanges();
  const messages = [
    { type: "user", id: "msg_first" },
    { type: "assistant", id: "tool1", time: { completed: 1 }, snapshot: { start: "a", end: "b", files: ["src/app.ts"] } },
    { type: "assistant", id: "tool2", time: { completed: 2 }, snapshot: { start: "b", end: "c", files: ["a.js", "b.js"] } },
    { type: "assistant", id: "answer1", time: { completed: 3 }, snapshot: { start: "c", end: "c", files: [] } },
    { type: "idle" },
    { type: "user", id: "msg_second" },
    { type: "assistant", id: "answer2", time: { completed: 4 }, snapshot: { start: "c", end: "d", files: ["src/app.ts"] } },
    { type: "user", id: "msg_pending" },
    { type: "assistant", id: "incomplete", time: {}, snapshot: { start: "d", end: "e", files: ["pending"] } }
  ];
  const snapshots = responseSnapshots(messages);
  assert.deepEqual([...snapshots.keys()], ["answer1", "answer2"]);
  const requests = [];
  const changes = await conversationChanges(snapshots.values(), async (from, to) => {
    requests.push([from, to]);
    return to === "msg_second" ? [modified, { ...modified, file: "local-only.ts" }]
      : [{ ...modified, patch: "@@ -1 +1 @@\n-old\n+intermediate\n" },
        { ...modified, file: "a.js" }, { ...modified, file: "b.js" }];
  });
  assert.deepEqual(requests, [["msg_first", "msg_second"], ["msg_first", "msg_first"]]);
  assert.deepEqual([...changes.keys()], ["src/app.ts", "a.js", "b.js"]);
  assert.deepEqual(changes.get("src/app.ts").diff.after, ["new\n"]);
});

test("unlisted paths use a single turn diff; empty, unchanged and unfinished turns are excluded", async () => {
  const { responseSnapshots, conversationChanges } = loadCodeChanges();
  const snapshots = responseSnapshots([
    { type: "user", id: "msg_empty" },
    { type: "assistant", id: "unchanged", time: { completed: 1 }, snapshot: { start: "x", end: "x", files: [] } },
    { type: "user", id: "msg_unknown" },
    { type: "assistant", id: "answer", time: { completed: 2 }, snapshot: { start: "a", end: "b" } },
    { type: "user", id: "msg_pending" },
    { type: "assistant", id: "tool", time: { completed: 3 }, snapshot: { start: "b", end: "c", files: ["other"] } },
    { type: "assistant", id: "pending", time: {} }
  ]);
  const requests = [];
  const changes = await conversationChanges(snapshots.values(), async (...args) => {
    requests.push(args);
    return [modified];
  });
  assert.deepEqual(requests, [["msg_unknown", "msg_unknown"]]);
  assert.deepEqual([...changes.keys()], ["src/app.ts"]);
});

test("partial, malformed and non-text diffs cannot be opened or reversed as entire files", () => {
  const { parseChange } = loadCodeChanges();
  assert.equal(parseChange({ ...modified, more: true }).diff, "truncated");
  for (const patch of [
    "@@ -17 +17 @@\n-old\n+new\n",
    "@@ -1,2 +1,2 @@\n-old\n+new\n",
    "@@ -1 +1 @@\n-old\n+new\n@@ -8 +8 @@\n-old\n+new\n"
  ]) assert.equal(parseChange({ ...modified, patch }).diff, "truncated");
  assert.equal(parseChange({ ...modified, additions: 2 }).diff, "truncated");
  assert.equal(parseChange({ ...modified, status: "added" }).diff, "truncated");
  assert.equal(parseChange({ ...modified, patch: "" }).diff, "non-text");
  assert.equal(parseChange({ ...modified, patch: "Binary files differ\n" }).diff, "non-text");
});

test("full-context edits separated by unchanged lines are independently reviewable and reversible", () => {
  const { parseChange, prepareRevert } = loadCodeChanges();
  const file = { ...modified, additions: 2, deletions: 2,
    patch: "@@ -1,5 +1,5 @@\n first\n-old\n+new\n middle\n-old\n+new\n last\n" };
  const { diff } = parseChange(file);
  const { blocks } = diff;
  assert.equal(blocks.length, 2);
  assert.notEqual(blocks[0].id, blocks[1].id);
  assert.deepEqual(blocks.map(({ additions, deletions }) => ({ additions, deletions })),
    [{ additions: 1, deletions: 1 }, { additions: 1, deletions: 1 }]);
  assert.deepEqual(parseChange(file).diff.blocks, blocks);
  assert.notEqual(parseChange({ ...file, file: "src/other.ts" }).diff.blocks[0].id, blocks[0].id);
  const current = "extra\r\nfirst\r\nuser edit\r\nmiddle\r\nnew\r\nlast\r\n";
  assert.equal(prepareRevert(current, diff, "\r\n"), undefined);
  assert.equal(prepareRevert(current, diff, "\r\n", blocks[0]), undefined);
  const plan = prepareRevert(current, diff, "\r\n", blocks[1]);
  assert.ok(plan);
  assert.equal(current.slice(0, plan.start) + plan.text + current.slice(plan.end),
    "extra\r\nfirst\r\nuser edit\r\nmiddle\r\nold\r\nlast\r\n");
});

test("a pure deletion needs unambiguous surrounding lines and cannot be applied twice", () => {
  const { parseChange, prepareRevert } = loadCodeChanges();
  const { diff } = parseChange({ ...modified, additions: 0, patch: "@@ -1,3 +1,2 @@\n a\n-removed\n b\n" });
  const revert = current => prepareRevert(current, diff, "\n", diff.blocks[0]);
  assert.deepEqual(revert("a\nb\n"), { start: 2, end: 2, text: "removed\n" });
  assert.equal(revert("a\nremoved\nb\n"), undefined);
  assert.equal(revert("a\nuser edit\n"), undefined);
  assert.equal(revert("a\nb\na\nb\n"), undefined);
});

test("the full sides include every line and preserve literal +++/--- content, CRLF and no final newline", () => {
  const { parseChange } = loadCodeChanges();
  const rows = Array.from({ length: 4000 }, (_, index) => `row ${index + 1}\r\n`);
  const lines = rows.map(line => ` ${line}`);
  lines[1999] = "---old\r\n+++new\r\n";
  lines[3999] = " last\n\\ No newline at end of file\n";
  const patch = `--- a/file.txt\n+++ b/file.txt\n@@ -1,4000 +1,4000 @@\n${lines.join("")}`;
  const { diff } = parseChange({ ...modified, patch });
  rows[1999] = "--old\r\n";
  rows[3999] = "last";
  assert.deepEqual(diff.before, rows);
  rows[1999] = "++new\r\n";
  assert.deepEqual(diff.after, rows);
});

test("when the multi-file command fails, all complete diffs open in separate tabs", async t => {
  const opened = [];
  const documents = new Map();
  const { ChangeDiff, parseChange } = loadCodeChanges({
    Uri: { from: ({ path }) => path },
    workspace: { openTextDocument: async uri => documents.set(uri, provider.provideTextDocumentContent(uri)) },
    commands: { executeCommand: async (command, left, right, title, options) => {
      if (command === "vscode.changes") throw new Error("Command not found");
      opened.push([command, documents.get(left), documents.get(right), options.preview]);
    } }
  });
  const warning = t.mock.method(console, "warn", () => {});
  const provider = new ChangeDiff();
  await provider.openAll([
    parseChange(modified),
    parseChange({ ...modified, file: "image.bin", patch: "" }),
    parseChange({ ...modified, file: "cut.ts", more: true }),
    parseChange({ file: "added", status: "added", additions: 1, deletions: 0,
      patch: "@@ -0,0 +1 @@\n+new file\n\\ No newline at end of file\n" }),
    parseChange({ file: "gone", status: "deleted", additions: 0, deletions: 1, patch: "@@ -1 +0,0 @@\n-gone\n" })
  ]);
  assert.equal(warning.mock.callCount(), 1);
  assert.deepEqual(opened, [
    ["vscode.diff", "old\n", "new\n", false],
    ["vscode.diff", "", "new file", false],
    ["vscode.diff", "gone\n", "", false]
  ]);
});

test("session diffs request the full file context", async () => {
  const { OpenCodeGateway } = require("../dist/openCodeGateway.js");
  let request;
  const gateway = new OpenCodeGateway({
    session: { diff: async input => { request = input; return []; } }
  }, "/workspace");
  await gateway.sessionDiff("session", "msg_1", "msg_2");
  assert.deepEqual(request, { sessionID: "session", from: "msg_1", to: "msg_2",
    context: 1_000_000 });
});
