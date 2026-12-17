import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import type { SessionMessageInfo } from "@opencode/client";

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

export function patchSides(patch: string): [string, string] {
  const before: string[] = [];
  const after: string[] = [];
  let inHunk = false;
  for (const line of patch.split(/\r?\n/)) {
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
      inHunk = true;
      before.push(line);
      after.push(line);
    } else if (inHunk && line.startsWith(" ")) {
      before.push(line.slice(1));
      after.push(line.slice(1));
    } else if (inHunk && line.startsWith("-")) {
      before.push(line.slice(1));
    } else if (inHunk && line.startsWith("+")) {
      after.push(line.slice(1));
    }
  }
  return [before.join("\n"), after.join("\n")];
}

export class ChangeDiff implements vscode.TextDocumentContentProvider {
  private readonly content = new Map<string, string>();

  provideTextDocumentContent(uri: vscode.Uri): string {
    const content = this.content.get(uri.toString());
    if (content === undefined) throw new Error(vscode.l10n.t("This diff is no longer available. Open it again from the chat."));
    return content;
  }

  async open(file: string, patch: string): Promise<void> {
    const [before, after] = patchSides(patch);
    if (!before && !after) throw new Error(vscode.l10n.t("OpenCode did not provide a text diff for this file."));
    const id = randomUUID();
    const name = file.split(/[\\/]/).at(-1);
    const left = vscode.Uri.from({ scheme: "opencode-diff", path: `/${id}/before/${name}` });
    const right = vscode.Uri.from({ scheme: "opencode-diff", path: `/${id}/after/${name}` });
    this.content.set(left.toString(), before);
    this.content.set(right.toString(), after);
    try {
      await Promise.all([vscode.workspace.openTextDocument(left), vscode.workspace.openTextDocument(right)]);
      await vscode.commands.executeCommand("vscode.diff", left, right, vscode.l10n.t("{0} — OpenCode diff excerpts", file));
    } finally {
      this.content.delete(left.toString());
      this.content.delete(right.toString());
    }
  }
}
