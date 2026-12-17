import * as vscode from "vscode";
import { Chat } from "./chatController.js";
import { configureChatWebview, renderChatNotice, renderChatWebview } from "./chatWebview.js";

class ChatViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private chat?: Chat;
  private renderVersion = 0;
  private readonly folderListener: vscode.Disposable;

  constructor(private readonly extensionUri: vscode.Uri) {
    this.folderListener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (this.view) void this.render(this.view);
    });
  }

  dispose(): void {
    this.folderListener.dispose();
    this.chat?.dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const visibilityListener = view.onDidChangeVisibility(() => {
      if (this.view === view && view.visible) this.chat?.refreshOnReveal();
    });
    view.onDidDispose(() => {
      visibilityListener.dispose();
      if (this.view === view) {
        this.renderVersion++;
        this.chat?.dispose();
        this.chat = undefined;
        this.view = undefined;
      }
    });
    void this.render(view);
  }

  async chooseFolder(): Promise<void> {
    if (!this.view) {
      await vscode.commands.executeCommand("opencodeCompanion.chat.focus");
      return;
    }
    const folder = await vscode.window.showWorkspaceFolderPick();
    if (folder && this.view) await this.render(this.view, folder);
  }

  private async render(view: vscode.WebviewView, selectedFolder?: vscode.WorkspaceFolder): Promise<void> {
    const version = ++this.renderVersion;
    this.chat?.dispose();
    this.chat = undefined;
    configureChatWebview(view.webview, this.extensionUri);
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      view.webview.html = renderChatNotice(view.webview, this.extensionUri, vscode.l10n.t("Open a folder in VS Code or VSCodium to get started."));
      return;
    }
    view.webview.html = renderChatNotice(view.webview, this.extensionUri, vscode.l10n.t("Select a workspace folder."));
    const folder = selectedFolder ?? (folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick());
    if (version !== this.renderVersion) return;
    if (!folder) {
      view.webview.html = renderChatNotice(view.webview, this.extensionUri, vscode.l10n.t("No folder selected. Run 'OpenCode Prompt GUI: Choose Folder' from the Command Palette to try again."));
      return;
    }
    if (folder.uri.scheme !== "file") {
      view.webview.html = renderChatNotice(view.webview, this.extensionUri, vscode.l10n.t("OpenCode Prompt GUI requires a local folder."));
      return;
    }
    const webview = view.webview;
    this.chat = new Chat(webview, folder.uri.fsPath);
    webview.html = renderChatWebview(webview, this.extensionUri);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ChatViewProvider(context.extensionUri);
  context.subscriptions.push(
    provider,
    vscode.window.registerWebviewViewProvider("opencodeCompanion.chat", provider, {
      webviewOptions: { retainContextWhenHidden: true }
    }),
    vscode.commands.registerCommand("opencodeCompanion.open", () =>
      vscode.commands.executeCommand("opencodeCompanion.chat.focus")),
    vscode.commands.registerCommand("opencodeCompanion.chooseFolder", () => provider.chooseFolder())
  );
}
