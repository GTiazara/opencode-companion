import * as vscode from "vscode";
import { EventEmitter, once } from "node:events";
import { Chat } from "./chatController.js";
import { configureChatWebview, renderChatNotice, renderChatWebview } from "./chatWebview.js";
import { ChangeDiff } from "./codeChanges.js";
import { extensionUpdateAvailable } from "./extensionUpdate.js";
import { registerExplorerDropView } from "./explorerDropView.js";
import { formatDiagnostics, ServiceManager } from "./serviceManager.js";
import { confirmServiceStop, type ServiceActions } from "./serviceActions.js";

let activeServiceManager: ServiceManager | undefined;

class ChatViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private chat?: Chat;
  private rendering?: Promise<void>;
  private readonly viewEvents = new EventEmitter();
  private renderVersion = 0;
  private readonly folderListener: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri, private readonly diff: ChangeDiff, private readonly reviewStorage: vscode.Memento,
    private readonly workspaceStorage: vscode.Memento, private readonly checkForUpdate: () => void,
    private readonly serviceManager: ServiceManager, private readonly serviceActions: ServiceActions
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
    const webview = view.webview;
    this.chat = new Chat(webview, folder.uri.fsPath, this.diff, view, this.reviewStorage, this.workspaceStorage,
      this.serviceManager, folder.uri, this.serviceActions);
    webview.html = renderChatWebview(webview, this.extensionUri);
  }

  refreshChat(): void {
    this.chat?.refreshOnReveal();
  }

  serviceStarted(): void {
    this.chat?.serviceStarted();
  }

  serviceStopped(): void {
    this.chat?.serviceStopped();
  }

  applySettings(reconnect: boolean): void {
    if (reconnect) this.chat?.reconnect();
    this.chat?.applySettings();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const diff = new ChangeDiff();
  const abort = new AbortController();
  const extension = context.extension;
  const sdkVersion = String(extension?.packageJSON.dependencies?.["@opencode/client"] ?? "unknown");
  const output = vscode.window.createOutputChannel("OpenCode Prompt GUI");
  const serviceManager = new ServiceManager(sdkVersion, output);
  activeServiceManager = serviceManager;
  const extensionVersion = String(extension?.packageJSON.version ?? "unknown");

  const showInstallGuide = async () => {
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t("Install the stable OpenCode CLI, then run 'opencode service start' or enable automatic startup in the extension settings."),
      vscode.l10n.t("Open installation guide"));
    if (choice) await vscode.env.openExternal(vscode.Uri.parse("https://opencode.ai/docs/#cli"));
  };

  const showDiagnostics = async () => {
    const details = await serviceManager.diagnose();
    const report = `${vscode.l10n.t("Extension version: {0}", extensionVersion)}\n${formatDiagnostics(details)}`;
    output.clear();
    output.appendLine(report);
    output.show(true);
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t("OpenCode diagnostics were written to the Output panel."), vscode.l10n.t("Copy diagnostics"));
    if (choice) {
      await vscode.env.clipboard.writeText(report);
      void vscode.window.showInformationMessage(vscode.l10n.t("Diagnostics copied."));
    }
  };

  const serviceActions: ServiceActions = { install: showInstallGuide, diagnostics: showDiagnostics };
  let nextCheck = 0;
  const provider = new ChatViewProvider(context.extensionUri, diff, context.globalState, context.workspaceState, () => {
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
  }, serviceManager, serviceActions);

  const showAuthGuide = async () => {
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t("Run 'opencode auth login' in a terminal, choose the provider, then retry your request."),
      vscode.l10n.t("Open provider guide"));
    if (choice) await vscode.env.openExternal(vscode.Uri.parse("https://opencode.ai/docs/providers/"));
  };

  const startService = async () => {
    try {
      await serviceManager.start();
      provider.serviceStarted();
      const details = await serviceManager.diagnose();
      void vscode.window.showInformationMessage(vscode.l10n.t("OpenCode service is ready at {0} (version {1}).",
        details.endpoint ?? vscode.l10n.t("unknown endpoint"), details.serviceVersion ?? vscode.l10n.t("unknown version")));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const actions = serviceManager.canManageLocalService()
        ? [vscode.l10n.t("Install OpenCode CLI"), vscode.l10n.t("Show diagnostics")]
        : [vscode.l10n.t("Show diagnostics")];
      const action = await vscode.window.showErrorMessage(vscode.l10n.t("Could not start the OpenCode service: {0}", message), ...actions);
      if (action === vscode.l10n.t("Install OpenCode CLI")) await showInstallGuide();
      else if (action === vscode.l10n.t("Show diagnostics")) await showDiagnostics();
    }
  };

  const stopService = async () => {
    const details = await serviceManager.diagnose();
    if (details.connection !== "connected") {
      void vscode.window.showInformationMessage(vscode.l10n.t("No compatible OpenCode service is running."));
      return;
    }
    if (!await confirmServiceStop(details.endpoint ?? "")) return;
    try {
      if (await serviceManager.stop()) {
        provider.serviceStopped();
        void vscode.window.showInformationMessage(vscode.l10n.t("OpenCode service stopped."));
      }
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const manageService = async () => {
    const details = await serviceManager.diagnose();
    const state = details.connection === "connected"
      ? vscode.l10n.t("Connected to OpenCode {0} at {1}.", details.serviceVersion ?? "?", details.endpoint ?? "")
      : vscode.l10n.t("OpenCode service is not available. CLI: {0}.", details.cliVersion);
    const actions = details.connection === "connected"
      ? [vscode.l10n.t("Open Chat"), vscode.l10n.t("Show diagnostics"),
          ...(serviceManager.canManageLocalService() ? [vscode.l10n.t("Stop service")] : [])]
      : [...(serviceManager.canManageLocalService() ? [vscode.l10n.t("Start service")] : []),
          vscode.l10n.t("Install OpenCode CLI"), vscode.l10n.t("Show diagnostics")];
    const action = await vscode.window.showQuickPick(actions, { placeHolder: state });
    if (action === vscode.l10n.t("Open Chat")) await vscode.commands.executeCommand("opencodeCompanion.chat.focus");
    else if (action === vscode.l10n.t("Show diagnostics")) await showDiagnostics();
    else if (action === vscode.l10n.t("Stop service")) await stopService();
    else if (action === vscode.l10n.t("Start service")) await startService();
    else if (action === vscode.l10n.t("Install OpenCode CLI")) await showInstallGuide();
  };

  context.subscriptions.push(
    provider,
    output,
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration("opencodeCompanion")) return;
      const reconnect = event.affectsConfiguration("opencodeCompanion.endpoint") ||
        event.affectsConfiguration("opencodeCompanion.cliPath") ||
        event.affectsConfiguration("opencodeCompanion.autoStart");
      provider.applySettings(reconnect);
    }),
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
      vscode.commands.executeCommand("workbench.extensions.search", `@id:${context.extension.id}`)),
    vscode.commands.registerCommand("opencodeCompanion.manageService", manageService),
    vscode.commands.registerCommand("opencodeCompanion.startService", startService),
    vscode.commands.registerCommand("opencodeCompanion.stopService", stopService),
    vscode.commands.registerCommand("opencodeCompanion.showDiagnostics", showDiagnostics),
    vscode.commands.registerCommand("opencodeCompanion.installCli", showInstallGuide),
    vscode.commands.registerCommand("opencodeCompanion.providerLogin", showAuthGuide)
  );
}

export async function deactivate(): Promise<void> {
  await activeServiceManager?.disposeAsync();
  activeServiceManager = undefined;
}
