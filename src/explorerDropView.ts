import * as vscode from "vscode";

export function registerExplorerDropView(attachFiles: (files: vscode.Uri[]) => Promise<void>): vscode.Disposable {
  const uriList = "text/uri-list";
  const label = vscode.l10n.t("Drop files here to add to OpenCode");
  return vscode.window.createTreeView<string>("opencodeCompanion.explorerDrop", {
    treeDataProvider: {
      getChildren: item => item === undefined ? [label] : [],
      getTreeItem: item => new vscode.TreeItem(item)
    },
    dragAndDropController: {
      dragMimeTypes: [],
      dropMimeTypes: [uriList],
      async handleDrop(_target, transfer, token) {
        try {
          const data = await transfer.get(uriList)?.asString();
          if (token.isCancellationRequested) return;
          const entries = [...new Set(data?.split(/\r?\n/).map(entry => entry.trim())
            .filter(entry => entry && !entry.startsWith("#")))];
          if (!entries.length) throw new Error(vscode.l10n.t("Drop one or more files from the Explorer."));
          await attachFiles(entries.map(entry => vscode.Uri.parse(entry, true)));
        } catch (error) {
          console.error("OpenCode Prompt GUI:", error);
          await vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        }
      }
    }
  });
}
