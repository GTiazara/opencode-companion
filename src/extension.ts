import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import type { OpenCodeClient, SessionMessageInfo, PermissionRequest, ModelRef } from "@opencode/client";
import { activityUpdate, toChatMessages } from "./chatActivity.js";

export { toChatMessages } from "./chatActivity.js";
type Incoming = { type: string; sessionID?: string; text?: string; requestID?: string; decision?: string; modelKey?: string };
type Execution = {
  state: "running" | "retrying" | "finished" | "interrupted" | "failed";
  started?: number; ended?: number; detail?: string;
};
const isRunning = (execution?: Execution) => execution?.state === "running" || execution?.state === "retrying";

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]!);
}

function language(): string {
  return /^fr(?:-|$)/i.test(vscode.env.language) ? "fr" : "en";
}

function modelKey(model: ModelRef): string {
  return JSON.stringify([model.providerID, model.id]);
}

export function supportsOpenCodeVersion(version: string): boolean {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
  if (!match) return false;
  return BigInt(match[1]!) >= 2n;
}

class Chat {
  private readonly abort = new AbortController();
  private client?: OpenCodeClient;
  private sessionID?: string;
  private sessions = new Set<string>();
  private readonly sessionTitles = new Map<string, string>();
  private sessionsEpoch = 0;
  private readonly sessionModels = new Map<string, ModelRef | undefined>();
  private readonly executions = new Map<string, Execution>();
  private readonly stopping = new Set<string>();
  private models = new Map<string, ModelRef>();
  private defaultModel?: ModelRef;
  private selectedModel?: ModelRef;
  private refreshVersion = 0;
  private permissionVersion = 0;
  private disposed = false;
  private ready = false;
  private initialSessionID?: string;
  private refreshing?: Promise<void>;
  private readonly messageListener: vscode.Disposable;

  constructor(private readonly webview: vscode.Webview, private readonly directory: string) {
    this.messageListener = webview.onDidReceiveMessage((message: Incoming) => {
      void this.handle(message).catch(error => {
        this.error(error);
        if (message.type === "send") this.post({ type: "sendFailed" });
        if (message.type === "stop" && this.sessionID) this.postExecution(this.sessionID);
        if (message.type === "model") {
          this.postModelSelection();
          this.post({ type: "modelChangeFailed" });
        }
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.messageListener.dispose();
  }

  private post(message: object): void {
    if (!this.disposed) void this.webview.postMessage(message);
  }

  private error(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.post({ type: "error", message });
    console.error("OpenCode Prompt GUI:", error);
  }

  refreshOnReveal(): void {
    if (!this.ready || this.refreshing || this.disposed) return;
    void this.refresh().catch(error => this.error(error));
  }

  private refresh(): Promise<void> {
    return this.refreshing ??= this.loadChat().finally(() => { this.refreshing = undefined; });
  }

  private async loadChat(): Promise<void> {
    if (!this.client) {
      await this.connect();
      if (this.disposed) return;
      void this.events();
    }
    await Promise.all([this.listSessions(), this.listModels()]);
    const initialSessionID = this.initialSessionID;
    this.initialSessionID = undefined;
    if (!this.sessionID && initialSessionID && this.sessions.has(initialSessionID) && !this.disposed) {
      await this.select(initialSessionID);
      return;
    }
    const sessionID = this.sessionID;
    if (sessionID && !this.disposed) {
      await this.refreshSession(sessionID);
    }
  }

  private async connect(): Promise<void> {
    const [{ OpenCode }, { Service }] = await Promise.all([
      import("@opencode/client"), import("@opencode/client/service")
    ]);
    const endpoint = await Service.discover({ version: supportsOpenCodeVersion });
    if (!endpoint) throw new Error(vscode.l10n.t("OpenCode service not found or incompatible. Install stable OpenCode 2.0.0 or newer, run 'opencode service start', then reopen the chat."));
    this.client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  }

  private getClient(): OpenCodeClient {
    if (!this.client) throw new Error(vscode.l10n.t("OpenCode connection is unavailable."));
    return this.client;
  }

  private async listSessions(): Promise<void> {
    const client = this.getClient();
    const epoch = this.sessionsEpoch;
    const result = await client.session.list({ directory: this.directory, parentID: null, archived: false, limit: 100, order: "desc" });
    if (this.disposed || epoch !== this.sessionsEpoch) return;
    this.sessions = new Set(result.data.map(session => session.id));
    this.sessionTitles.clear();
    this.sessionModels.clear();
    for (const session of result.data) {
      this.sessionModels.set(session.id, session.model);
      this.sessionTitles.set(session.id, session.title || vscode.l10n.t("Untitled conversation"));
    }
    this.post({
      type: "sessions",
      sessions: result.data.map(session => ({ id: session.id, title: session.title || vscode.l10n.t("Untitled conversation") })),
      truncated: Boolean(result.cursor.next)
    });
  }

  private async listModels(): Promise<void> {
    const client = this.getClient();
    const location = { directory: this.directory };
    const [result, defaultResult] = await Promise.all([
      client.model.list({ location, types: ["chat"] }),
      client.model.default({ location })
    ]);
    const models = result.data.filter(model => model.enabled).map(model => ({
      key: modelKey(model),
      name: model.name,
      providerID: model.providerID,
      id: model.id
    })).sort((a, b) => `${a.providerID}/${a.name}`.localeCompare(`${b.providerID}/${b.name}`));
    this.models = new Map(models.map(model => [model.key, { id: model.id, providerID: model.providerID }]));
    this.defaultModel = defaultResult.data ? { id: defaultResult.data.id, providerID: defaultResult.data.providerID } : undefined;
    if (!this.selectedModel) this.selectedModel = this.defaultModel;
    this.post({ type: "models", models });
    this.postModelSelection();
  }

  private postModelSelection(): void {
    this.post({
      type: "modelSelection",
      key: this.selectedModel ? modelKey(this.selectedModel) : "",
      label: this.selectedModel ? `${this.selectedModel.providerID} / ${this.selectedModel.id}` : ""
    });
  }

  private async refreshMessages(sessionID: string): Promise<number | undefined> {
    const version = ++this.refreshVersion;
    const client = this.getClient();
    const messages: SessionMessageInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.message.list(cursor
        ? { sessionID, cursor }
        : { sessionID, limit: 100, order: "asc" });
      messages.push(...page.data);
      cursor = page.cursor.next ?? undefined;
    } while (cursor && !this.disposed && sessionID === this.sessionID && version === this.refreshVersion);
    if (sessionID === this.sessionID && version === this.refreshVersion) {
      this.post({ type: "messages", sessionID, messages: toChatMessages(messages) });
      const latest = messages.at(-1);
      if (latest?.type === "assistant" && latest.time?.completed == null) return latest.time?.created;
    }
  }

  private postExecution(sessionID: string): void {
    if (sessionID === this.sessionID) {
      this.post({
        type: "execution", sessionID, execution: this.executions.get(sessionID),
        stopping: this.stopping.has(sessionID), canStop: vscode.workspace.isTrusted
      });
    }
  }

  private setExecution(sessionID: string, execution: Execution): void {
    this.executions.set(sessionID, execution);
    this.postExecution(sessionID);
  }

  private async refreshSession(sessionID: string): Promise<void> {
    const previous = this.executions.get(sessionID);
    const client = this.getClient();
    const active = client.session.active().catch((error: unknown) => {
      if (error instanceof Error && error.name === "ClientError" && error.cause &&
          typeof error.cause === "object" && "status" in error.cause && error.cause.status === 404) {
        console.warn("OpenCode Prompt GUI: active session lookup not supported.");
        return null;
      }
      throw error;
    });
    const history = this.refreshMessages(sessionID);
    const version = this.refreshVersion;
    const [started, sessions] = await Promise.all([history, active, this.refreshPermissions(sessionID)]);
    if (this.disposed || client !== this.client || sessionID !== this.sessionID ||
        version !== this.refreshVersion || previous !== this.executions.get(sessionID) || sessions === null) return;
    if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) {
      throw new Error(vscode.l10n.t("OpenCode returned an invalid active conversation list."));
    }
    if (sessions[sessionID]?.type === "running") {
      this.setExecution(sessionID, {
        state: previous?.state === "retrying" ? "retrying" : "running",
        started: isRunning(previous) ? previous?.started ?? started : started,
        detail: previous?.state === "retrying" ? previous.detail : undefined
      });
    } else if (isRunning(previous)) {
      // The service no longer has a running turn, but may not have replayed its terminal event.
      this.executions.delete(sessionID);
      this.postExecution(sessionID);
    }
  }

  private async refreshPermissions(sessionID: string): Promise<void> {
    const version = ++this.permissionVersion;
    const permissions = await this.getClient().permission.list({ sessionID });
    if (sessionID === this.sessionID && version === this.permissionVersion) {
      this.post({ type: "permissions", permissions: permissions.map(this.permissionView) });
    }
  }

  private permissionView(permission: PermissionRequest) {
    return { id: permission.id, action: permission.action, resources: permission.resources, message: permission.message };
  }

  private async select(sessionID: string): Promise<void> {
    if (!this.sessions.has(sessionID)) throw new Error(vscode.l10n.t("Unknown conversation in this folder."));
    this.sessionID = sessionID;
    this.selectedModel = this.sessionModels.get(sessionID) ?? this.defaultModel;
    this.post({ type: "selected", sessionID });
    this.postModelSelection();
    this.postExecution(sessionID);
    await this.refreshSession(sessionID);
  }

  private async handle(message: Incoming): Promise<void> {
    if (message.type === "ready" || message.type === "refresh") {
      if (message.type === "ready" && !this.ready && typeof message.sessionID === "string") {
        this.initialSessionID = message.sessionID;
      }
      this.ready = true;
      await this.refresh();
    } else if (message.type === "new") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before starting an OpenCode conversation."));
      const session = await this.getClient().session.create({ location: { directory: this.directory }, model: this.selectedModel });
      await this.listSessions();
      await this.select(session.id);
    } else if (message.type === "select" && typeof message.sessionID === "string") {
      await this.select(message.sessionID);
    } else if (message.type === "delete" && typeof message.sessionID === "string") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before deleting a conversation."));
        const sessionID = message.sessionID;
        if (sessionID !== this.sessionID || !this.sessions.has(sessionID)) {
          throw new Error(vscode.l10n.t("Select a valid conversation before deleting it."));
        }
        const title = this.sessionTitles.get(sessionID) || vscode.l10n.t("Untitled conversation");
        const deleteLabel = vscode.l10n.t("Delete");
        const choice = await vscode.window.showWarningMessage(
          vscode.l10n.t('Delete "{0}"?', title),
          { modal: true, detail: vscode.l10n.t("The conversation and its child conversations will be permanently deleted in OpenCode. Any ongoing execution will be interrupted. This cannot be undone.") },
          deleteLabel
        );
        if (choice !== deleteLabel || this.disposed) return;
        if (sessionID !== this.sessionID || !this.sessions.has(sessionID)) {
          throw new Error(vscode.l10n.t("The selected conversation changed; deletion was cancelled."));
        }
        await this.getClient().session.remove({ sessionID });
        this.sessionsEpoch++;
        this.sessions.delete(sessionID);
        this.sessionTitles.delete(sessionID);
        this.sessionModels.delete(sessionID);
        this.executions.delete(sessionID);
        if (this.sessionID === sessionID) {
          this.sessionID = undefined;
          this.refreshVersion++;
          this.permissionVersion++;
        }
        this.post({ type: "deleted", sessionID });
        await this.listSessions();
      } finally {
        this.post({ type: "deleteFinished" });
      }
    } else if (message.type === "send" && typeof message.text === "string") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before sending a message."));
      const text = message.text.trim();
      if (!text) throw new Error(vscode.l10n.t("The message is empty."));
      if (!this.sessionID) {
        const session = await this.getClient().session.create({ location: { directory: this.directory }, model: this.selectedModel });
        await this.listSessions();
        await this.select(session.id);
      }
      const sessionID = this.sessionID;
      if (!sessionID) throw new Error(vscode.l10n.t("Could not select the new conversation."));
      if (isRunning(this.executions.get(sessionID)) || this.stopping.has(sessionID)) {
        throw new Error(vscode.l10n.t("A response is already running."));
      }
      this.executions.delete(sessionID);
      this.postExecution(sessionID);
      await this.getClient().session.prompt({ sessionID, text });
      this.post({ type: "sent", text, sessionID });
      await this.refreshMessages(sessionID);
    } else if (message.type === "stop") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before stopping a response."));
      const sessionID = this.sessionID;
      if (!sessionID || message.sessionID !== sessionID || !this.sessions.has(sessionID)) {
        throw new Error(vscode.l10n.t("Select the running conversation before stopping it."));
      }
      const previous = this.executions.get(sessionID);
      if (!isRunning(previous)) throw new Error(vscode.l10n.t("No active response to stop."));
      if (this.stopping.has(sessionID)) return;
      this.stopping.add(sessionID);
      this.postExecution(sessionID);
      try {
        const { interrupted } = await this.getClient().session.interrupt({ sessionID });
        if (!interrupted) throw new Error(vscode.l10n.t("OpenCode did not interrupt the response."));
        const current = this.executions.get(sessionID);
        if (isRunning(current) && current?.started === previous?.started && this.sessions.has(sessionID)) {
          this.setExecution(sessionID, { state: "interrupted", started: current?.started, ended: Date.now() });
        }
        if (sessionID === this.sessionID) await this.refreshMessages(sessionID);
      } catch (error) {
        if (sessionID === this.sessionID) await this.refreshSession(sessionID).catch(refreshError => this.error(refreshError));
        throw error;
      } finally {
        this.stopping.delete(sessionID);
        this.postExecution(sessionID);
      }
    } else if (message.type === "model" && typeof message.modelKey === "string") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before changing models."));
      const model = this.models.get(message.modelKey);
      if (!model) throw new Error(vscode.l10n.t("This model is no longer available. Refresh the list."));
      const sessionID = this.sessionID;
      if (message.sessionID !== (sessionID ?? "")) throw new Error(vscode.l10n.t("The conversation changed. Select the model again."));
      if (sessionID) await this.getClient().session.switchModel({ sessionID, model });
      this.selectedModel = model;
      if (sessionID) this.sessionModels.set(sessionID, model);
      this.postModelSelection();
      this.post({ type: "modelChanged" });
    } else if (message.type === "permission" && typeof message.requestID === "string" &&
      (message.decision === "once" || message.decision === "reject")) {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before responding to a permission request."));
      const sessionID = this.sessionID;
      if (!sessionID) throw new Error(vscode.l10n.t("No conversation selected."));
      await this.getClient().permission.reply({ sessionID, requestID: message.requestID, decision: message.decision });
      await this.refreshPermissions(sessionID);
    }
  }

  private async events(): Promise<void> {
    let reconnect = false;
    while (!this.abort.signal.aborted) {
      try {
        if (reconnect) await this.connect();
        const client = this.getClient();
        for await (const event of client.event.subscribe({ signal: this.abort.signal })) {
          if (this.abort.signal.aborted) return;
          if (event.type === "server.connected") {
            this.post({ type: "status", message: vscode.l10n.t("Connected") });
            if (this.sessionID) {
              const sessionID = this.sessionID;
              void Promise.all([this.refreshSession(sessionID), this.listModels()]).catch(error => this.error(error));
            }
          } else if ("sessionID" in event.data && typeof event.data.sessionID === "string" &&
                     (this.sessions.has(event.data.sessionID) || event.data.sessionID === this.sessionID)) {
            const sessionID = event.data.sessionID;
            const previous = this.executions.get(sessionID);
            const started = (isRunning(previous) ? previous?.started : undefined) ?? event.created ?? Date.now();
            const activity = activityUpdate(event);
            if (event.type === "session.execution.started" ||
                (event.type === "session.status" && event.data.status.type === "busy")) {
              this.setExecution(sessionID, { state: "running", started });
            } else if (event.type === "session.retry.scheduled") {
              this.setExecution(sessionID, {
                state: "retrying", started, detail: vscode.l10n.t("Retry {0}: {1}", event.data.attempt, event.data.error.message)
              });
            } else if (event.type === "session.status" && event.data.status.type === "retry") {
              this.setExecution(sessionID, {
                state: "retrying", started, detail: vscode.l10n.t("Retry {0}: {1}", event.data.status.attempt, event.data.status.message)
              });
            } else if (event.type === "session.execution.succeeded" || event.type === "session.execution.interrupted" ||
                       event.type === "session.execution.failed") {
              this.setExecution(sessionID, {
                state: event.type === "session.execution.interrupted" ? "interrupted" :
                  event.type === "session.execution.failed" ? "failed" : "finished",
                started: previous?.started, ended: event.created ?? Date.now(),
                detail: event.type === "session.execution.failed" ? event.data.error.message : undefined
              });
            } else if ((event.type === "session.idle" ||
                        (event.type === "session.status" && event.data.status.type === "idle")) && isRunning(previous)) {
              this.setExecution(sessionID, { state: "finished", started: previous?.started, ended: event.created ?? Date.now() });
            }
            if (sessionID !== this.sessionID) continue;
            if (activity) this.post({ type: "activity", sessionID, ...activity });
            if (event.type === "session.model.selected") {
              this.sessionModels.set(sessionID, event.data.model);
              this.selectedModel = event.data.model;
              this.postModelSelection();
            } else if (event.type === "session.execution.succeeded" || event.type === "session.execution.interrupted" ||
                       event.type === "session.execution.failed" || event.type === "session.inbox.delivered" || event.type === "session.idle" ||
                       (event.type === "session.status" && event.data.status.type === "idle")) {
              void this.refreshMessages(sessionID).catch(error => this.error(error));
            } else if (event.type === "permission.asked" || event.type === "permission.replied") {
              void this.refreshPermissions(sessionID).catch(error => this.error(error));
            }
          }
        }
        if (!this.abort.signal.aborted) throw new Error(vscode.l10n.t("Event stream interrupted."));
      } catch (error) {
        if (this.abort.signal.aborted) return;
        reconnect = true;
        this.error(error);
        this.post({ type: "status", message: vscode.l10n.t("Disconnected - retrying in 3 seconds") });
        await new Promise<void>(resolve => setTimeout(resolve, 3000));
      }
    }
  }
}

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
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")]
    };
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      view.webview.html = this.notice(view.webview, vscode.l10n.t("Open a folder in VS Code or VSCodium to get started."));
      return;
    }
    view.webview.html = this.notice(view.webview, vscode.l10n.t("Select a workspace folder."));
    const folder = selectedFolder ?? (folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick());
    if (version !== this.renderVersion) return;
    if (!folder) {
      view.webview.html = this.notice(view.webview, vscode.l10n.t("No folder selected. Run 'OpenCode Prompt GUI: Choose Folder' from the Command Palette to try again."));
      return;
    }
    if (folder.uri.scheme !== "file") {
      view.webview.html = this.notice(view.webview, vscode.l10n.t("OpenCode Prompt GUI requires a local folder."));
      return;
    }
    const webview = view.webview;
    const nonce = randomUUID();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "chat.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "chat.css"));
    const text = {
      connecting: vscode.l10n.t("Connecting..."),
      newConversation: vscode.l10n.t("New conversation"),
      refresh: vscode.l10n.t("Refresh conversations and models"),
      refreshShort: vscode.l10n.t("Refresh"),
      deleteConversation: vscode.l10n.t("Delete selected conversation"),
      conversation: vscode.l10n.t("Conversation"),
      history: vscode.l10n.t("Conversation history"),
      historyLimit: vscode.l10n.t("The 100 most recent conversations are shown."),
      model: vscode.l10n.t("Model"),
      loadingModels: vscode.l10n.t("Loading models..."),
      permissions: vscode.l10n.t("Permissions"),
      welcome: vscode.l10n.t("Ready to help"),
      welcomeDetail: vscode.l10n.t("Ask a question, explore your code, or describe a task."),
      message: vscode.l10n.t("Message"),
      placeholder: vscode.l10n.t("Ask OpenCode Prompt GUI anything..."),
      sendHint: vscode.l10n.t("Enter to send"),
      newlineHint: vscode.l10n.t("Shift + Enter for a new line"),
      send: vscode.l10n.t("Send"),
      stop: vscode.l10n.t("Stop"),
      running: vscode.l10n.t("Running"),
      retrying: vscode.l10n.t("Retrying"),
      finished: vscode.l10n.t("Completed"),
      interrupted: vscode.l10n.t("Interrupted"),
      failed: vscode.l10n.t("Failed"),
      reasoning: vscode.l10n.t("Reasoning provided by the model"),
      tool: vscode.l10n.t("Tool"),
      preparing: vscode.l10n.t("Preparing"),
      succeeded: vscode.l10n.t("Succeeded"),
      toolInput: vscode.l10n.t("Input"),
      toolOutput: vscode.l10n.t("Output"),
      truncated: vscode.l10n.t("Truncated"),
      duration: vscode.l10n.t("Duration: {0}", "{0}"),
      noModelSelected: vscode.l10n.t("No model selected"),
      noModels: vscode.l10n.t("No models available"),
      unavailableModel: vscode.l10n.t("{0} (unavailable)", "{0}"),
      you: vscode.l10n.t("You"),
      permissionRequested: vscode.l10n.t("Permission requested: {0}", "{0}"),
      allowOnce: vscode.l10n.t("Allow once"),
      reject: vscode.l10n.t("Reject")
    };
    const translations = JSON.stringify(text).replace(/</g, "\\u003c");
    this.chat = new Chat(webview, folder.uri.fsPath);
    webview.html = `<!doctype html><html lang="${language()}"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
      <meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${style}"></head>
      <body><header><div class="heading"><div class="brand"><span class="brand-mark" aria-hidden="true">&lt;/&gt;</span>
      <div><strong>OpenCode Prompt GUI</strong><div class="status-line"><span class="status-dot" aria-hidden="true"></span>
      <span id="status" role="status">${escapeHtml(text.connecting)}</span></div></div></div>
      <div class="actions"><button id="new" class="icon-button" title="${escapeHtml(text.newConversation)}" aria-label="${escapeHtml(text.newConversation)}">+</button>
      <button id="refresh" class="icon-button" title="${escapeHtml(text.refresh)}" aria-label="${escapeHtml(text.refreshShort)}">&#x21bb;</button>
      <button id="delete" class="icon-button" title="${escapeHtml(text.deleteConversation)}" aria-label="${escapeHtml(text.deleteConversation)}" disabled>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg></button></div></div>
      <label class="model-label" for="sessions">${escapeHtml(text.conversation)}</label>
      <select id="sessions" aria-label="${escapeHtml(text.history)}"><option value="">${escapeHtml(text.newConversation)}</option></select>
      <div id="history-note" class="history-note" hidden>${escapeHtml(text.historyLimit)}</div>
      <label class="model-label" for="models">${escapeHtml(text.model)}</label>
      <select id="models" aria-label="${escapeHtml(text.model)}" disabled><option value="">${escapeHtml(text.loadingModels)}</option></select></header>
      <div id="error" role="alert"></div><section id="permissions" aria-label="${escapeHtml(text.permissions)}"></section>
      <main id="messages" aria-live="polite"></main>
      <div id="execution" class="execution-line" hidden><span id="execution-status" role="status"></span> <span id="execution-time"></span></div>
      <div id="welcome" class="welcome"><div class="welcome-icon" aria-hidden="true">&lt;/&gt;</div><strong>${escapeHtml(text.welcome)}</strong>
      <p>${escapeHtml(text.welcomeDetail)}</p></div>
      <form id="form"><textarea id="input" aria-label="${escapeHtml(text.message)}" placeholder="${escapeHtml(text.placeholder)}" rows="3" required></textarea>
      <div class="composer-footer"><span>${escapeHtml(text.sendHint)}<br>${escapeHtml(text.newlineHint)}</span>
      <button id="submit" type="submit">${escapeHtml(text.send)}</button>
      <button id="stop" type="button" hidden>${escapeHtml(text.stop)}</button></div></form>
      <script nonce="${nonce}">globalThis.chatL10n = ${translations};</script>
      <script nonce="${nonce}" src="${script}"></script></body></html>`;
  }

  private notice(webview: vscode.Webview, text: string): string {
    return `<!doctype html><html lang="${language()}"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource};">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "chat.css"))}">
      </head><body><p class="notice">${escapeHtml(text)}</p></body></html>`;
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
