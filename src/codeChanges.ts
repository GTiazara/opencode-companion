import * as vscode from "vscode";
import { createHash, randomUUID } from "node:crypto";
import type { FileDiffInfo, SessionMessageInfo } from "@opencode/client";

export function responseSnapshots(messages: SessionMessageInfo[]) {
  const snapshots = new Map<string, { from: string; to: string }>();
  for (const message of messages) {
    if (message.type !== "assistant" || !message.time.completed) continue;
    const { start, end } = message.snapshot ?? {};
    if (start && end && start !== end && message.snapshot?.files?.length !== 0) {
      snapshots.set(message.id, { from: start, to: end });
    }
  }
  return snapshots;
}

export function conversationSnapshotRange(messages: SessionMessageInfo[]): { from: string; to: string } | undefined {
  const ranges = [...responseSnapshots(messages).values()];
  const first = ranges[0];
  const last = ranges.at(-1);
  if (!first || !last || first.from === last.to) return undefined;
  return { from: first.from, to: last.to };
}

export type DiffLine = { text: string; newline: boolean };
export type DiffHunk = {
  id: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  before: DiffLine[];
  after: DiffLine[];
  additions: number;
  deletions: number;
};

export function parseDiffHunks(file: string, patch: string): DiffHunk[] {
  const hunks: Omit<DiffHunk, "id">[] = [];
  let current: Omit<DiffHunk, "id"> | undefined;
  let previous: { before?: DiffLine; after?: DiffLine } | undefined;
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]), oldCount: Number(header[2] ?? 1),
        newStart: Number(header[3]), newCount: Number(header[4] ?? 1),
        before: [], after: [], additions: 0, deletions: 0
      };
      hunks.push(current);
      previous = undefined;
    } else if (current && line === "\\ No newline at end of file") {
      if (previous?.before) previous.before.newline = false;
      if (previous?.after) previous.after.newline = false;
    } else if (current && line.startsWith(" ")) {
      const before = { text: line.slice(1), newline: true };
      const after = { ...before };
      current.before.push(before);
      current.after.push(after);
      previous = { before, after };
    } else if (current && line.startsWith("-") && !line.startsWith("---")) {
      const before = { text: line.slice(1), newline: true };
      current.before.push(before);
      current.deletions++;
      previous = { before };
    } else if (current && line.startsWith("+") && !line.startsWith("+++")) {
      const after = { text: line.slice(1), newline: true };
      current.after.push(after);
      current.additions++;
      previous = { after };
    }
  }
  const occurrences = new Map<string, number>();
  return hunks.map(hunk => {
    const fingerprint = JSON.stringify(hunk);
    const occurrence = occurrences.get(fingerprint) ?? 0;
    occurrences.set(fingerprint, occurrence + 1);
    return {
      ...hunk,
      id: createHash("sha256").update(file).update("\0").update(fingerprint).update("\0").update(String(occurrence))
        .digest("hex").slice(0, 24)
    };
  });
}

export function diffCompleteness(file: Pick<FileDiffInfo, "patch" | "more">): "complete" | "truncated" | "non-text" {
  const hunks = parseDiffHunks("", file.patch);
  if (file.more || hunks.length > 1) return "truncated";
  const hunk = hunks[0];
  if (!hunk) return "non-text";
  return hunk.before.length === hunk.oldCount && hunk.after.length === hunk.newCount ? "complete" : "truncated";
}

export function diffBlocks(file: string, patch: string): Pick<DiffHunk, "id" | "additions" | "deletions">[] {
  return parseDiffHunks(file, patch).map(({ id, additions, deletions }) => ({ id, additions, deletions }));
}

export function prepareHunkRevert(
  currentText: string, hunk: DiffHunk, eol: string
): { start: number; end: number; text: string } | undefined {
  const lines: { text: string; newline: boolean; start: number; end: number }[] = [];
  let offset = 0;
  while (offset < currentText.length) {
    const nextLf = currentText.indexOf("\n", offset);
    const nextCr = currentText.indexOf("\r", offset);
    const separator = nextLf < 0 ? nextCr : nextCr < 0 ? nextLf : Math.min(nextLf, nextCr);
    if (separator < 0) {
      lines.push({ text: currentText.slice(offset), newline: false, start: offset, end: currentText.length });
      break;
    }
    const length = currentText[separator] === "\r" && currentText[separator + 1] === "\n" ? 2 : 1;
    lines.push({ text: currentText.slice(offset, separator), newline: true, start: offset, end: separator + length });
    offset = separator + length;
  }
  const startLine = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1;
  const endLine = startLine + hunk.after.length;
  const current = lines.slice(startLine, endLine);
  if (current.length !== hunk.after.length ||
      current.some((line, index) => line.text !== hunk.after[index]?.text || line.newline !== hunk.after[index]?.newline)) {
    return undefined;
  }
  const start = lines[startLine]?.start ?? currentText.length;
  const end = lines[endLine - 1]?.end ?? start;
  return {
    start,
    end,
    text: hunk.before.map(line => `${line.text}${line.newline ? eol : ""}`).join("")
  };
}

export function patchSides(patch: string): [string, string] {
  const before: { text: string; newline: boolean }[] = [];
  const after: { text: string; newline: boolean }[] = [];
  const lineEnding = patch.includes("\r\n") ? "\r\n" : "\n";
  let inHunk = false;
  let previous: { before?: { text: string; newline: boolean }; after?: { text: string; newline: boolean } } | undefined;
  for (const line of patch.split(/\r?\n/)) {
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
      inHunk = true;
      previous = undefined;
    } else if (inHunk && line === "\\ No newline at end of file") {
      if (previous?.before) previous.before.newline = false;
      if (previous?.after) previous.after.newline = false;
    } else if (inHunk && line.startsWith(" ")) {
      const beforeLine = { text: line.slice(1), newline: true };
      const afterLine = { ...beforeLine };
      before.push(beforeLine);
      after.push(afterLine);
      previous = { before: beforeLine, after: afterLine };
    } else if (inHunk && line.startsWith("-")) {
      const beforeLine = { text: line.slice(1), newline: true };
      before.push(beforeLine);
      previous = { before: beforeLine };
    } else if (inHunk && line.startsWith("+")) {
      const afterLine = { text: line.slice(1), newline: true };
      after.push(afterLine);
      previous = { after: afterLine };
    }
  }
  const content = (lines: typeof before) => lines.length
    ? lines.map(line => line.text).join(lineEnding) + (lines.at(-1)?.newline ? lineEnding : "")
    : "";
  return [content(before), content(after)];
}

export class ChangeDiff implements vscode.TextDocumentContentProvider {
  private readonly content = new Map<string, string>();

  provideTextDocumentContent(uri: vscode.Uri): string {
    const content = this.content.get(uri.toString());
    if (content === undefined) throw new Error(vscode.l10n.t("This diff is no longer available. Open it again from the chat."));
    return content;
  }

  async open(file: string, patch: string): Promise<void> {
    const pair = this.prepare(file, patch);
    try {
      await this.openDocuments([pair]);
      await vscode.commands.executeCommand("vscode.diff", pair.left, pair.right,
        vscode.l10n.t("{0} — OpenCode diff", file));
    } finally {
      this.forget([pair]);
    }
  }

  async openAll(files: FileDiffInfo[]): Promise<void> {
    const complete = files.filter(file => diffCompleteness(file) === "complete");
    if (!complete.length) throw new Error(vscode.l10n.t("There are no complete text diffs to open."));
    const pairs = complete.map(file => this.prepare(file.file, file.patch));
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

  private prepare(file: string, patch: string): { file: string; left: vscode.Uri; right: vscode.Uri } {
    const [before, after] = patchSides(patch);
    if (!before && !after) throw new Error(vscode.l10n.t("OpenCode did not provide a text diff for this file."));
    const id = randomUUID();
    const name = file.split(/[\\/]/).at(-1);
    const left = vscode.Uri.from({ scheme: "opencode-diff", path: `/${id}/before/${name}` });
    const right = vscode.Uri.from({ scheme: "opencode-diff", path: `/${id}/after/${name}` });
    this.content.set(left.toString(), before);
    this.content.set(right.toString(), after);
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
