import * as vscode from "vscode";
import { createHash, randomUUID } from "node:crypto";
import type { FileDiffInfo, SessionMessageInfo } from "@opencode/client";

type ResponseSnapshot = { promptID: string; start: string; end: string; files?: Set<string> };

export function responseSnapshots(messages: SessionMessageInfo[]) {
  const snapshots = new Map<string, ResponseSnapshot>();
  let promptID: string | undefined;
  let responseID: string | undefined;
  let turn: ResponseSnapshot | undefined;
  for (const message of messages) {
    if (message.type === "user" || message.type === "idle") {
      if (responseID && turn) snapshots.set(responseID, turn);
      promptID = message.type === "user" ? message.id : undefined;
      responseID = undefined;
      turn = undefined;
    }
    if (!promptID || message.type !== "assistant") continue;
    responseID = message.time.completed == null ? undefined : message.id;
    if (!responseID) continue;
    const { start, end, files } = message.snapshot ?? {};
    if (!start || !end || start === end || files?.length === 0) continue;
    // A turn can have many tool messages. session.diff takes inclusive user IDs and returns one diff per turn.
    turn ??= { promptID, start, end, files: new Set() };
    turn.end = end;
    if (!files) turn.files = undefined;
    else for (const path of files) turn.files?.add(path);
  }
  if (responseID && turn) snapshots.set(responseID, turn);
  return snapshots;
}

// Maps each completed user prompt to its last completed assistant response.
export function responseIDsByPrompt(messages: SessionMessageInfo[]) {
  const responses = new Map<string, string>();
  let promptID: string | undefined;
  let responseID: string | undefined;
  for (const message of messages) {
    if (message.type === "user" || message.type === "idle") {
      if (promptID && responseID) responses.set(promptID, responseID);
      promptID = message.type === "user" ? message.id : undefined;
      responseID = undefined;
    }
    if (!promptID || message.type !== "assistant") continue;
    if (message.time.completed != null) responseID = message.id;
  }
  if (promptID && responseID) responses.set(promptID, responseID);
  return responses;
}

// Finds the next user prompt after an earlier one, or the only user prompt of a new conversation.
export function nextPromptID(messages: SessionMessageInfo[], after: string | undefined): string | undefined {
  const users = messages.filter(message => message.type === "user");
  if (after === undefined) return users.length === 1 ? users[0]!.id : undefined;
  const index = users.findIndex(message => message.id === after);
  return index >= 0 ? users[index + 1]?.id : undefined;
}

export async function conversationChanges(
  snapshots: Iterable<ResponseSnapshot>, load: (from: string, to: string) => Promise<FileDiffInfo[]>
): Promise<Map<string, FileChange>> {
  const bounds = new Map<string, { from: string; to: string }>();
  const turns = new Map<string, FileDiffInfo[]>();
  for (const { promptID, files } of snapshots) {
    let paths: Iterable<string> | undefined = files;
    if (!paths) {
      const turn = await load(promptID, promptID);
      turns.set(promptID, turn);
      paths = turn.map(file => file.file);
    }
    for (const path of paths) {
      bounds.set(path, { from: bounds.get(path)?.from ?? promptID, to: promptID });
    }
  }
  // A single conversation-wide diff could include unrelated local changes between turns.
  const ranges = new Map<string, { from: string; to: string; paths: Set<string> }>();
  for (const [path, { from, to }] of bounds) {
    const key = `${from}\0${to}`;
    const range = ranges.get(key) ?? { from, to, paths: new Set<string>() };
    range.paths.add(path);
    ranges.set(key, range);
  }
  const result = new Map<string, FileChange>();
  for (const { from, to, paths } of ranges.values()) {
    const files = (from === to ? turns.get(from) : undefined) ?? await load(from, to);
    for (const file of files) {
      if (paths.has(file.file)) result.set(file.file, parseChange(file));
    }
  }
  return result;
}

type DiffBlock = { id: string; oldIndex: number; newIndex: number; additions: number; deletions: number };
type TextDiff = { before: string[]; after: string[]; blocks: DiffBlock[] };
export type FileChange = Pick<FileDiffInfo, "file" | "status" | "additions" | "deletions"> & {
  id: string;
  diff: TextDiff | "truncated" | "non-text";
  ignored?: boolean;
  revertable?: boolean;
};

const maxDiffEdits = 500;

function blockID(file: string, block: Omit<DiffBlock, "id">, before: string[], after: string[]): string {
  return createHash("sha256").update(JSON.stringify([
    file, block.oldIndex, block.newIndex, before.slice(block.oldIndex, block.oldIndex + block.deletions),
    after.slice(block.newIndex, block.newIndex + block.additions)
  ])).digest("hex").slice(0, 24);
}

function contentID(file: string, status: string, before: string | undefined, after: string | undefined): string {
  return createHash("sha256").update(JSON.stringify(["contents", file, status, before ?? null, after ?? null]))
    .digest("hex").slice(0, 24);
}

export function splitContentLines(text: string): string[] {
  return text ? text.match(/[^\n]*\n|[^\n]+$/g) ?? [] : [];
}

type DiffOperation = { type: "equal" | "delete" | "insert" };

// Myers diff bounded by edit count; very large rewrites fall back to one block over the changed middle.
function diffOperations(before: string[], after: string[]): DiffOperation[] | undefined {
  const n = before.length;
  const m = after.length;
  const limit = Math.min(n + m, maxDiffEdits);
  const v = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1))) {
        x = v.get(k + 1) ?? 0;
      } else {
        x = (v.get(k - 1) ?? -1) + 1;
      }
      let y = x - k;
      while (x < n && y < m && before[x] === after[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) {
        const operations: DiffOperation[] = [];
        let cx = n;
        let cy = m;
        for (let step = d; step >= 0; step--) {
          const previous = trace[step]!;
          const diagonal = cx - cy;
          let previousDiagonal: number;
          if (diagonal === -step || (diagonal !== step &&
              (previous.get(diagonal - 1) ?? -1) < (previous.get(diagonal + 1) ?? -1))) {
            previousDiagonal = diagonal + 1;
          } else {
            previousDiagonal = diagonal - 1;
          }
          const previousX = previous.get(previousDiagonal) ?? 0;
          const previousY = previousX - previousDiagonal;
          while (cx > previousX && cy > previousY) {
            operations.push({ type: "equal" });
            cx--;
            cy--;
          }
          if (step > 0) {
            if (cx === previousX) {
              operations.push({ type: "insert" });
              cy--;
            } else {
              operations.push({ type: "delete" });
              cx--;
            }
          }
        }
        operations.reverse();
        return operations;
      }
    }
  }
  return undefined;
}

function diffLines(file: string, before: string[], after: string[]): { blocks: DiffBlock[]; additions: number; deletions: number } {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix &&
         before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const beforeMiddle = before.slice(prefix, before.length - suffix);
  const afterMiddle = after.slice(prefix, after.length - suffix);
  const blocks: Omit<DiffBlock, "id">[] = [];
  if (beforeMiddle.length || afterMiddle.length) {
    const operations = diffOperations(beforeMiddle, afterMiddle);
    if (!operations) {
      blocks.push({ oldIndex: prefix, newIndex: prefix, additions: afterMiddle.length, deletions: beforeMiddle.length });
    } else {
      let oldIndex = prefix;
      let newIndex = prefix;
      let block: Omit<DiffBlock, "id"> | undefined;
      for (const operation of operations) {
        if (operation.type === "equal") {
          block = undefined;
          oldIndex++;
          newIndex++;
          continue;
        }
        if (!block) {
          block = { oldIndex, newIndex, additions: 0, deletions: 0 };
          blocks.push(block);
        }
        if (operation.type === "delete") {
          block.deletions++;
          oldIndex++;
        } else {
          block.additions++;
          newIndex++;
        }
      }
    }
  }
  const withIds = blocks.map(block => ({ id: blockID(file, block, before, after), ...block }));
  return {
    blocks: withIds,
    additions: withIds.reduce((sum, block) => sum + block.additions, 0),
    deletions: withIds.reduce((sum, block) => sum + block.deletions, 0)
  };
}

// Builds a reviewable change from full file contents captured by the extension itself.
export function changeFromContents(
  file: string, status: FileChange["status"], beforeContent: string | undefined, afterContent: string | undefined,
  extra: Pick<FileChange, "ignored" | "revertable"> = {}
): FileChange {
  const before = splitContentLines(beforeContent ?? "");
  const after = splitContentLines(afterContent ?? "");
  const { blocks, additions, deletions } = diffLines(file, before, after);
  return {
    file, status, additions, deletions, ...extra,
    id: contentID(file, status, beforeContent, afterContent),
    diff: { before, after, blocks }
  };
}

export function parseChange(file: FileDiffInfo): FileChange {
  const { patch, more, ...summary } = file;
  const id = createHash("sha256").update(file.file).update("\0").update(file.status).update("\0").update(patch)
    .digest("hex").slice(0, 24);
  return { ...summary, id, diff: more ? "truncated" : parseTextDiff(file) };
}

function parseTextDiff(file: FileDiffInfo): FileChange["diff"] {
  const lines = file.patch.split("\n");
  const start = lines.findIndex(line => line.startsWith("@@ "));
  if (start < 0 || file.patch.includes("\0")) return "non-text";
  const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[start]!);
  if (!header) return "truncated";
  const oldCount = Number(header[2] ?? 1);
  const newCount = Number(header[4] ?? 1);
  if (Number(header[1]) !== (oldCount ? 1 : 0) || Number(header[3]) !== (newCount ? 1 : 0) ||
      (file.status === "added" && oldCount) || (file.status === "deleted" && newCount)) return "truncated";

  const before: string[] = [];
  const after: string[] = [];
  const blocks: DiffBlock[] = [];
  let block: DiffBlock | undefined;
  // Full context merges all edits into one @@ hunk. Each run of +/- lines is independently reviewable.
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === "" && i === lines.length - 1) break;
    if (line.trimEnd() === "\\ No newline at end of file") {
      const previous = lines[i - 1]?.[0];
      if (previous !== "-" && previous !== "+" && previous !== " ") return "truncated";
      if (previous === "-" || previous === " ") before[before.length - 1] = before.at(-1)!.replace(/\r?\n$/, "");
      if (previous === "+" || previous === " ") after[after.length - 1] = after.at(-1)!.replace(/\r?\n$/, "");
      continue;
    }
    const text = `${line.slice(1)}\n`;
    if (line.startsWith(" ")) {
      block = undefined;
      before.push(text);
      after.push(text);
    } else if (line.startsWith("-") || line.startsWith("+")) {
      if (!block) {
        block = { id: "", oldIndex: before.length, newIndex: after.length, additions: 0, deletions: 0 };
        blocks.push(block);
      }
      if (line.startsWith("-")) {
        before.push(text);
        block.deletions++;
      } else {
        after.push(text);
        block.additions++;
      }
    } else return "truncated";
  }
  if (!blocks.length || before.length !== oldCount || after.length !== newCount ||
      blocks.reduce((n, item) => n + item.additions, 0) !== file.additions ||
      blocks.reduce((n, item) => n + item.deletions, 0) !== file.deletions) return "truncated";
  for (const item of blocks) item.id = blockID(file.file, item, before, after);
  return { before, after, blocks };
}

export function withLineEnding(text: string, eol: string): string {
  return text.replace(/\r\n|\r|\n/g, eol);
}

// An intervening edit can be part of the cumulative diff, even when the disk matches its final side.
export async function unchangedBetweenTurns(
  snapshots: Iterable<ResponseSnapshot>, path: string, diff: TextDiff, block: DiffBlock | undefined,
  load: (promptID: string) => Promise<FileDiffInfo[]>
): Promise<boolean> {
  const loadTurn = async (promptID: string) => {
    const file = (await load(promptID)).find(item => item.file === path);
    const text = file && parseChange(file).diff;
    return typeof text === "string" ? undefined : text;
  };
  let previous: ResponseSnapshot | undefined;
  for (const turn of snapshots) {
    if (turn.files && !turn.files.has(path)) continue;
    if (previous && previous.end !== turn.start) {
      const [left, right] = await Promise.all([loadTurn(previous.promptID), loadTurn(turn.promptID)]);
      if (!left || !right) return false;
      if (left.after.join("") !== right.before.join("")) {
        if (!block) return false;
        const before = diff.after[block.newIndex - 1];
        const after = diff.after[block.newIndex + block.additions];
        const region = (lines: string[]) => {
          const start = before === undefined ? -1 : lines.indexOf(before);
          const end = after === undefined ? lines.length : lines.indexOf(after);
          if (start >= end || (before !== undefined && (start < 0 || lines.lastIndexOf(before) !== start)) ||
              (after !== undefined && lines.lastIndexOf(after) !== end)) return undefined;
          return lines.slice(start + 1, end).join("");
        };
        const original = region(left.after);
        if (original === undefined || original !== region(right.before)) return false;
      }
    }
    previous = turn;
  }
  return true;
}

export function prepareRevert(
  currentText: string, diff: TextDiff, eol: string, block?: DiffBlock
): { start: number; end: number; text: string } | undefined {
  if (!block) {
    if (currentText !== withLineEnding(diff.after.join(""), eol)) return undefined;
    return { start: 0, end: currentText.length, text: withLineEnding(diff.before.join(""), eol) };
  }
  const current = currentText ? currentText.split(/(?<=\n)/) : [];
  const { newIndex, oldIndex, additions, deletions } = block;
  const expected = diff.after.slice(newIndex, newIndex + additions).map(line => withLineEnding(line, eol));
  const matches = (index: number) => expected.every((line, offset) => current[index + offset] === line);
  const previous = newIndex > 0 ? withLineEnding(diff.after[newIndex - 1]!, eol) : undefined;
  const next = newIndex + additions < diff.after.length ? withLineEnding(diff.after[newIndex + additions]!, eol) : undefined;
  const anchored = (index: number) =>
    current[index - 1] === previous && current[index + additions] === next;

  let index = newIndex;
  if (current.length !== diff.after.length) {
    // An earlier edit can shift a later block. Never guess between repeated matches.
    index = -1;
    for (let i = 0; i <= current.length - additions; i++) {
      if (!anchored(i) || !matches(i)) continue;
      if (index !== -1) return undefined;
      index = i;
    }
    if (index === -1) return undefined;
  } else if (!matches(index) || (!additions && !anchored(index))) {
    return undefined;
  }
  const start = current.slice(0, index).join("").length;
  const text = withLineEnding(diff.before.slice(oldIndex, oldIndex + deletions).join(""), eol);
  return { start, end: start + expected.join("").length, text };
}

export class ChangeDiff implements vscode.TextDocumentContentProvider {
  private readonly content = new Map<string, string>();

  provideTextDocumentContent(uri: vscode.Uri): string {
    const content = this.content.get(uri.toString());
    if (content === undefined) throw new Error(vscode.l10n.t("This diff is no longer available. Open it again from the chat."));
    return content;
  }

  async open(change: FileChange): Promise<void> {
    const pair = this.prepare(change);
    try {
      await this.openDocuments([pair]);
      await vscode.commands.executeCommand("vscode.diff", pair.left, pair.right,
        vscode.l10n.t("{0} — OpenCode diff", pair.file));
    } finally {
      this.forget([pair]);
    }
  }

  async openAll(files: FileChange[]): Promise<void> {
    const pairs = files.filter(change => typeof change.diff !== "string").map(change => this.prepare(change));
    if (!pairs.length) throw new Error(vscode.l10n.t("There are no complete text diffs to open."));
    try {
      await this.openDocuments(pairs);
      try {
        await vscode.commands.executeCommand("vscode.changes",
          vscode.l10n.t("OpenCode changes"),
          pairs.map(pair => [pair.right, pair.left, pair.right]));
      } catch (error) {
        console.warn("OpenCode Prompt GUI: native multi-file diff unavailable; opening files individually.", error);
        for (const pair of pairs) {
          await vscode.commands.executeCommand("vscode.diff", pair.left, pair.right,
            vscode.l10n.t("{0} — OpenCode diff", pair.file), { preview: false });
        }
      }
    } finally {
      this.forget(pairs);
    }
  }

  private prepare({ file, diff }: FileChange): { file: string; left: vscode.Uri; right: vscode.Uri } {
    if (diff === "truncated") throw new Error(vscode.l10n.t("OpenCode returned only part of this file's diff."));
    if (diff === "non-text") throw new Error(vscode.l10n.t("This file does not have a text diff that can be opened."));
    const id = randomUUID();
    const name = file.split(/[\\/]/).at(-1);
    const left = vscode.Uri.from({ scheme: "opencode-diff", path: `/${id}/before/${name}` });
    const right = vscode.Uri.from({ scheme: "opencode-diff", path: `/${id}/after/${name}` });
    this.content.set(left.toString(), diff.before.join(""));
    this.content.set(right.toString(), diff.after.join(""));
    return { file, left, right };
  }

  private async openDocuments(pairs: { left: vscode.Uri; right: vscode.Uri }[]): Promise<void> {
    await Promise.all(pairs.flatMap(pair => [
      vscode.workspace.openTextDocument(pair.left), vscode.workspace.openTextDocument(pair.right)
    ]));
  }

  private forget(pairs: { left: vscode.Uri; right: vscode.Uri }[]): void {
    for (const pair of pairs) {
      this.content.delete(pair.left.toString());
      this.content.delete(pair.right.toString());
    }
  }
}
