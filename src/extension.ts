import * as vscode from "vscode";
import { EventEmitter, once } from "node:events";
import { Chat } from "./chatController.js";
import { configureChatWebview, renderChatNotice, renderChatWebview } from "./chatWebview.js";
import { ChangeDiff } from "./codeChanges.js";
import { extensionUpdateAvailable } from "./extensionUpdate.js";
import { registerExplorerDropView } from "./explorerDropView.js";

class ChatViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private chat?: Chat;
  private rendering?: Promise<void>;
  private readonly viewEvents = new EventEmitter();
  private renderVersion = 0;
  private readonly folderListener: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri, private readonly diff: ChangeDiff, private readonly reviewStorage: vscode.Memento,
    private readonly checkForUpdate: () => void
  ) {
    this.folderListener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (this.view) this.rendering = this.render(this.view);
    });
  }

  dispose(): void {
    this.folderListener.dispose();
    this.chat?.dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    this.view = view;
    this.checkForUpdate();
    const visibilityListener = view.onDidChangeVisibility(() => {
      if (this.view === view && view.visible) {
        this.checkForUpdate();
        this.chat?.refreshOnReveal();
      }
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
    this.rendering = this.render(view);
    this.viewEvents.emit("mounted");
    return this.rendering;
  }

  async chooseFolder(): Promise<void> {
    if (!this.view) {
      await vscode.commands.executeCommand("opencodeCompanion.chat.focus");
      return;
    }
    const folder = await vscode.window.showWorkspaceFolderPick();
    if (folder && this.view) await (this.rendering = this.render(this.view, folder));
  }

  async attachExplorerFiles(files: vscode.Uri[]): Promise<void> {
    await vscode.commands.executeCommand("opencodeCompanion.chat.focus");
    const unavailable = vscode.l10n.t("Open the OpenCode chat for the selected folder and drop the files again.");
    if (!this.view) {
      try {
        await once(this.viewEvents, "mounted", { signal: AbortSignal.timeout(10000) });
      } catch (error) {
        throw new Error(unavailable, { cause: error });
      }
    }
    const rendering = this.rendering;
    await rendering;
    if (!this.chat || this.rendering !== rendering) {
      throw new Error(unavailable);
    }
    await this.chat.attachExplorerFiles(files);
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
    this.chat = new Chat(webview, folder.uri.fsPath, this.diff, view, this.reviewStorage);
    webview.html = renderChatWebview(webview, this.extensionUri);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const diff = new ChangeDiff();
  const abort = new AbortController();
  let nextCheck = 0;
  const provider = new ChatViewProvider(context.extensionUri, diff, context.globalState, () => {
    const extension = context.extension;
    if (!extension || context.extensionMode !== vscode.ExtensionMode.Production || Date.now() < nextCheck) return;
    nextCheck = Date.now() + 60 * 60 * 1000;
    void extensionUpdateAvailable(vscode.env.appName, extension.id, extension.packageJSON.version,
      AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]))
      .then(available => {
        if (!abort.signal.aborted) return vscode.commands.executeCommand("setContext", "opencodeCompanion.updateAvailable", available);
      })
      .catch(error => {
        if (abort.signal.aborted) return;
        nextCheck = Date.now() + 5 * 60 * 1000;
        console.warn("OpenCode Prompt GUI: extension update check failed.", error);
      });
  });
  context.subscriptions.push(
    provider,
    { dispose: () => abort.abort() },
    vscode.workspace.registerTextDocumentContentProvider("opencode-diff", diff),
    vscode.window.registerWebviewViewProvider("opencodeCompanion.chat", provider, {
      webviewOptions: { retainContextWhenHidden: true }
    }),
    registerExplorerDropView(files => provider.attachExplorerFiles(files)),
    vscode.commands.registerCommand("opencodeCompanion.open", () =>
      vscode.commands.executeCommand("opencodeCompanion.chat.focus")),
    vscode.commands.registerCommand("opencodeCompanion.chooseFolder", () => provider.chooseFolder()),
    vscode.commands.registerCommand("opencodeCompanion.showUpdate", () =>
      vscode.commands.executeCommand("workbench.extensions.search", `@id:${context.extension.id}`))
  );
}
