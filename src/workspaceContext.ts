import * as vscode from "vscode";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { realpath, stat } from "node:fs/promises";

export type WorkspaceFile = { path: string; uri: vscode.Uri };

export function resolveWorkspaceFile(directory: string, value: string): WorkspaceFile | undefined {
  if (!value || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(value)) {
    return undefined;
  }
  const segments = value.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) return undefined;
  const absolute = resolve(directory, ...segments);
  const fromRoot = relative(resolve(directory), absolute);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return undefined;
  return { path: fromRoot.split(sep).join("/"), uri: vscode.Uri.file(absolute) };
}

export async function resolveExplorerFiles(directory: string, uris: vscode.Uri[], maxBytes: number): Promise<WorkspaceFile[]> {
  const root = await realpath(directory);
  const relativePath = (base: string, path: string) => relative(base, path).split(sep).join("/");
  const notWorkspaceFile = () => new Error(vscode.l10n.t("Drop files from the selected workspace, not folders or links to outside files."));
  return Promise.all(uris.map(async uri => {
    const file = uri.scheme === "file" && resolveWorkspaceFile(directory, relativePath(directory, uri.fsPath));
    if (!file) throw notWorkspaceFile();
    const canonicalPath = await realpath(file.uri.fsPath);
    const canonical = resolveWorkspaceFile(root, relativePath(root, canonicalPath));
    if (!canonical) throw notWorkspaceFile();
    const info = await stat(canonicalPath);
    if (!info.isFile()) throw notWorkspaceFile();
    if (!info.size || info.size > maxBytes) {
      throw new Error(vscode.l10n.t("Dropped files must be non-empty and no larger than 1 MB."));
    }
    return { path: file.path, uri: canonical.uri };
  }));
}

export async function searchWorkspaceFiles(directory: string, query: string): Promise<string[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 100) return [];
  const escaped = trimmed.replace(/[\\*?{}[\]!]/g, character => `\\${character}`);
  const root = vscode.Uri.file(directory);
  const matches = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, `**/*${escaped}*`),
    "{**/.git/**,**/node_modules/**}",
    50
  );
  return matches
    .map(uri => relative(directory, uri.fsPath))
    .filter(value => value && value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value))
    .map(value => value.split(sep).join("/"))
    .sort((left, right) => left.localeCompare(right));
}

export function activeEditorAttachment(directory: string): {
  path: string;
  uri: string;
  inlineContent?: string;
  description?: string;
} | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== "file") return undefined;
  const path = relative(directory, editor.document.uri.fsPath);
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return undefined;
  const relativePath = path.split(sep).join("/");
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
