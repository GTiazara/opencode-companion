import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { changeFromContents, type FileChange } from "./codeChanges.js";

export const IGNORED_LIMITS = {
  maxFiles: 200,
  maxFilesPerDirectory: 100,
  maxVisitedEntries: 4_000,
  maxFileBytes: 512 * 1024,
  maxStoredTextBytes: 8 * 1024 * 1024
};
const skippedDirectories = new Set([".git", ".hg", ".svn", "node_modules"]);
const gitTimeout = 10_000;
const maxGitOutput = 4 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type IgnoredFileState = { hash: string; size: number; text?: string };
export type IgnoredSnapshot = Map<string, IgnoredFileState>;
export type IgnoredChange = {
  file: string;
  status: "added" | "modified" | "deleted";
  before?: IgnoredFileState;
  after?: IgnoredFileState;
};
export type IgnoredTurn = {
  promptID?: string;
  responseID?: string;
  previousPromptID?: string;
  changes: Map<string, IgnoredChange>;
};

function gitOutput(args: string[], directory: string): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    execFile("git", args, {
      cwd: directory, encoding: "utf8", timeout: gitTimeout, maxBuffer: maxGitOutput, windowsHide: true
    }, (error, stdout) => {
      if (error) reject(error);
      else resolveOutput(stdout);
    });
  });
}

async function ignoredEntries(directory: string): Promise<{ entries: string[]; filesOnly: boolean } | undefined> {
  const base = ["-C", directory, "ls-files", "-z", "--others", "--ignored", "--exclude-standard"];
  try {
    const output = await gitOutput([...base, "--directory"], directory);
    const entries = output.split("\0").filter(Boolean);
    // Inside an ignored repository subfolder Git collapses the whole folder to "./"; list its files instead.
    if (entries.some(entry => entry === "." || entry === "./")) {
      const files = await gitOutput(base, directory);
      return { entries: files.split("\0").filter(Boolean), filesOnly: true };
    }
    return { entries, filesOnly: false };
  } catch {
    return undefined;
  }
}

function safePath(directory: string, value: string): { path: string; absolute: string } | undefined {
  if (!value || value.includes("\0") || value.includes("\\") || value.startsWith("/") ||
      /^[a-z][a-z\d+.-]*:/i.test(value)) return undefined;
  const normalized = value.replace(/^\.\//, "");
  if (!normalized) return undefined;
  const segments = normalized.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === ".." || skippedDirectories.has(segment))) {
    return undefined;
  }
  const absolute = resolve(directory, ...segments);
  const fromRoot = relative(resolve(directory), absolute);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return undefined;
  return { path: segments.join("/"), absolute };
}

async function fileState(
  root: string, absolute: string, budget: { textBytes: number }
): Promise<IgnoredFileState | undefined> {
  let info;
  try {
    info = await lstat(absolute);
  } catch {
    return undefined;
  }
  if (!info.isFile()) return undefined;
  try {
    const real = await realpath(absolute);
    const fromRoot = relative(root, real);
    if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return undefined;
  } catch {
    return undefined;
  }
  const fallback = { hash: `stat:${info.size}:${info.mtimeMs}:${info.ctimeMs}`, size: info.size };
  if (info.size > IGNORED_LIMITS.maxFileBytes) return fallback;
  let data: Buffer;
  try {
    data = await readFile(absolute);
  } catch {
    return fallback;
  }
  let text: string | undefined;
  if (!data.includes(0)) {
    try {
      text = decoder.decode(data);
    } catch {
      text = undefined;
    }
  }
  if (text !== undefined) {
    const bytes = Buffer.byteLength(text, "utf8");
    if (budget.textBytes + bytes <= IGNORED_LIMITS.maxStoredTextBytes) budget.textBytes += bytes;
    else text = undefined;
  }
  return { hash: createHash("sha256").update(data).digest("hex"), size: data.length, ...(text !== undefined ? { text } : {}) };
}

// Lists files ignored by .gitignore using Git, then reads a bounded number of them for before/after diffs.
export async function snapshotIgnoredFiles(directory: string): Promise<IgnoredSnapshot | undefined> {
  let root: string;
  try {
    root = await realpath(directory);
  } catch {
    return undefined;
  }
  const listing = await ignoredEntries(root);
  if (!listing) return undefined;
  const snapshot: IgnoredSnapshot = new Map();
  const budget = { textBytes: 0, visited: 0 };
  let stopped = false;
  const take = async (path: string, absolute: string, counts: Map<string, number>): Promise<void> => {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const count = counts.get(parent) ?? 0;
    if (count >= IGNORED_LIMITS.maxFilesPerDirectory || snapshot.size >= IGNORED_LIMITS.maxFiles) return;
    const state = await fileState(root, absolute, budget);
    if (!state) return;
    snapshot.set(path, state);
    counts.set(parent, count + 1);
  };
  const walk = async (folderPath: string, folderAbsolute: string, counts: Map<string, number>): Promise<void> => {
    if (stopped || snapshot.size >= IGNORED_LIMITS.maxFiles) return;
    let entries;
    try {
      entries = await readdir(folderAbsolute, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (stopped || snapshot.size >= IGNORED_LIMITS.maxFiles) return;
      if (budget.visited >= IGNORED_LIMITS.maxVisitedEntries) {
        stopped = true;
        return;
      }
      budget.visited++;
      if (entry.isSymbolicLink() || skippedDirectories.has(entry.name)) continue;
      const child = safePath(root, folderPath ? `${folderPath}/${entry.name}` : entry.name);
      if (!child) continue;
      if (entry.isDirectory()) {
        try {
          if (!(await lstat(child.absolute)).isDirectory()) continue;
        } catch {
          continue;
        }
        await walk(child.path, child.absolute, counts);
      } else if (entry.isFile()) {
        await take(child.path, child.absolute, counts);
      }
    }
  };
  const entries = [...new Set(listing.entries)].sort((left, right) => left.localeCompare(right));
  const fileCounts = new Map<string, number>();
  const directories: string[] = [];
  for (const entry of entries) {
    if (stopped || snapshot.size >= IGNORED_LIMITS.maxFiles) break;
    if (budget.visited >= IGNORED_LIMITS.maxVisitedEntries) {
      stopped = true;
      break;
    }
    budget.visited++;
    if (!listing.filesOnly && entry.endsWith("/")) {
      directories.push(entry);
      continue;
    }
    const child = safePath(root, entry.replace(/\/$/, ""));
    if (!child) continue;
    await take(child.path, child.absolute, fileCounts);
  }
  for (const entry of directories) {
    if (stopped || snapshot.size >= IGNORED_LIMITS.maxFiles) break;
    const child = safePath(root, entry.replace(/\/$/, ""));
    if (!child) continue;
    try {
      if (!(await lstat(child.absolute)).isDirectory()) continue;
    } catch {
      continue;
    }
    await walk(child.path, child.absolute, fileCounts);
  }
  return snapshot;
}

export function diffIgnoredSnapshots(before: IgnoredSnapshot, after: IgnoredSnapshot): Map<string, IgnoredChange> {
  const changes = new Map<string, IgnoredChange>();
  const paths = new Set([...before.keys(), ...after.keys()]);
  for (const path of [...paths].sort((left, right) => left.localeCompare(right))) {
    const left = before.get(path);
    const right = after.get(path);
    if (left && right && left.hash === right.hash) continue;
    if (!left && right) changes.set(path, { file: path, status: "added", after: right });
    else if (left && !right) changes.set(path, { file: path, status: "deleted", before: left });
    else if (left && right) changes.set(path, { file: path, status: "modified", before: left, after: right });
  }
  return changes;
}

function sameState(left: IgnoredFileState | undefined, right: IgnoredFileState | undefined): boolean {
  if (!left || !right) return left === right;
  return left.hash === right.hash;
}

function ignoredFileChange(
  file: string, status: IgnoredChange["status"], before: IgnoredFileState | undefined,
  after: IgnoredFileState | undefined, revertable: boolean
): FileChange {
  const beforeText = status === "added" ? undefined : before?.text;
  const afterText = status === "deleted" ? undefined : after?.text;
  const textAvailable = (status === "added" || beforeText !== undefined) && (status === "deleted" || afterText !== undefined);
  const extra = { ignored: true, ...(revertable && textAvailable ? {} : { revertable: false }) };
  if (textAvailable && ((status === "added" && after) || (status === "deleted" && before) ||
      (status === "modified" && before && after))) {
    return changeFromContents(file, status, beforeText, afterText, extra);
  }
  const id = createHash("sha256").update(JSON.stringify([
    "ignored", file, status, before?.hash ?? null, after?.hash ?? null
  ])).digest("hex").slice(0, 24);
  return { file, status, additions: 0, deletions: 0, id, diff: "non-text", ...extra };
}

export function turnFileChanges(turn: IgnoredTurn): Map<string, FileChange> {
  const files = new Map<string, FileChange>();
  for (const [path, change] of turn.changes) {
    files.set(path, ignoredFileChange(path, change.status, change.before, change.after, true));
  }
  return files;
}

// Merges per-turn ignored file snapshots. A path edited outside the extension between turns is kept but not undoable.
export function cumulativeIgnoredChanges(turns: Iterable<IgnoredTurn>): Map<string, FileChange> {
  const accumulated = new Map<string, { before?: IgnoredFileState; after?: IgnoredFileState; continuous: boolean }>();
  for (const turn of turns) {
    for (const [path, change] of turn.changes) {
      const current = accumulated.get(path);
      if (!current) accumulated.set(path, { before: change.before, after: change.after, continuous: true });
      else {
        if (!sameState(current.after, change.before)) current.continuous = false;
        current.after = change.after;
      }
    }
  }
  const files = new Map<string, FileChange>();
  for (const [path, state] of [...accumulated].sort(([left], [right]) => left.localeCompare(right))) {
    if (sameState(state.before, state.after)) continue;
    const status = !state.before ? "added" : !state.after ? "deleted" : "modified";
    files.set(path, ignoredFileChange(path, status, state.before, state.after, state.continuous));
  }
  return files;
}
