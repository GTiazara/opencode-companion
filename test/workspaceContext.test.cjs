const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { mkdtemp, mkdir, writeFile, rm, symlink } = require("node:fs/promises");
const { tmpdir } = require("node:os");

function loadWorkspaceContext(vscode) {
  const modulePath = require.resolve("../dist/workspaceContext.js");
  delete require.cache[modulePath];
  const load = Module._load;
  Module._load = function (id, ...args) {
    return id === "vscode" ? vscode : load.call(this, id, ...args);
  };
  try { return require(modulePath); }
  finally { Module._load = load; }
}

function uri(filePath) {
  return { scheme: "file", fsPath: filePath, toString: () => `file://${filePath}` };
}

test("workspace file references reject traversal and normalize safe paths", () => {
  const { resolveWorkspaceFile } = loadWorkspaceContext({ Uri: { file: uri } });
  assert.equal(resolveWorkspaceFile("/workspace", "../secret.txt"), undefined);
  assert.equal(resolveWorkspaceFile("/workspace", "src/../secret.txt"), undefined);
  assert.equal(resolveWorkspaceFile("/workspace", "/etc/passwd"), undefined);
  const file = resolveWorkspaceFile("/workspace", "src/app.ts");
  assert.equal(file.path, "src/app.ts");
  assert.equal(file.uri.fsPath, path.resolve("/workspace/src/app.ts"));
});

test("Explorer drops accept only files confined to the selected workspace", async () => {
  const { resolveExplorerFiles } = loadWorkspaceContext({ Uri: { file: uri }, l10n: { t: value => value } });
  const root = await mkdtemp(path.join(tmpdir(), "opencode-explorer-drop-"));
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  try {
    await Promise.all([mkdir(workspace), mkdir(outside)]);
    const file = path.join(workspace, "note #1.txt");
    const privateFile = path.join(outside, "private.txt");
    await Promise.all([writeFile(file, "note"), writeFile(privateFile, "private")]);
    await symlink(outside, path.join(workspace, "linked"), "junction");

    assert.equal((await resolveExplorerFiles(workspace, [uri(file)], 4))[0].path, "note #1.txt");
    await assert.rejects(resolveExplorerFiles(workspace, [uri(file)], 3), /no larger than/);
    await assert.rejects(resolveExplorerFiles(workspace, [uri(privateFile)], 10), /selected workspace/);
    await assert.rejects(resolveExplorerFiles(workspace, [uri(path.join(workspace, "linked", "private.txt"))], 10), /selected workspace/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace file search uses a bounded escaped query and returns relative paths", async () => {
  let search;
  const vscode = {
    Uri: { file: uri },
    RelativePattern: class {
      constructor(base, pattern) { this.base = base; this.pattern = pattern; }
    },
    workspace: {
      findFiles: async (...args) => {
        search = args;
        return [uri("/workspace/src/a[1].ts"), uri("/workspace/../outside.ts")];
      }
    }
  };
  const { searchWorkspaceFiles } = loadWorkspaceContext(vscode);
  assert.deepEqual(await searchWorkspaceFiles("/workspace", "a[1]"), ["src/a[1].ts"]);
  assert.equal(search[0].pattern, "**/*a\\[1\\]*");
  assert.equal(search[1], "{**/.git/**,**/node_modules/**}");
  assert.equal(search[2], 50);
  assert.deepEqual(await searchWorkspaceFiles("/workspace", " "), []);
});

test("active editor context uses the live selection and its one-based line range", () => {
  const editor = {
    document: {
      uri: uri("/workspace/src/app.ts"),
      isDirty: true,
      getText: selection => selection ? "selected()" : "unsaved whole file"
    },
    selection: { isEmpty: false, start: { line: 4 }, end: { line: 6 } }
  };
  const { activeEditorAttachment } = loadWorkspaceContext({
    window: { activeTextEditor: editor },
    l10n: { t: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, index) => args[index]) }
  });
  assert.deepEqual(activeEditorAttachment("/workspace"), {
    path: "src/app.ts",
    uri: "file:///workspace/src/app.ts",
    inlineContent: "selected()",
    description: "Selection, lines 5-7"
  });
});
