const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const Module = require("node:module");
const { mkdtemp, mkdir, writeFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");

function loadIgnoredChanges() {
  for (const file of ["codeChanges", "ignoredChanges"]) {
    delete require.cache[require.resolve(`../dist/${file}.js`)];
  }
  const load = Module._load;
  Module._load = function (id, ...args) {
    if (id === "vscode") return { l10n: { t: value => value } };
    return load.call(this, id, ...args);
  };
  try { return require("../dist/ignoredChanges.js"); }
  finally { Module._load = load; }
}

async function createRepo(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-ignored-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

async function writeIgnore(dir, lines) {
  await writeFile(path.join(dir, ".gitignore"), `${lines.join("\n")}\n`);
}

test("ignored snapshots are unavailable outside a Git repository or for a missing directory", async t => {
  const { snapshotIgnoredFiles } = loadIgnoredChanges();
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-no-git-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "notes.txt"), "hi");
  assert.equal(await snapshotIgnoredFiles(dir), undefined);
  assert.equal(await snapshotIgnoredFiles(path.join(dir, "missing")), undefined);
});

test("snapshots ignored files and ignored directories with text content", async t => {
  const { snapshotIgnoredFiles } = loadIgnoredChanges();
  const dir = await createRepo(t);
  await writeIgnore(dir, ["*.log", "cache/", "node_modules/", "*.tmp"]);
  await writeFile(path.join(dir, "debug.log"), "hello\n");
  await mkdir(path.join(dir, "cache"));
  await writeFile(path.join(dir, "cache", "data.txt"), "data");
  await mkdir(path.join(dir, "nested"));
  await writeFile(path.join(dir, "nested", "work.tmp"), "tmp");
  await writeFile(path.join(dir, "tracked.txt"), "visible");
  await mkdir(path.join(dir, "node_modules"));
  await writeFile(path.join(dir, "node_modules", "pkg.js"), "ignored-dir");
  const snapshot = await snapshotIgnoredFiles(dir);
  assert.ok(snapshot instanceof Map);
  assert.deepEqual([...snapshot.keys()].sort(), ["cache/data.txt", "debug.log", "nested/work.tmp"]);
  const state = snapshot.get("debug.log");
  assert.equal(state.text, "hello\n");
  assert.equal(state.size, 6);
  assert.equal(state.hash, createHash("sha256").update("hello\n").digest("hex"));
  assert.equal(snapshot.get("cache/data.txt").text, "data");
});

test("caps ignored files per directory and overall", async t => {
  const { snapshotIgnoredFiles, IGNORED_LIMITS } = loadIgnoredChanges();
  const dir = await createRepo(t);
  await writeIgnore(dir, ["ignored/"]);
  const folder = path.join(dir, "ignored");
  await mkdir(folder);
  for (const name of ["c.txt", "a.txt", "b.txt"]) await writeFile(path.join(folder, name), name);
  const original = { ...IGNORED_LIMITS };
  t.after(() => Object.assign(IGNORED_LIMITS, original));
  IGNORED_LIMITS.maxFilesPerDirectory = 2;
  IGNORED_LIMITS.maxFiles = 200;
  const perDirectory = await snapshotIgnoredFiles(dir);
  assert.deepEqual([...perDirectory.keys()], ["ignored/a.txt", "ignored/b.txt"]);
  IGNORED_LIMITS.maxFilesPerDirectory = 100;
  IGNORED_LIMITS.maxFiles = 1;
  const overall = await snapshotIgnoredFiles(dir);
  assert.equal(overall.size, 1);
});

test("tracks binary, invalid UTF-8 and oversized ignored files without text", async t => {
  const { snapshotIgnoredFiles, IGNORED_LIMITS } = loadIgnoredChanges();
  const dir = await createRepo(t);
  await writeIgnore(dir, ["nul.bin", "bad.txt", "large.txt"]);
  await writeFile(path.join(dir, "nul.bin"), Buffer.from([0, 1, 2]));
  await writeFile(path.join(dir, "bad.txt"), Buffer.from([0xff, 0xfe, 0xfd]));
  await writeFile(path.join(dir, "large.txt"), "0123456789");
  const original = { ...IGNORED_LIMITS };
  t.after(() => Object.assign(IGNORED_LIMITS, original));
  IGNORED_LIMITS.maxFileBytes = 8;
  const snapshot = await snapshotIgnoredFiles(dir);
  for (const file of ["bad.txt", "large.txt", "nul.bin"]) assert.equal(snapshot.get(file).text, undefined);
  assert.equal(snapshot.get("bad.txt").hash,
    createHash("sha256").update(Buffer.from([0xff, 0xfe, 0xfd])).digest("hex"));
  assert.match(snapshot.get("large.txt").hash, /^stat:10:/);
  assert.equal(snapshot.get("large.txt").size, 10);
});

test("lists ignored files when the workspace is an ignored folder of a parent repository", async t => {
  const { snapshotIgnoredFiles } = loadIgnoredChanges();
  const parent = await createRepo(t);
  await writeIgnore(parent, ["ignored-workspace/"]);
  const workspace = path.join(parent, "ignored-workspace");
  await mkdir(path.join(workspace, "sub"), { recursive: true });
  await writeFile(path.join(workspace, "a.log"), "a");
  await writeFile(path.join(workspace, "sub", "b.log"), "b");
  const snapshot = await snapshotIgnoredFiles(workspace);
  assert.ok(snapshot);
  assert.deepEqual([...snapshot.keys()], ["a.log", "sub/b.log"]);
  assert.equal(snapshot.get("sub/b.log").text, "b");
});

test("diffs ignored snapshots and merges continuous turns, keeping external edits non-undoable", () => {
  const {
    cumulativeIgnoredChanges, diffIgnoredSnapshots, turnFileChanges
  } = loadIgnoredChanges();
  const state = (hash, text) => ({
    hash, size: text === undefined ? 3 : Buffer.byteLength(text),
    ...(text === undefined ? {} : { text })
  });
  const snapshot = entries => new Map(Object.entries(entries).map(([file, value]) => [file, state(...value)]));

  assert.deepEqual([...diffIgnoredSnapshots(snapshot({}), snapshot({ "new.log": ["h3", "new\n"] })).keys()], ["new.log"]);
  assert.equal(diffIgnoredSnapshots(snapshot({}), snapshot({ "new.log": ["h3", "new\n"] })).get("new.log").status, "added");
  const removed = diffIgnoredSnapshots(snapshot({ "old.log": ["h0", "old\n"] }), snapshot({}));
  assert.equal(removed.get("old.log").status, "deleted");
  assert.equal(diffIgnoredSnapshots(snapshot({ "same.log": ["h1", "same\n"] }), snapshot({ "same.log": ["h1", "same\n"] })).size, 0);

  const turn1 = {
    changes: diffIgnoredSnapshots(
      snapshot({ "notes.log": ["h1", "one\n"] }),
      snapshot({ "notes.log": ["h2", "two\n"], "temp.log": ["h3", "temp"] })
    )
  };
  const turn2 = {
    changes: diffIgnoredSnapshots(
      snapshot({ "notes.log": ["h2", "two\n"], "temp.log": ["h3", "temp"] }),
      snapshot({ "notes.log": ["h4", "three\n"] })
    )
  };
  const single = turnFileChanges(turn1);
  assert.equal(single.get("notes.log").ignored, true);
  assert.deepEqual(single.get("notes.log").diff.after, ["two\n"]);
  assert.equal(single.get("temp.log").status, "added");
  assert.deepEqual(turnFileChanges(turn2).get("temp.log").diff.before, ["temp"]);

  const merged = cumulativeIgnoredChanges([turn1, turn2]);
  assert.deepEqual([...merged.keys()], ["notes.log"], "An added then deleted file leaves no net change.");
  const change = merged.get("notes.log");
  assert.equal(change.status, "modified");
  assert.deepEqual(change.diff.before, ["one\n"]);
  assert.deepEqual(change.diff.after, ["three\n"]);
  assert.notEqual(change.revertable, false);

  const external = {
    changes: diffIgnoredSnapshots(
      snapshot({ "notes.log": ["external", "external\n"] }),
      snapshot({ "notes.log": ["h6", "final\n"] })
    )
  };
  const broken = cumulativeIgnoredChanges([turn1, external]).get("notes.log");
  assert.equal(broken.status, "modified");
  assert.equal(broken.ignored, true);
  assert.equal(broken.revertable, false);
  assert.deepEqual(broken.diff.before, ["one\n"]);
  assert.deepEqual(broken.diff.after, ["final\n"]);
});

test("binary ignored changes are shown without text and cannot be undone", () => {
  const { turnFileChanges } = loadIgnoredChanges();
  const binary = turnFileChanges({
    changes: new Map([["image.bin", {
      file: "image.bin", status: "added", after: { hash: "abc", size: 3 }
    }]])
  }).get("image.bin");
  assert.equal(binary.ignored, true);
  assert.equal(binary.diff, "non-text");
  assert.equal(binary.revertable, false);
  assert.equal(binary.additions, 0);
  assert.equal(binary.deletions, 0);
});
