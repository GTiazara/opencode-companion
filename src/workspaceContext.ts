import * as vscode from "vscode";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { realpath, stat } from "node:fs/promises";

export type WorkspaceRoot = string | vscode.Uri;
export type WorkspaceFile = { path: string; uri: vscode.Uri };

function rootUri(root: WorkspaceRoot): vscode.Uri {
  if (typeof root !== "string") return root;
  if (vscode.Uri?.file) return vscode.Uri.file(root);
  const normalized = root.replace(/\\/g, "/");
  const path = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return {
    scheme: "file", fsPath: root, path, authority: "",
    toString: () => `file://${path}`
  } as vscode.Uri;
}

function uriPath(uri: vscode.Uri): string {
  return uri.path || uri.fsPath || "";
}

export function isLocalWorkspace(root: WorkspaceRoot): boolean {
  const scheme = typeof root === "string" ? "file" : root.scheme;
  return scheme === "file" || scheme === "vscode-remote";
}

function sameAuthority(left: vscode.Uri, right: vscode.Uri): boolean {
  return (left.authority ?? "") === (right.authority ?? "");
}

function normalizeVirtualPath(directory: vscode.Uri): string {
  const base = posix.normalize(uriPath(directory).replace(/\\/g, "/"));
  return base.length > 1 ? base.replace(/\/+$/, "") : base;
}

function relativeVirtual(base: string, target: string): string | undefined {
  const normalized = posix.normalize(target.replace(/\\/g, "/"));
  if (normalized === base) return undefined;
  if (!normalized.startsWith(`${base}/`)) return undefined;
  const path = normalized.slice(base.length + 1);
  if (!path || path === ".." || path.startsWith("../")) return undefined;
  return path;
}

export function isWithinWorkspace(root: WorkspaceRoot, uri: vscode.Uri): boolean {
  const directory = rootUri(root);
  if (uri.scheme !== directory.scheme || !sameAuthority(uri, directory)) return false;
  if (isLocalWorkspace(root)) {
    const base = typeof root === "string" ? root : root.fsPath;
    const path = relative(resolve(base), resolve(uri.fsPath));
    return path === "" || (!path.startsWith("..") && !isAbsolute(path));
  }
  const base = normalizeVirtualPath(directory);
  return normalizeVirtualPath(uri) === base || relativeVirtual(base, uriPath(uri)) !== undefined;
}

export function sameWorkspaceUri(left: vscode.Uri, right: vscode.Uri): boolean {
  if (left.scheme !== right.scheme || !sameAuthority(left, right)) return false;
  if (left.scheme === "file" || left.scheme === "vscode-remote") {
    const leftPath = left.fsPath ?? left.path;
    const rightPath = right.fsPath ?? right.path;
    if (!leftPath || !rightPath) return left.toString() === right.toString();
    const path = relative(resolve(leftPath), resolve(rightPath));
    return path === "";
  }
  return normalizeVirtualPath(left) === normalizeVirtualPath(right);
}

export function resolveWorkspaceFile(root: WorkspaceRoot, value: string): WorkspaceFile | undefined {
  if (!value || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(value)) {
    return undefined;
  }
  const segments = value.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) return undefined;
  const directory = typeof root === "string" ? undefined : root;
  const scheme = directory?.scheme ?? "file";
  if (scheme === "file") {
    const basePath = directory?.fsPath ?? (root as string);
    const absolute = resolve(basePath, ...segments);
    const fromRoot = relative(resolve(basePath), absolute);
    if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return undefined;
    return { path: fromRoot.split(sep).join("/"), uri: vscode.Uri.file(absolute) };
  }
  if (isLocalWorkspace(directory!)) {
    const basePath = directory!.fsPath;
    const absolute = resolve(basePath, ...segments);
    const fromRoot = relative(resolve(basePath), absolute);
    if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return undefined;
    return { path: fromRoot.split(sep).join("/"), uri: vscode.Uri.joinPath(directory!, ...segments) };
  }
  const base = normalizeVirtualPath(directory!);
  const target = posix.normalize(`${base}/${segments.join("/")}`);
  const path = relativeVirtual(base, target);
  if (!path) return undefined;
  return { path, uri: vscode.Uri.joinPath(directory!, ...segments) };
}

function virtualFilesystemError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof record.code === "string" ? record.code : "";
  const name = typeof record.name === "string" ? record.name : "";
  return code === "FileNotFound" || code === "ENOENT" || name === "FileNotFound" ||
    (typeof record.message === "string" && /not found|does not exist/i.test(record.message));
}

export function isMissingWorkspacePath(error: unknown): boolean {
  return virtualFilesystemError(error);
}

export async function resolveExplorerFiles(root: WorkspaceRoot, uris: vscode.Uri[], maxBytes: number): Promise<WorkspaceFile[]> {
  const notWorkspaceFile = () => new Error(vscode.l10n.t("Drop files from the selected workspace, not folders or links to outside files."));
  if (!isLocalWorkspace(root)) {
    const directory = rootUri(root);
    const base = normalizeVirtualPath(directory);
    return Promise.all(uris.map(async uri => {
      if (uri.scheme !== directory.scheme || !sameAuthority(uri, directory)) throw notWorkspaceFile();
      const relativePath = relativeVirtual(base, uriPath(uri));
      if (!relativePath) throw notWorkspaceFile();
      const file = resolveWorkspaceFile(directory, relativePath);
      if (!file) throw notWorkspaceFile();
      let info;
      try {
        info = await vscode.workspace.fs.stat(file.uri);
      } catch {
        throw notWorkspaceFile();
      }
      if (typeof info.type === "number" && (info.type & 1) === 0) throw notWorkspaceFile();
      if (!info.size || info.size > maxBytes) {
        throw new Error(vscode.l10n.t("Dropped files must be non-empty and no larger than 1 MB."));
      }
      return { path: file.path, uri: file.uri };
    }));
  }
  const directory = typeof root === "string" ? root : root.fsPath;
  const scheme = typeof root === "string" ? "file" : root.scheme;
  const baseUri = typeof root === "string" ? undefined : root;
  const canonicalRoot = await realpath(directory);
  const relativePath = (base: string, path: string) => relative(base, path).split(sep).join("/");
  return Promise.all(uris.map(async uri => {
    if (uri.scheme !== scheme || (baseUri && !sameAuthority(uri, baseUri))) throw notWorkspaceFile();
    const file = resolveWorkspaceFile(root, relativePath(directory, uri.fsPath));
    if (!file) throw notWorkspaceFile();
    const canonicalPath = await realpath(file.uri.fsPath);
    const canonicalRelative = relativePath(canonicalRoot, canonicalPath);
    if (!canonicalRelative || canonicalRelative === ".." || canonicalRelative.startsWith("../") ||
        isAbsolute(canonicalRelative)) throw notWorkspaceFile();
    const canonical = resolveWorkspaceFile(root, canonicalRelative);
    if (!canonical) throw notWorkspaceFile();
    const info = await stat(canonicalPath);
    if (!info.isFile()) throw notWorkspaceFile();
    if (!info.size || info.size > maxBytes) {
      throw new Error(vscode.l10n.t("Dropped files must be non-empty and no larger than 1 MB."));
    }
    return { path: file.path, uri: canonical.uri };
  }));
}

export async function searchWorkspaceFiles(root: WorkspaceRoot, query: string): Promise<string[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 100) return [];
  const escaped = trimmed.replace(/[\\*?{}[\]!]/g, character => `\\${character}`);
  const directory = rootUri(root);
  const matches = await vscode.workspace.findFiles(
    new vscode.RelativePattern(directory, `**/*${escaped}*`),
    "{**/.git/**,**/node_modules/**}",
    50
  );
  if (isLocalWorkspace(root)) {
    const base = typeof root === "string" ? root : root.fsPath;
    return matches
      .filter(uri => uri.scheme === directory.scheme && sameAuthority(uri, directory))
      .map(uri => relative(base, uri.fsPath))
      .filter(value => value && value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value))
      .map(value => value.split(sep).join("/"))
      .sort((left, right) => left.localeCompare(right));
  }
  const base = normalizeVirtualPath(directory);
  return matches
    .filter(uri => uri.scheme === directory.scheme && sameAuthority(uri, directory))
    .map(uri => relativeVirtual(base, uriPath(uri)))
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => left.localeCompare(right));
}

export function activeEditorAttachment(root: WorkspaceRoot): {
  path: string;
  uri: string;
  inlineContent?: string;
  description?: string;
} | undefined {
  const editor = vscode.window.activeTextEditor;
  const directory = rootUri(root);
  if (!editor || editor.document.uri.scheme !== directory.scheme || !sameAuthority(editor.document.uri, directory)) {
    return undefined;
  }
  let relativePath: string | undefined;
  if (isLocalWorkspace(root)) {
    const base = typeof root === "string" ? root : root.fsPath;
    const path = relative(base, editor.document.uri.fsPath);
    if (path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
      relativePath = path.split(sep).join("/");
    }
  } else {
    relativePath = relativeVirtual(normalizeVirtualPath(directory), uriPath(editor.document.uri));
  }
  if (!relativePath) return undefined;
  const selection = editor.selection;
  if (!selection.isEmpty) {
    return {
      path: relativePath,
      uri: editor.document.uri.toString(),
      inlineContent: editor.document.getText(selection),
      description: vscode.l10n.t("Selection, lines {0}-{1}", selection.start.line + 1, selection.end.line + 1)
    };
  }
  return {
    path: relativePath,
    uri: editor.document.uri.toString(),
    ...(editor.document.isDirty ? { inlineContent: editor.document.getText() } : {})
  };
}
