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

function remoteOrVirtualUri(scheme, authority, path) {
  const normalized = path.replace(/\/+/g, "/");
  return {
    scheme, authority, path: normalized,
    fsPath: scheme === "vscode-remote" || scheme === "file" ? normalized : "",
    toString: () => `${scheme}://${authority}${normalized}`
  };
}

function contextVscode(extra = {}) {
  return {
    Uri: {
      file: uri,
      joinPath: (base, ...segments) => {
        const joined = [base.path || base.fsPath || "", ...segments].join("/").replace(/\/+/g, "/");
        const local = base.scheme === "file" || base.scheme === "vscode-remote";
        return { ...base, path: joined, fsPath: local ? joined : "", toString: () => `${base.scheme}://${base.authority ?? ""}${joined}` };
      }
    },
    l10n: { t: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, index) => args[index]) },
    RelativePattern: class {
      constructor(base, pattern) { this.base = base; this.pattern = pattern; }
    },
    ...extra
  };
}

test("remote workspaces resolve paths locally and preserve scheme and authority", async () => {
  const root = remoteOrVirtualUri("vscode-remote", "ssh-remote+host", "/home/user/project");
  const fileUri = remoteOrVirtualUri("vscode-remote", "ssh-remote+host", "/home/user/project/src/app.ts");
  let search;
  const vscode = contextVscode({
    workspace: {
      findFiles: async (...args) => {
        search = args;
        return [fileUri, remoteOrVirtualUri("vscode-remote", "ssh-remote+other", "/home/user/project/src/app.ts")];
      }
    }
  });
  const { isLocalWorkspace, isWithinWorkspace, resolveWorkspaceFile, searchWorkspaceFiles } = loadWorkspaceContext(vscode);
  assert.equal(isLocalWorkspace(root), true);
  assert.equal(isLocalWorkspace("file"), true);
  const resolved = resolveWorkspaceFile(root, "src/app.ts");
  assert.equal(resolved.path, "src/app.ts");
  assert.equal(resolved.uri.scheme, "vscode-remote");
  assert.equal(resolved.uri.authority, "ssh-remote+host");
  assert.equal(resolved.uri.path, "/home/user/project/src/app.ts");
  assert.equal(resolveWorkspaceFile(root, "../outside.ts"), undefined);
  assert.equal(resolveWorkspaceFile(root, "src/../outside.ts"), undefined);
  assert.equal(isWithinWorkspace(root, resolved.uri), true);
  assert.equal(isWithinWorkspace(root, remoteOrVirtualUri("vscode-remote", "other-host", "/home/user/project/src/app.ts")), false);
  assert.equal(isWithinWorkspace(root, remoteOrVirtualUri("vscode-remote", "ssh-remote+host", "/home/user/other.ts")), false);
  assert.equal(isWithinWorkspace("vscode-remote", resolved.uri), false);

  assert.deepEqual(await searchWorkspaceFiles(root, "app"), ["src/app.ts"]);
  assert.equal(search[0].base, root);
  assert.equal(search[0].pattern, "**/*app*");
  assert.equal(search[2], 50);
});

test("virtual workspaces confine URIs, use workspace.fs, and keep relative paths", async () => {
  const root = remoteOrVirtualUri("memfs", "", "/project");
  const appUri = remoteOrVirtualUri("memfs", "", "/project/src/app.ts");
  const sizes = new Map([[appUri.path, 5], ["/project/src/large.txt", 20], ["/project/folder", 0]]);
  const types = new Map([["/project/folder", 2]]);
  const stats = [];
  let search;
  const editor = {
    document: { uri: appUri, isDirty: true, getText: () => "virtual content" },
    selection: { isEmpty: true }
  };
  const vscode = contextVscode({
    window: { activeTextEditor: editor },
    workspace: {
      fs: {
        stat: async uri => {
          stats.push(uri.path);
          if (!sizes.has(uri.path)) {
            const error = new Error("File not found");
            error.code = "FileNotFound";
            throw error;
          }
          const type = types.get(uri.path) ?? 1;
          return { type, size: sizes.get(uri.path) };
        }
      },
      findFiles: async (...args) => {
        search = args;
        return [
          appUri,
          remoteOrVirtualUri("memfs", "", "/project2/outside.ts"),
          remoteOrVirtualUri("other", "", "/project/src/app.ts"),
          remoteOrVirtualUri("memfs", "authority", "/project/src/app.ts")
        ];
      }
    }
  });
  const {
    isLocalWorkspace, isWithinWorkspace, sameWorkspaceUri, resolveWorkspaceFile,
    resolveExplorerFiles, searchWorkspaceFiles, activeEditorAttachment
  } = loadWorkspaceContext(vscode);
  assert.equal(isLocalWorkspace(root), false);
  const resolved = resolveWorkspaceFile(root, "src/app.ts");
  assert.equal(resolved.path, "src/app.ts");
  assert.equal(resolved.uri.scheme, "memfs");
  assert.equal(resolved.uri.path, "/project/src/app.ts");
  assert.equal(resolveWorkspaceFile(root, "/etc/passwd"), undefined);
  assert.equal(resolveWorkspaceFile(root, "../outside.ts"), undefined);
  assert.equal(resolveWorkspaceFile(root, "src/../outside.ts"), undefined);
  assert.equal(isWithinWorkspace(root, resolved.uri), true);
  assert.equal(isWithinWorkspace(root, remoteOrVirtualUri("memfs", "", "/project2/outside.ts")), false);
  assert.equal(isWithinWorkspace(root, remoteOrVirtualUri("other", "", "/project/src/app.ts")), false);
  assert.equal(isWithinWorkspace(root, remoteOrVirtualUri("memfs", "authority", "/project/src/app.ts")), false);
  assert.equal(sameWorkspaceUri(resolved.uri, appUri), true);
  assert.equal(sameWorkspaceUri(resolved.uri, remoteOrVirtualUri("memfs", "", "/project/src/other.ts")), false);
  assert.equal(sameWorkspaceUri(resolved.uri, remoteOrVirtualUri("other", "", "/project/src/app.ts")), false);

  assert.deepEqual(await searchWorkspaceFiles(root, "app"), ["src/app.ts"]);
  assert.equal(search[0].base, root);
  assert.equal(search[1], "{**/.git/**,**/node_modules/**}");

  assert.deepEqual((await resolveExplorerFiles(root, [appUri], 10)).map(file => file.path), ["src/app.ts"]);
  assert.ok(stats.includes("/project/src/app.ts"));
  await assert.rejects(resolveExplorerFiles(root, [remoteOrVirtualUri("memfs", "", "/project2/outside.ts")], 10),
    /selected workspace/);
  await assert.rejects(resolveExplorerFiles(root, [remoteOrVirtualUri("memfs", "", "/project/folder")], 10),
    /selected workspace/);
  await assert.rejects(resolveExplorerFiles(root, [remoteOrVirtualUri("memfs", "", "/project/src/large.txt")], 10),
    /no larger than/);

  const attached = activeEditorAttachment(root);
  assert.equal(attached.path, "src/app.ts");
  assert.equal(attached.uri, "memfs:///project/src/app.ts");
  assert.equal(attached.inlineContent, "virtual content");
  editor.document.uri = remoteOrVirtualUri("memfs", "", "/project2/outside.ts");
  assert.equal(activeEditorAttachment(root), undefined);
  editor.document.uri = remoteOrVirtualUri("other", "", "/project/src/app.ts");
  assert.equal(activeEditorAttachment(root), undefined);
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
