import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import type { SessionMessageInfo, PermissionRequest, ModelRef, SessionPromptInput, SessionInfo } from "@opencode/client";
import { activityUpdate, toChatMessages } from "./chatActivity.js";
import { conversationMarkdown } from "./conversationExport.js";
import { contextTokens, usageTotals, type UsageTotals } from "./conversationUsage.js";

import { isMissingApi, OpenCodeGateway, subscribeWithReconnect } from "./openCodeGateway.js";
import { activeEditorAttachment, resolveExplorerFiles, resolveWorkspaceFile, searchWorkspaceFiles } from "./workspaceContext.js";
import { captureNextTerminalOutput } from "./terminalOutput.js";
import {
  ChangeDiff, conversationChanges, type FileChange, prepareRevert, responseSnapshots, unchangedBetweenTurns, withLineEnding
} from "./codeChanges.js";
import { isIncoming, type Incoming, type Outgoing, type Execution, type FormAnswer, type FormField } from "../media/chatProtocol.js";
import { validateFormAnswer } from "./agentForms.js";
import { isProviderAuthenticationError, type ServiceManager } from "./serviceManager.js";
const isRunning = (execution?: Execution) => execution?.state === "running" || execution?.state === "retrying";
const maxAttachments = 8;
const maxDroppedFileBytes = 1_000_000;

type PromptFile = NonNullable<SessionPromptInput["files"]>[number];
type ContextAttachment = { id: string; label: string; kind: "file" | "terminal"; file: PromptFile; mentionText?: string };
type UserMessage = Extract<SessionMessageInfo, { type: "user" }>;
type ReviewEdit = Extract<Incoming, { type: "undoReviewFile" | "undoReviewBlock" | "restoreReviewFile" }>;
type SessionAction = { type: "archive" | "fork" | "compact" | "exportMarkdown"; sessionID: string } |
  Extract<Incoming, { type: "editMessage" }>;

function modelKey(model: ModelRef): string {
  return JSON.stringify([model.providerID, model.id]);
}

function reviewStateKey(directory: string, sessionID: string): string {
  const workspace = resolve(directory);
  return `change-review:${encodeURIComponent(process.platform === "win32" ? workspace.toLowerCase() : workspace)}:${encodeURIComponent(sessionID)}`;
}

function isMissingPath(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function inlineFile(name: string, mimeType: string, data: Buffer, description?: string): PromptFile {
  return {
    uri: `data:${mimeType};base64,${data.toString("base64")}`,
    source: { type: "inline" },
    name,
    ...(description ? { description } : {})
  };
}

function promptFilesFromMessage(message: UserMessage): PromptFile[] | undefined {
  return message.files?.map(file => ({
    uri: file.source.type === "uri" ? file.source.uri : `data:${file.mime};base64,${file.data}`,
    source: file.source,
    name: file.name,
    description: file.description,
    mention: file.mention
  }));
}

export class Chat {
  private readonly abort = new AbortController();
  private eventAbort = new AbortController();
  private client?: OpenCodeGateway;
  private sessionID?: string;
  private sessions = new Set<string>();
  private readonly sessionTitles = new Map<string, string>();
  private readonly stagedTurns = new Map<string, string>();
  private readonly sessionAgents = new Map<string, string | undefined>();
  private sessionsEpoch = 0;
  private readonly sessionModels = new Map<string, ModelRef | undefined>();
  private readonly attachments = new Map<string, ContextAttachment>();
  private readonly executions = new Map<string, Execution>();
  private readonly stopping = new Set<string>();
  private models = new Map<string, ModelRef>();
  private agents = new Map<string, string | undefined>();
  private defaultModel?: ModelRef;
  private fallbackModel?: ModelRef;
  private selectedModel?: ModelRef;
  private defaultAgent?: string;
  private selectedAgent?: string;
  private lastErrorMessage?: string;
  private lastErrorAt = 0;
  private agentsSupported = true;
  private refreshVersion = 0;
  private reviewFiles?: Map<string, FileChange>;
  private readonly reviewRestores = new Map<string, Map<string, string>>();
  private permissionVersion = 0;
  private formVersion = 0;
  private forms = new Map<string, FormField[]>();
  private inboxVersion = 0;
  private inboxItems = new Set<string>();
  private inboxAvailable = false;
  private disposed = false;
  private ready = false;
  private finishInitialLoad!: () => void;
  private readonly initialLoad = new Promise<void>(resolve => { this.finishInitialLoad = resolve; });
  private initialSessionID?: string;
  private lastPrompt?: { sessionID: string; id: string; text: string; files?: SessionPromptInput["files"] };
  private sending = false;
  private changingAgent = false;
  private changingTurn = false;
  private snapshots = responseSnapshots([]);
  private undoablePrompt?: string;
  private refreshing?: Promise<void>;
  private readonly messageListener: vscode.Disposable;
  private readonly usage = new Map<string, UsageTotals>();
  private readonly contexts = new Map<string, number>();
  private readonly compacting = new Set<string>();
  private modelLimits = new Map<string, number>();
  private userMessages = new Map<string, UserMessage>();
  private changingSession = false;

  constructor(
    private readonly webview: vscode.Webview, private readonly directory: string, private readonly diff: ChangeDiff,
    private readonly panel: { readonly visible: boolean } | undefined, private readonly reviewStorage: vscode.Memento,
    private readonly serviceManager: ServiceManager
  ) {
    this.messageListener = webview.onDidReceiveMessage((message: unknown) => {
      if (!isIncoming(message)) {
        this.error(new Error(vscode.l10n.t("Invalid chat request.")));
        return;
      }
      void this.handle(message).catch(error => {
        this.error(error);
        if (message.type === "send" || message.type === "retry") this.post({ type: "sendFailed" });
        if (message.type === "stop" && this.sessionID) this.postExecution(this.sessionID);
        if (message.type === "model") {
          this.postModelSelection();
          this.post({ type: "modelChangeFailed" });
        }
        if (message.type === "agent") {
          this.postAgentSelection();
          this.post({ type: "agentChangeFailed" });
        }
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.serviceManager.setEventStream("not started");
    this.finishInitialLoad();
    this.abort.abort();
    this.eventAbort.abort();
    this.messageListener.dispose();
  }

  private post(message: Outgoing): void {
    if (!this.disposed) void this.webview.postMessage(message);
  }

  private error(error: unknown): void {
    const authentication = isProviderAuthenticationError(error);
    const message = authentication
      ? vscode.l10n.t("OpenCode could not authenticate with the provider. Run 'opencode auth login' in a terminal, then retry.")
      : error instanceof Error ? error.message : String(error);
    if (authentication) {
      const now = Date.now();
      if (message === this.lastErrorMessage && now - this.lastErrorAt < 5000) {
        console.error("OpenCode Prompt GUI:", error);
        return;
      }
      this.lastErrorMessage = message;
      this.lastErrorAt = now;
    }
    this.post({ type: "error", message });
    console.error("OpenCode Prompt GUI:", error);
  }

  private postSettings(): void {
    const configured = vscode.workspace.getConfiguration("opencodeCompanion").get<string>("diffBehavior", "automatic");
    this.post({ type: "settings", reviewBehavior: configured === "on-demand" ? "on-demand" : "automatic" });
  }

  applySettings(): void {
    if (this.disposed) return;
    const previousModel = this.defaultModel;
    const previousAgent = this.defaultAgent;
    this.updateDefaultModel();
    this.updateDefaultAgent();
    if (!this.sessionID) {
      if (!this.selectedModel || this.selectedModel === previousModel) this.selectedModel = this.defaultModel;
      if (!this.selectedAgent || this.selectedAgent === previousAgent) this.selectedAgent = this.defaultAgent;
    }
    this.postSettings();
    this.postModelSelection();
    this.postAgentSelection();
  }

  reconnect(): void {
    if (this.disposed) return;
    this.eventAbort.abort();
    this.eventAbort = new AbortController();
    this.client = undefined;
    this.serviceManager.setEventStream("not started");
    if (!this.ready) return;
    const pending = this.refreshing;
    void (pending ?? Promise.resolve()).catch(() => undefined).then(() => {
      if (this.disposed || this.client) return;
      return this.refresh().catch(error => this.error(error));
    });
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
      void this.events().catch(error => this.error(error));
    }
    await Promise.all([this.listSessions(), this.listModels(), this.listAgents()]);
    if (this.sessionID) {
      this.selectedAgent = this.sessionAgents.get(this.sessionID) ?? this.defaultAgent;
      this.postAgentSelection();
    }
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
    const endpoint = await this.serviceManager.endpointForChat();
    if (!endpoint) throw new Error(vscode.l10n.t("OpenCode service not found or incompatible. Run 'OpenCode Prompt GUI: Start or Check Service', or use 'OpenCode Prompt GUI: Install OpenCode CLI' for setup help."));
    this.client = await OpenCodeGateway.fromEndpoint(endpoint, this.directory);
  }

  private getClient(): OpenCodeGateway {
    if (!this.client) throw new Error(vscode.l10n.t("OpenCode connection is unavailable."));
    return this.client;
  }

  private rememberSession(session: SessionInfo): string {
    const title = session.title || vscode.l10n.t("Untitled conversation");
    this.sessions.add(session.id);
    this.sessionModels.set(session.id, session.model);
    this.sessionAgents.set(session.id, session.agent);
    this.sessionTitles.set(session.id, title);
    this.usage.set(session.id, usageTotals(session));
    if (session.revert?.snapshot) this.stagedTurns.set(session.id, session.revert.messageID);
    else this.stagedTurns.delete(session.id);
    return title;
  }

  private async listSessions(query = ""): Promise<void> {
    const client = this.getClient();
    const epoch = this.sessionsEpoch;
    const result = await client.listSessions(query || undefined);
    if (this.disposed || epoch !== this.sessionsEpoch) return;
    if (!query) {
      // Keep the open conversation usable even when it falls outside the latest page.
      const kept = new Set(result.data.map(session => session.id));
      if (this.sessionID && this.sessions.has(this.sessionID)) kept.add(this.sessionID);
      for (const map of [this.sessionTitles, this.sessionModels, this.sessionAgents, this.usage]) {
        for (const id of map.keys()) if (!kept.has(id)) map.delete(id);
      }
      this.sessions = kept;
    }
    const sessions = result.data.map(session => ({ id: session.id, title: this.rememberSession(session) }));
    if (this.sessionID) this.postUsage(this.sessionID);
    this.post({ type: "sessions", sessions, truncated: Boolean(result.cursor.next), ...(query ? { query } : {}) });
  }

  private forgetSession(sessionID: string): void {
    this.sessionsEpoch++;
    this.sessions.delete(sessionID);
    this.reviewRestores.delete(sessionID);
    this.sessionTitles.delete(sessionID);
    this.stagedTurns.delete(sessionID);
    this.sessionModels.delete(sessionID);
    this.sessionAgents.delete(sessionID);
    this.executions.delete(sessionID);
    this.usage.delete(sessionID);
    this.contexts.delete(sessionID);
    this.compacting.delete(sessionID);
    if (this.sessionID === sessionID) {
      this.sessionID = undefined;
      this.snapshots = responseSnapshots([]);
      this.reviewFiles = undefined;
      this.refreshVersion++;
      this.permissionVersion++;
      this.formVersion++;
      this.forms.clear();
      this.inboxVersion++;
      this.inboxItems.clear();
      this.inboxAvailable = false;
      this.userMessages.clear();
    }
    this.post({ type: "deleted", sessionID });
  }

  private postUsage(sessionID: string): void {
    if (sessionID !== this.sessionID) return;
    const totals = this.usage.get(sessionID) ?? { tokens: 0, cost: 0 };
    const context = this.contexts.get(sessionID);
    const contextLimit = this.selectedModel ? this.modelLimits.get(modelKey(this.selectedModel)) : undefined;
    this.post({
      type: "usage", sessionID, ...totals, compacting: this.compacting.has(sessionID),
      ...(context !== undefined ? { context } : {}), ...(contextLimit ? { contextLimit } : {})
    });
  }

  private async listAgents(): Promise<void> {
    let result;
    try {
      result = await this.getClient().listAgents();
    } catch (error) {
      if (!isMissingApi(error)) throw error;
      this.agentsSupported = false;
      this.agents.clear();
      this.defaultAgent = undefined;
      this.selectedAgent = undefined;
      this.error(new Error(vscode.l10n.t("Agent selection is not supported by this OpenCode service.")));
      this.post({ type: "agents", agents: [] });
      this.postAgentSelection();
      return;
    }
    this.agentsSupported = true;
    const agents = result.data.filter(agent => !agent.hidden && agent.mode !== "subagent")
      .map(agent => ({ name: agent.id, label: agent.name, description: agent.description }));
    this.agents = new Map(agents.map(agent => [agent.name, agent.label]));
    this.updateDefaultAgent();
    if (!this.selectedAgent || !this.agents.has(this.selectedAgent)) this.selectedAgent = this.defaultAgent;
    this.post({ type: "agents", agents });
    this.postAgentSelection();
  }

  private updateDefaultAgent(): void {
    const configuredDefault = vscode.workspace.getConfiguration("opencodeCompanion").get<string>("defaultAgent", "").trim();
    this.defaultAgent = configuredDefault && this.agents.has(configuredDefault) ? configuredDefault
      : this.agents.has("build") ? "build" : undefined;
  }

  private postAgentSelection(): void {
    const name = this.selectedAgent ?? "";
    this.post({
      type: "agentSelection",
      name,
      label: this.agents.get(name) ?? (name || (this.agents.size
        ? vscode.l10n.t("Default agent") : vscode.l10n.t("No agent available")))
    });
  }

  private async listModels(): Promise<void> {
    const client = this.getClient();
    const [result, defaultResult] = await client.listModels();
    const models = result.data.filter(model => model.enabled).map(model => ({
      key: modelKey(model),
      name: model.name,
      providerID: model.providerID,
      id: model.id
    })).sort((a, b) => `${a.providerID}/${a.name}`.localeCompare(`${b.providerID}/${b.name}`));
    this.models = new Map(models.map(model => [model.key, { id: model.id, providerID: model.providerID }]));
    this.modelLimits = new Map(result.data.flatMap(model => {
      const limit = model.limit?.context;
      return Number.isSafeInteger(limit) && limit > 0 ? [[modelKey(model), limit] as const] : [];
    }));
    this.fallbackModel = defaultResult.data ? { id: defaultResult.data.id, providerID: defaultResult.data.providerID } : undefined;
    this.updateDefaultModel();
    if (!this.selectedModel) this.selectedModel = this.defaultModel;
    this.post({ type: "models", models });
    this.postModelSelection();
  }

  private updateDefaultModel(): void {
    const configuredModel = vscode.workspace.getConfiguration("opencodeCompanion").get<string>("defaultModel", "").trim();
    const [configuredProvider, ...configuredID] = configuredModel.split("/");
    const configured = configuredProvider && configuredID.length
      ? { providerID: configuredProvider, id: configuredID.join("/") } : undefined;
    this.defaultModel = configured && this.models.has(modelKey(configured)) ? configured : this.fallbackModel;
  }

  private postModelSelection(): void {
    this.post({
      type: "modelSelection",
      key: this.selectedModel ? modelKey(this.selectedModel) : "",
      label: this.selectedModel ? `${this.selectedModel.providerID} / ${this.selectedModel.id}` : ""
    });
    if (this.sessionID) this.postUsage(this.sessionID);
  }

  private async loadMessages(sessionID: string, current: () => boolean = () => true): Promise<SessionMessageInfo[]> {
    const client = this.getClient();
    const messages: SessionMessageInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listMessages(sessionID, cursor);
      messages.push(...page.data);
      cursor = page.cursor.next ?? undefined;
    } while (cursor && !this.disposed && current());
    return messages;
  }

  private async refreshMessages(sessionID: string): Promise<number | undefined> {
    const version = ++this.refreshVersion;
    const client = this.getClient();
    const messages = await this.loadMessages(sessionID, () => sessionID === this.sessionID && version === this.refreshVersion);
    if (sessionID === this.sessionID && version === this.refreshVersion) {
      const transcript = toChatMessages(messages);
      this.userMessages = new Map(messages.flatMap(message => message.type === "user" ? [[message.id, message] as const] : []));
      const previousPrompt = this.lastPrompt;
      this.lastPrompt = undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        const prompt = messages[i];
        if (prompt?.type === "user" && prompt.text.trim()) {
          const files = promptFilesFromMessage(prompt) ??
            (previousPrompt?.sessionID === sessionID && previousPrompt.text === prompt.text
              ? previousPrompt.files : undefined);
          this.lastPrompt = {
            sessionID, id: prompt.id, text: prompt.text,
            ...(files?.length ? { files } : {})
          };
          break;
        }
      }
      this.snapshots = responseSnapshots(messages);
      this.reviewFiles = undefined;
      let lastUser = messages.length - 1;
      while (lastUser >= 0 && messages[lastUser]?.type !== "user") lastUser--;
      const lastPrompt = messages[lastUser];
      this.undoablePrompt = lastPrompt && messages.slice(lastUser + 1).some(message => this.snapshots.has(message.id))
        ? lastPrompt.id : undefined;
      let turnChange: Extract<Outgoing, { type: "messages" }>["turnChange"];
      if (vscode.workspace.isTrusted && (this.snapshots.size || this.stagedTurns.has(sessionID))) {
        try {
          const { revert } = await client.getSession(sessionID);
          if (revert?.snapshot) turnChange = { messageID: revert.messageID, action: "restore" };
          else if (!revert && this.undoablePrompt) turnChange = { messageID: this.undoablePrompt, action: "undo" };
        } catch (error) {
          console.warn("OpenCode Prompt GUI: could not read revert state.", error);
        }
      }
      if (this.disposed || sessionID !== this.sessionID || version !== this.refreshVersion) return;
      this.post({ type: "messages", sessionID, messages: transcript, retryID: vscode.workspace.isTrusted ? this.lastPrompt?.id : undefined,
        changeIDs: [...this.snapshots.keys()], turnChange });
      const context = contextTokens(messages);
      if (context === undefined) this.contexts.delete(sessionID);
      else this.contexts.set(sessionID, context);
      this.postUsage(sessionID);
      const latest = messages.at(-1);
      if (latest?.type === "assistant" && latest.time?.completed == null) return latest.time?.created;
    }
  }

  private async changeTurn(message: Extract<Incoming, { type: "changeTurn" }>): Promise<void> {
    const { sessionID, messageID, action } = message;
    const validate = () => {
      if (this.disposed || sessionID !== this.sessionID || !vscode.workspace.isTrusted ||
          this.sending || isRunning(this.executions.get(sessionID)) ||
          (action === "undo" && this.undoablePrompt !== messageID)) {
        throw new Error(vscode.l10n.t("Select the latest completed turn in a trusted folder before changing its files."));
      }

      if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.scheme === "file")) {
        throw new Error(vscode.l10n.t("Save your open files before undoing or restoring changes."));
      }
    };
    if (this.changingTurn) throw new Error(vscode.l10n.t("A change to this turn is already in progress."));
    validate();
    this.changingTurn = true;
    try {
      const label = action === "undo" ? vscode.l10n.t("Undo changes") : vscode.l10n.t("Restore changes");
      const choice = await vscode.window.showWarningMessage(
        action === "undo" ? vscode.l10n.t("Undo the last turn's changes?") : vscode.l10n.t("Restore the last turn's changes?"),
        { modal: true, detail: vscode.l10n.t("OpenCode will apply a snapshot. Back up any changes you want to keep before continuing.") }, label
      );
      if (choice !== label) return;
      validate();
      const client = this.getClient();
      const [active, { revert }, latest] = await Promise.all([
        client.activeSessions(), client.getSession(sessionID), action === "undo" ? client.latestPromptID(sessionID) : undefined
      ]);
      validate();
      if (!active || active[sessionID] || (action === "undo" ? revert || latest !== messageID :
          revert?.messageID !== messageID || !revert.snapshot)) {
        throw new Error(vscode.l10n.t("The turn changed or OpenCode cannot confirm it is idle. Refresh and try again."));
      }
      if (action === "undo") {
        await client.stageRevert(sessionID, messageID);
        this.stagedTurns.set(sessionID, messageID);
      } else {
        await client.restoreRevert(sessionID);
        this.stagedTurns.delete(sessionID);
      }
      if (sessionID === this.sessionID) await this.refreshSession(sessionID);
    } finally {
      this.changingTurn = false;
    }
  }

  private async loadDiff(sessionID: string, from: string, to: string) {
    const result = await this.getClient().sessionDiff(sessionID, from, to);
    this.serviceManager.noteCapability("Diffs", result ? "available" : "unavailable");
    if (!result) throw new Error(vscode.l10n.t("File diffs are not available from this OpenCode service."));
    return result;
  }

  private async ensureReviewFiles(sessionID: string): Promise<Map<string, FileChange>> {
    if (sessionID !== this.sessionID || !this.sessions.has(sessionID)) {
      throw new Error(vscode.l10n.t("Select a valid conversation first."));
    }
    if (this.reviewFiles) return this.reviewFiles;
    const snapshots = this.snapshots;
    const files = await conversationChanges(snapshots.values(), (from, to) => this.loadDiff(sessionID, from, to));
    if (this.disposed || sessionID !== this.sessionID || snapshots !== this.snapshots) {
      throw new Error(vscode.l10n.t("The conversation changed while loading its review."));
    }
    return this.reviewFiles ??= files;
  }

  private async loadReviewChanges(sessionID: string, background = false): Promise<void> {
    let files: Map<string, FileChange>;
    try {
      files = await this.ensureReviewFiles(sessionID);
    } catch (error) {
      if (!background) throw error;
      this.post({
        type: "reviewLoadFailed", sessionID,
        message: error instanceof Error ? error.message : String(error)
      });
      return;
    }
    const decisions = new Set(this.reviewStorage.get<string[]>(reviewStateKey(this.directory, sessionID), []));
    this.post({
      type: "conversationChanges", sessionID,
      files: [...files.values()].map(file => ({
        path: file.file, status: file.status, additions: file.additions, deletions: file.deletions,
        textDiff: file.diff !== "non-text", complete: typeof file.diff !== "string",
        reviewed: decisions.has(file.id),
        restoreAvailable: this.reviewRestores.get(sessionID)?.has(file.id) ?? false,
        blocks: typeof file.diff === "string" ? [] : file.diff.blocks.map(block => ({
          id: block.id, line: (block.additions ? block.newIndex : block.oldIndex) + 1,
          additions: block.additions, deletions: block.deletions,
          reviewed: decisions.has(block.id)
        }))
      })).sort((left, right) => left.path.localeCompare(right.path))
    });
  }

  private async setAllReviewDecisions(sessionID: string, reviewed: boolean): Promise<void> {
    const files = await this.ensureReviewFiles(sessionID);
    const key = reviewStateKey(this.directory, sessionID);
    const decisions = new Set(this.reviewStorage.get<string[]>(key, []));
    for (const file of files.values()) {
      const ids = [file.id, ...(typeof file.diff === "string" ? [] : file.diff.blocks.map(block => block.id))];
      for (const id of ids) {
        if (reviewed) decisions.add(id);
        else decisions.delete(id);
      }
    }
    await this.reviewStorage.update(key, decisions.size ? [...decisions] : undefined);
    await this.loadReviewChanges(sessionID);
  }

  private async setReviewDecision(
    sessionID: string, filePath: string, target: "file" | "block", id: string, reviewed: boolean
  ): Promise<void> {
    const file = (await this.ensureReviewFiles(sessionID)).get(filePath);
    if (!file) throw new Error(vscode.l10n.t("This file is not part of the conversation review."));
    if (target === "file" ? id !== filePath : typeof file.diff === "string" || !file.diff.blocks.some(block => block.id === id)) {
      throw new Error(vscode.l10n.t("This review item is no longer available."));
    }
    const key = reviewStateKey(this.directory, sessionID);
    const decisions = new Set(this.reviewStorage.get<string[]>(key, []));
    const itemID = target === "file" ? file.id : id;
    if (reviewed) decisions.add(itemID);
    else decisions.delete(itemID);
    await this.reviewStorage.update(key, decisions.size ? [...decisions] : undefined);
    await this.loadReviewChanges(sessionID);
  }

  private async openReview(sessionID: string, path?: string): Promise<void> {
    const files = await this.ensureReviewFiles(sessionID);
    if (path !== undefined) {
      const file = files.get(path);
      if (!file) throw new Error(vscode.l10n.t("This file is not part of the conversation review."));
      await this.diff.open(file);
      return;
    }
    await this.diff.openAll([...files.values()]);
  }

  private async reviewFileUri(path: string, create: boolean, conflict: string): Promise<vscode.Uri> {
    const file = resolveWorkspaceFile(this.directory, path);
    if (!file) throw new Error(vscode.l10n.t("The file is outside the selected workspace."));
    const unsafe = vscode.l10n.t("The file cannot be safely resolved within the selected workspace.");
    try {
      const [root, parent] = await Promise.all([realpath(this.directory), realpath(dirname(file.uri.fsPath))]);
      if (relative(resolve(root, path), resolve(parent, basename(file.uri.fsPath)))) throw new Error(unsafe);
      if (!create && !(await lstat(file.uri.fsPath)).isFile()) throw new Error(unsafe);
    } catch (error) {
      if (isMissingPath(error)) throw new Error(conflict, { cause: error });
      throw error;
    }
    return file.uri;
  }

  private async applyReviewFile(
    uri: vscode.Uri, create: boolean, content: string, conflict: string, label: string, validate: () => void
  ): Promise<void> {
    const disk = create ? undefined : await readFile(uri.fsPath);
    const document = vscode.workspace.textDocuments.find(doc =>
      doc.uri.scheme === "file" && !relative(doc.uri.fsPath, uri.fsPath));
    validate();
    if (document?.isDirty) throw new Error(conflict);
    if (create) {
      try {
        await writeFile(uri.fsPath, content, { flag: "wx" });
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") {
          throw new Error(conflict, { cause: error });
        }
        throw error;
      }
      return;
    }
    if (!disk?.equals(Buffer.from(content)) || (document &&
        document.getText() !== withLineEnding(content, document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n"))) {
      throw new Error(conflict);
    }
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(uri, { ignoreIfNotExists: false }, { label, needsConfirmation: false });
    if (!await vscode.workspace.applyEdit(edit)) throw new Error(vscode.l10n.t("VS Code could not remove this file."));
  }

  private async editReview(message: ReviewEdit): Promise<void> {
    const { sessionID, path } = message;
    const restoring = message.type === "restoreReviewFile";
    const files = await this.ensureReviewFiles(sessionID);
    const file = files.get(path);
    if (!file) throw new Error(vscode.l10n.t("This file is not part of the conversation review."));
    const { diff } = file;
    if (typeof diff === "string") {
      throw new Error(vscode.l10n.t("The full diff is unavailable, so this change cannot be undone safely."));
    }
    const block = message.type === "undoReviewBlock" ? diff.blocks.find(item => item.id === message.blockID) : undefined;
    if (message.type === "undoReviewBlock" && !block) {
      throw new Error(vscode.l10n.t("This review item is no longer available."));
    }
    const validate = () => {
      if (!vscode.workspace.isTrusted) {
        throw new Error(restoring ? vscode.l10n.t("Trust this folder before restoring review changes.")
          : vscode.l10n.t("Trust this folder before undoing review changes."));
      }
      if (this.disposed || sessionID !== this.sessionID || files !== this.reviewFiles || this.changingTurn ||
          this.sending || isRunning(this.executions.get(sessionID))) {
        throw new Error(vscode.l10n.t("The conversation changed while loading its review."));
      }
      if (restoring !== Boolean(this.reviewRestores.get(sessionID)?.has(file.id))) {
        throw new Error(restoring ? vscode.l10n.t("This file has no review change to restore.")
          : vscode.l10n.t("This review item is no longer available."));
      }
    };
    validate();
    if (!restoring && !await unchangedBetweenTurns(this.snapshots.values(), path, diff, block,
      promptID => this.loadDiff(sessionID, promptID, promptID))) {
      throw new Error(vscode.l10n.t("This file changed between OpenCode turns. This change cannot be undone safely."));
    }
    const label = restoring ? vscode.l10n.t("Restore changes") : vscode.l10n.t("Undo changes");
    const prompt = restoring ? vscode.l10n.t("Restore this file's changes?")
      : block ? vscode.l10n.t("Undo this block's changes?") : vscode.l10n.t("Undo this file's changes?");
    if (await vscode.window.showWarningMessage(prompt, { modal: true }, label) !== label) return;
    validate();
    const conflict = restoring ? vscode.l10n.t("This file changed after the review undo; it was not restored.")
      : block ? vscode.l10n.t("This block changed after the agent's response; no changes were undone.")
        : vscode.l10n.t("This file changed after the agent's response; no changes were undone.");
    const create = restoring ? file.status === "added" : file.status === "deleted";
    const uri = await this.reviewFileUri(path, create, conflict);
    if (file.status !== "modified") {
      const restores = this.reviewRestores.get(sessionID) ?? new Map<string, string>();
      const content = restores.get(file.id) ?? (file.status === "added" ? diff.after : diff.before).join("");
      await this.applyReviewFile(uri, create, content, conflict, label, validate);
      if (restoring) {
        restores.delete(file.id);
        if (!restores.size) this.reviewRestores.delete(sessionID);
      } else {
        restores.set(file.id, content);
        this.reviewRestores.set(sessionID, restores);
      }
    } else {
      const document = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(document);
      const disk = await readFile(uri.fsPath, "utf8");
      validate();
      let stale = false;
      const applied = await editor.edit(builder => {
        const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
        const current = document.getText();
        const plan = prepareRevert(current, diff, eol, block);
        if (!plan || (disk !== current && !prepareRevert(withLineEnding(disk, eol), diff, eol, block))) {
          stale = true;
          return;
        }
        builder.replace(new vscode.Range(document.positionAt(plan.start), document.positionAt(plan.end)), plan.text);
      });
      if (stale) throw new Error(conflict);
      if (!applied) {
        throw new Error(block ? vscode.l10n.t("VS Code could not undo this block's changes.")
          : vscode.l10n.t("VS Code could not undo this file's changes."));
      }
    }
    await this.loadReviewChanges(sessionID);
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
    const active = client.activeSessions();
    const history = this.refreshMessages(sessionID);
    const version = this.refreshVersion;
    const inbox = this.refreshInbox(sessionID).catch(error => this.error(error));
    const [started, sessions] = await Promise.all([history, active, this.refreshPermissions(sessionID), inbox,
      this.refreshForms(sessionID)]);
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
    const permissions = await this.getClient().listPermissions(sessionID);
    if (sessionID === this.sessionID && version === this.permissionVersion) {
      this.post({ type: "permissions", permissions: permissions.map(this.permissionView) });
    }
  }

  private async refreshForms(sessionID: string): Promise<void> {
    const version = ++this.formVersion;
    try {
      const forms = await this.getClient().listForms(sessionID);
      if (this.disposed || sessionID !== this.sessionID || version !== this.formVersion) return;
      const views = forms.map(form => ({
        id: form.id, title: form.title, fields: form.fields.map(field => ({
          key: field.key, type: field.type, ...(field.title ? { title: field.title } : {}),
          ...(field.description ? { description: field.description } : {}),
          ...("required" in field && field.required !== undefined ? { required: field.required } : {}),
          ...("hidden" in field && field.hidden !== undefined ? { hidden: field.hidden } : {}),
          ...("default" in field && field.default !== undefined ? { default: field.default } : {}),
          ...(field.type === "string" && field.placeholder ? { placeholder: field.placeholder } : {}),
          ...(field.type === "string" && field.format ? { format: field.format } : {}),
          ...(field.type === "string" && field.pattern ? { pattern: field.pattern } : {}),
          ...((field.type === "string" || field.type === "multiselect") && field.options ? { options: field.options.map(option => ({
            value: option.value, label: option.label, ...(option.description ? { description: option.description } : {})
          })) } : {}),
          ...(field.type === "number" || field.type === "integer" ? {
            ...(field.minimum !== undefined ? { minimum: field.minimum } : {}),
            ...(field.maximum !== undefined ? { maximum: field.maximum } : {})
          } : {}),
          ...(field.type === "string" ? {
            ...(field.minLength !== undefined ? { minLength: field.minLength } : {}),
            ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
            ...(field.custom !== undefined ? { custom: field.custom } : {})
          } : {}),
          ...(field.type === "multiselect" ? {
            ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
            ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
            ...(field.custom !== undefined ? { custom: field.custom } : {})
          } : {}),
          ...(field.type === "external" ? { url: field.url } : {}),
          ...("when" in field && field.when?.length ? { when: field.when } : {})
        } as FormField))
      }));
      this.forms = new Map(views.map(form => [form.id, form.fields]));
      this.serviceManager.noteCapability("Forms", "available");
      this.post({ type: "forms", sessionID, supported: true, forms: views });
    } catch (error) {
      if (this.disposed || sessionID !== this.sessionID || version !== this.formVersion) return;
      if (!isMissingApi(error)) throw error;
      this.forms.clear();
      this.serviceManager.noteCapability("Forms", "unavailable");
      console.warn("OpenCode Prompt GUI: interactive forms are not supported by this OpenCode service.");
      this.post({ type: "forms", sessionID, supported: false, forms: [] });
    }
  }

  private async refreshInbox(sessionID: string): Promise<void> {
    const version = ++this.inboxVersion;
    try {
      const items = await this.getClient().listInbox(sessionID);
      if (this.disposed || sessionID !== this.sessionID || version !== this.inboxVersion) return;
      const userItems = items.filter(item => item.type === "user");
      this.inboxAvailable = true;
      this.serviceManager.noteCapability("Message queue", "available");
      this.inboxItems = new Set(userItems.map(item => item.id));
      this.post({ type: "inbox", sessionID, supported: true,
        items: userItems.map(item => ({ id: item.id, text: item.payload.text, delivery: item.delivery })) });
    } catch (error) {
      if (this.disposed || sessionID !== this.sessionID || version !== this.inboxVersion) return;
      this.inboxItems.clear();
      this.inboxAvailable = false;
      this.post({ type: "inbox", sessionID, supported: false, items: [] });
      if (isMissingApi(error)) {
        this.serviceManager.noteCapability("Message queue", "unavailable");
        this.error(new Error(vscode.l10n.t("The message queue is not supported by this OpenCode service.")));
        return;
      }
      throw error;
    }
  }

  private permissionView(permission: PermissionRequest) {
    return { id: permission.id, action: permission.action, resources: permission.resources, message: permission.message };
  }

  private async select(sessionID: string, preserveAttachments = false): Promise<void> {
    if (!this.sessions.has(sessionID)) throw new Error(vscode.l10n.t("Unknown conversation in this folder."));
    if (this.sessionID !== sessionID && !preserveAttachments) this.clearAttachments();
    if (this.sessionID !== sessionID) {
      this.formVersion++;
      this.forms.clear();
    }
    this.sessionID = sessionID;
    this.inboxItems.clear();
    this.inboxAvailable = false;
    this.inboxVersion++;
    this.snapshots = responseSnapshots([]);
    this.reviewFiles = undefined;
    this.undoablePrompt = undefined;
    this.lastPrompt = undefined;
    this.userMessages.clear();
    this.selectedModel = this.sessionModels.get(sessionID) ?? this.defaultModel;
    this.selectedAgent = this.sessionAgents.get(sessionID) ?? this.defaultAgent;
    this.post({
      type: "selected", sessionID,
      title: this.sessionTitles.get(sessionID) ?? vscode.l10n.t("Untitled conversation"),
      ...(preserveAttachments ? { preserveAttachments: true } : {})
    });
    this.postModelSelection();
    this.postAgentSelection();
    this.postExecution(sessionID);
    await this.refreshSession(sessionID);
  }

  private clearAttachments(): void {
    if (!this.attachments.size) return;
    this.attachments.clear();
    this.post({ type: "attachmentsCleared" });
  }

  private addAttachment(attachment: Omit<ContextAttachment, "id">, source?: "explorer"): void {
    if (this.attachments.size >= maxAttachments) {
      throw new Error(vscode.l10n.t("You can attach up to {0} context items.", maxAttachments));
    }
    const id = randomUUID();
    this.attachments.set(id, { ...attachment, id });
    this.post({ type: "attachmentAdded", id, label: attachment.label, kind: attachment.kind, source });
  }

  private async attachActiveEditor(): Promise<void> {
    const editor = activeEditorAttachment(this.directory);
    if (!editor) throw new Error(vscode.l10n.t("Open a file in the selected workspace first."));
    const file = editor.inlineContent === undefined
      ? { uri: editor.uri, source: { type: "uri" as const, uri: editor.uri }, name: editor.path }
      : inlineFile(editor.path, "text/plain", Buffer.from(editor.inlineContent), editor.description);
    if (file.uri.length > maxDroppedFileBytes * 2) {
      throw new Error(vscode.l10n.t("The file is too large to attach."));
    }
    this.addAttachment({
      label: editor.description ? `${editor.path} (${editor.description})` : editor.path,
      kind: "file",
      file
    });
  }

  private async attachWorkspaceFile(path: string): Promise<void> {
    const file = resolveWorkspaceFile(this.directory, path);
    if (!file) throw new Error(vscode.l10n.t("The file is outside the selected workspace."));
    await vscode.workspace.fs.stat(file.uri);
    this.addAttachment({
      label: file.path,
      kind: "file",
      mentionText: `@${file.path}`,
      file: { uri: file.uri.toString(), source: { type: "uri", uri: file.uri.toString() }, name: file.path }
    });
  }

  private assertContextSession(sessionID: string): void {
    if (this.disposed || sessionID !== (this.sessionID ?? "")) {
      throw new Error(vscode.l10n.t("The conversation changed. Attach the context again."));
    }
  }

  private async attachWorkspaceUris(uris: vscode.Uri[], source?: "explorer"): Promise<void> {
    if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
    const sessionID = this.sessionID ?? "";
    const checkCapacity = () => {
      if (this.attachments.size + uris.length > maxAttachments) {
        throw new Error(vscode.l10n.t("You can attach up to {0} context items.", maxAttachments));
      }
    };
    this.assertContextSession(sessionID);
    checkCapacity();
    const files = await resolveExplorerFiles(this.directory, uris, maxDroppedFileBytes);
    this.assertContextSession(sessionID);
    checkCapacity();
    for (const { path, uri } of files) {
      const location = uri.toString();
      this.addAttachment({
        label: `@${path}`, kind: "file",
        file: { uri: location, source: { type: "uri", uri: location }, name: path }
      }, source);
    }
  }

  async attachExplorerFiles(uris: vscode.Uri[]): Promise<void> {
    if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
    await this.initialLoad;
    await this.attachWorkspaceUris(uris, "explorer");
  }

  private async openWorkspaceFile(path: string, line: number): Promise<void> {
    const file = resolveWorkspaceFile(this.directory, path);
    if (!file) throw new Error(vscode.l10n.t("This link does not point to a file in the selected workspace."));
    try {
      await vscode.workspace.fs.stat(file.uri);
      const document = await vscode.workspace.openTextDocument(file.uri);
      const targetLine = Math.min(Math.max(0, line - 1), document.lineCount - 1);
      const position = new vscode.Position(targetLine, 0);
      await vscode.window.showTextDocument(document, {
        selection: new vscode.Range(position, position),
        preserveFocus: false
      });
    } catch (error) {
      throw new Error(vscode.l10n.t("Could not open the linked workspace file."), { cause: error });
    }
  }

  private async sessionAction(message: SessionAction): Promise<void> {
    const { sessionID } = message;
    if (message.type !== "exportMarkdown" && !vscode.workspace.isTrusted) {
      throw new Error(vscode.l10n.t("Trust this folder before changing a conversation."));
    }
    if (this.changingSession) throw new Error(vscode.l10n.t("Another conversation action is in progress."));
    if (sessionID !== this.sessionID || !this.sessions.has(sessionID)) {
      throw new Error(vscode.l10n.t("Select a valid conversation first."));
    }
    if (message.type !== "exportMarkdown" && (this.sending || this.changingTurn || this.stopping.has(sessionID) ||
        isRunning(this.executions.get(sessionID)) || this.compacting.has(sessionID))) {
      throw new Error(vscode.l10n.t("Wait for the response to finish before changing this conversation."));
    }
    const prompt = message.type === "editMessage" ? this.userMessages.get(message.messageID) : undefined;
    if (message.type === "editMessage" && !prompt) throw new Error(vscode.l10n.t("This message is no longer available."));
    this.changingSession = true;
    try {
      const client = this.getClient();
      const title = this.sessionTitles.get(sessionID) ?? vscode.l10n.t("Untitled conversation");
      if (message.type === "exportMarkdown") {
        const messages = await this.loadMessages(sessionID);
        const content = conversationMarkdown(title, toChatMessages(messages),
          { user: vscode.l10n.t("You"), assistant: "OpenCode", tool: vscode.l10n.t("Tool") });
        const document = await vscode.workspace.openTextDocument({ language: "markdown", content });
        await vscode.window.showTextDocument(document, { preview: false });
      } else if (message.type === "archive") {
        await client.archiveSession(sessionID);
        this.forgetSession(sessionID);
        await this.listSessions();
        void this.offerUnarchive(sessionID, title).catch(error => this.error(error));
      } else if (message.type === "compact") {
        this.compacting.add(sessionID);
        this.postUsage(sessionID);
        try {
          await client.compactSession(sessionID);
        } catch (error) {
          this.compacting.delete(sessionID);
          this.postUsage(sessionID);
          throw error;
        }
      } else {
        const fork = await client.forkSession(sessionID, prompt?.id);
        this.rememberSession(fork);
        await this.listSessions();
        await this.select(fork.id);
        if (!prompt || fork.id !== this.sessionID) return;
        for (const file of (promptFilesFromMessage(prompt) ?? []).slice(0, maxAttachments)) {
          const { mention, ...rest } = file;
          this.addAttachment({
            label: mention?.text ?? file.name ?? vscode.l10n.t("Attachment"), kind: "file", file: rest,
            ...(mention ? { mentionText: mention.text } : {})
          });
        }
        this.post({ type: "draft", sessionID: fork.id, text: prompt.text });
      }
    } finally {
      this.changingSession = false;
    }
  }

  private async offerUnarchive(sessionID: string, title: string): Promise<void> {
    const undo = vscode.l10n.t("Undo");
    const choice = await vscode.window.showInformationMessage(vscode.l10n.t('"{0}" was archived.', title), undo);
    if (choice !== undo || this.disposed) return;
    await this.getClient().archiveSession(sessionID, false);
    await this.listSessions();
    if (this.sessions.has(sessionID)) await this.select(sessionID);
  }

  private async notifyCompletion(sessionID: string, failed: boolean): Promise<void> {
    if (!vscode.workspace.getConfiguration("opencodeCompanion").get<boolean>("notifications", true)) return;
    const title = this.sessionTitles.get(sessionID) ?? vscode.l10n.t("Untitled conversation");
    const open = vscode.l10n.t("Open");
    const choice = failed
      ? await vscode.window.showWarningMessage(vscode.l10n.t('OpenCode failed to answer in "{0}".', title), open)
      : await vscode.window.showInformationMessage(vscode.l10n.t('OpenCode finished answering in "{0}".', title), open);
    if (choice !== open || this.disposed) return;
    await vscode.commands.executeCommand("opencodeCompanion.chat.focus");
    if (sessionID !== this.sessionID && this.sessions.has(sessionID)) await this.select(sessionID);
  }

  private async handle(message: Incoming): Promise<void> {
    if (message.type === "ready" || message.type === "refresh") {
      if (message.type === "ready" && !this.ready && typeof message.sessionID === "string") {
        this.initialSessionID = message.sessionID;
      }
      this.ready = true;
      this.postSettings();
      try {
        await this.refresh();
      } finally {
        if (message.type === "ready") this.finishInitialLoad();
      }
    } else if (message.type === "new") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before starting an OpenCode conversation."));
      const session = await this.getClient().createSession(this.selectedModel, this.agentsSupported ? this.selectedAgent : undefined);
      await this.listSessions();
      await this.select(session.id);
    } else if (message.type === "select") {
      await this.select(message.sessionID);
    } else if (message.type === "attachActive") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
        this.assertContextSession(message.sessionID);
        await this.attachActiveEditor();
        this.assertContextSession(message.sessionID);
      } catch (error) {
        this.post({ type: "attachmentFailed" });
        throw error;
      }
    } else if (message.type === "searchFiles") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before searching workspace files."));
      const paths = await searchWorkspaceFiles(this.directory, message.query);
      this.post({ type: "fileSuggestions", query: message.query, paths });
    } else if (message.type === "searchCommands") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before searching commands."));
      const result = await this.getClient().listCommands();
      const query = message.query.toLowerCase();
      this.post({ type: "commandSuggestions", query: message.query,
        commands: result.data.filter(command => command.name.toLowerCase().includes(query)) });
    } else if (message.type === "cancelInbox") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before cancelling a queued message."));
      if (message.sessionID !== this.sessionID || !this.inboxItems.has(message.inboxID)) {
        throw new Error(vscode.l10n.t("This queued message is no longer available."));
      }
      await this.getClient().cancelInbox(message.sessionID, message.inboxID);
      if (message.sessionID === this.sessionID) await this.refreshInbox(message.sessionID);
    } else if (message.type === "attachWorkspaceFile") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
        this.assertContextSession(message.sessionID);
        await this.attachWorkspaceFile(message.path);
        this.assertContextSession(message.sessionID);
      } catch (error) {
        this.post({ type: "attachmentFailed" });
        throw error;
      }
    } else if (message.type === "attachDroppedFile") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
        this.assertContextSession(message.sessionID);
        const name = basename(message.name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "").trim();
        const mimeType = (message.mimeType.split(";")[0] ?? "").trim().toLowerCase() || "application/octet-stream";
        if (!name || name.length > 255 || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mimeType) ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(message.data)) {
          throw new Error(vscode.l10n.t("The dropped file is invalid."));
        }
        const content = Buffer.from(message.data, "base64");
        if (!content.length || content.length > maxDroppedFileBytes) {
          throw new Error(vscode.l10n.t("Dropped files must be non-empty and no larger than 1 MB."));
        }
        this.addAttachment({
          label: name,
          kind: "file",
          file: inlineFile(name, mimeType, content)
        });
      } catch (error) {
        this.post({ type: "attachmentFailed" });
        throw error;
      }
    } else if (message.type === "attachDroppedUris") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
        this.assertContextSession(message.sessionID);
        if (!message.uris.length) throw new Error(vscode.l10n.t("The dropped file is invalid."));
        await this.attachWorkspaceUris(message.uris.map(entry => vscode.Uri.parse(entry, true)));
      } catch (error) {
        this.post({ type: "attachmentFailed" });
        throw error;
      }
    } else if (message.type === "removeAttachment") {
      if (!this.attachments.delete(message.id)) throw new Error(vscode.l10n.t("This context item is no longer available."));
      this.post({ type: "attachmentRemoved", id: message.id });
    } else if (message.type === "terminalOutput") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before attaching context."));
        const terminal = vscode.window.activeTerminal;
        if (!terminal) throw new Error(vscode.l10n.t("Select an integrated terminal first."));
        if (!terminal.shellIntegration) throw new Error(vscode.l10n.t("Shell integration is not available in the active terminal."));
        this.assertContextSession(message.sessionID);
        this.post({ type: "terminalCaptureStarted" });
        const output = await captureNextTerminalOutput(terminal);
        this.assertContextSession(message.sessionID);
        if (!output) throw new Error(vscode.l10n.t("The terminal command produced no text output."));
        this.addAttachment({
          label: vscode.l10n.t("Terminal output"),
          kind: "terminal",
          file: inlineFile("terminal-output.txt", "text/plain", Buffer.from(output))
        });
      } catch (error) {
        this.post({ type: "attachmentFailed" });
        throw error;
      }
    } else if (message.type === "loadReview") {
      await this.loadReviewChanges(message.sessionID, Boolean(message.background));
    } else if (message.type === "reviewDecision" || message.type === "reviewAll" || message.type === "undoReviewFile" ||
               message.type === "undoReviewBlock" || message.type === "restoreReviewFile") {
      try {
        if (message.type === "reviewDecision") {
          await this.setReviewDecision(message.sessionID, message.path, message.target, message.id, message.reviewed);
        } else if (message.type === "reviewAll") {
          await this.setAllReviewDecisions(message.sessionID, message.reviewed);
        } else {
          await this.editReview(message);
        }
      } finally {
        this.post({ type: "reviewActionFinished", sessionID: message.sessionID });
      }
    } else if (message.type === "openReview") {
      await this.openReview(message.sessionID);
    } else if (message.type === "openReviewFile") {
      await this.openReview(message.sessionID, message.path);
    } else if (message.type === "responseChanges" || message.type === "openChange") {
      const snapshot = message.sessionID === this.sessionID ? this.snapshots.get(message.messageID) : undefined;
      if (!snapshot) throw new Error(vscode.l10n.t("Changes for this response are no longer available."));
      const changes = await conversationChanges([snapshot], (from, to) => this.loadDiff(message.sessionID, from, to));
      if (this.disposed || message.sessionID !== this.sessionID || this.snapshots.get(message.messageID) !== snapshot) return;
      if (message.type === "responseChanges") {
        this.post({ type: "responseChanges", sessionID: message.sessionID, messageID: message.messageID,
          files: [...changes.values()].map(file => ({ path: file.file, additions: file.additions, deletions: file.deletions,
            textDiff: typeof file.diff !== "string" })) });
      } else {
        const file = changes.get(message.path);
        if (!file) throw new Error(vscode.l10n.t("This file is not part of the response's changes."));
        await this.diff.open(file);
      }
    } else if (message.type === "changeTurn") {
      try {
        await this.changeTurn(message);
      } finally {
        this.post({ type: "turnChangeFinished", sessionID: message.sessionID });
      }
    } else if (message.type === "openFile") {
      await this.openWorkspaceFile(message.path, message.line);
    } else if (message.type === "delete") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before deleting a conversation."));
        const sessionID = message.sessionID;
        if (!this.sessions.has(sessionID)) {
          throw new Error(vscode.l10n.t("Unknown conversation in this folder."));
        }
        const title = this.sessionTitles.get(sessionID) || vscode.l10n.t("Untitled conversation");
        const deleteLabel = vscode.l10n.t("Delete");
        const choice = await vscode.window.showWarningMessage(
          vscode.l10n.t('Delete "{0}"?', title),
          { modal: true, detail: vscode.l10n.t("The conversation and its child conversations will be permanently deleted in OpenCode. Any ongoing execution will be interrupted. This cannot be undone.") },
          deleteLabel
        );
        if (choice !== deleteLabel || this.disposed) return;
        if (!this.sessions.has(sessionID)) {
          throw new Error(vscode.l10n.t("The conversation is no longer in the history; deletion was cancelled."));
        }
        await this.getClient().removeSession(sessionID);
        await this.reviewStorage.update(reviewStateKey(this.directory, sessionID), undefined);
        this.forgetSession(sessionID);
        await this.listSessions();
      } finally {
        this.post({ type: "deleteFinished" });
      }
    } else if (message.type === "searchSessions") {
      await this.listSessions(message.query.trim().slice(0, 200));
    } else if (message.type === "archive" || message.type === "fork" || message.type === "compact" ||
               message.type === "editMessage" || message.type === "exportMarkdown") {
      try {
        await this.sessionAction(message as SessionAction);
      } finally {
        this.post({ type: "sessionActionFinished" });
      }
    } else if (message.type === "copy") {
      await vscode.env.clipboard.writeText(message.text);
      this.post({ type: "copied" });
    } else if (message.type === "openLink") {
      const url = new URL(message.url);
      if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
        throw new Error(vscode.l10n.t("This link cannot be opened."));
      }
      if (!await vscode.env.openExternal(vscode.Uri.parse(url.href))) {
        throw new Error(vscode.l10n.t("This link cannot be opened."));
      }
    } else if (message.type === "send" || message.type === "retry") {
      if (this.changingTurn) throw new Error(vscode.l10n.t("A change to this turn is already in progress."));
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before sending a message."));
      const retry = message.type === "retry";
      if (message.type === "send" && message.sessionID !== undefined && message.sessionID !== (this.sessionID ?? "")) {
        throw new Error(vscode.l10n.t("The conversation changed. Send the message again."));
      }
      const prompt = this.lastPrompt;
      if (retry && (!prompt || prompt.sessionID !== this.sessionID || message.sessionID !== prompt.sessionID || message.messageID !== prompt.id)) {
        throw new Error(vscode.l10n.t("The last request changed. Refresh the conversation and try again."));
      }
      const text = message.type === "retry" ? prompt?.text : message.text.trim();
      if (!text) throw new Error(vscode.l10n.t("The message is empty."));
      if (this.sending) throw new Error(vscode.l10n.t("A response is already running."));
      const requestedAttachments: (PromptFile | undefined)[] = message.type === "retry"
        ? [...(prompt?.files ?? [])]
        : message.attachmentIDs.map(id => this.attachments.get(id)?.file);
      if (requestedAttachments.some(file => !file) ||
          (message.type === "send" && new Set(message.attachmentIDs).size !== message.attachmentIDs.length)) {
        throw new Error(vscode.l10n.t("One or more attached context items are no longer available."));
      }
      const files: PromptFile[] = requestedAttachments.map((file, index) => {
        if (message.type === "retry") return file!;
        const attachment = this.attachments.get(message.attachmentIDs[index]!);
        const start = attachment?.mentionText ? text.indexOf(attachment.mentionText) : -1;
        return start < 0 ? file! : {
          ...file!,
          mention: { start, end: start + attachment!.mentionText!.length, text: attachment!.mentionText! }
        };
      });
      this.sending = true;
      let sessionID: string;
      try {
        if (!this.sessionID) {
          const session = await this.getClient().createSession(this.selectedModel, this.agentsSupported ? this.selectedAgent : undefined);
          await this.listSessions();
          await this.select(session.id, true);
        }
        if (!this.sessionID) throw new Error(vscode.l10n.t("Could not select the new conversation."));
        sessionID = this.sessionID;
        const running = isRunning(this.executions.get(sessionID));
        const delivery = message.type === "send" ? message.delivery : undefined;
        if (!running && delivery) {
          throw new Error(vscode.l10n.t("The response has ended. Send the message again."));
        }
        if (running && delivery && !this.inboxAvailable) {
          throw new Error(vscode.l10n.t("The message queue is not available. Refresh and try again."));
        }
        if (this.stopping.has(sessionID) || (running && !delivery)) {
          throw new Error(vscode.l10n.t("A response is already running."));
        }
        if (!running) {
          this.executions.delete(sessionID);
          this.postExecution(sessionID);
        }
        const command = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text);
        if (command) {
          const argumentsText = command[2] ?? "";
          const commandFiles = files.map(file => {
            if (!file.mention) return file;
            const { mention, ...rest } = file;
            const start = argumentsText.indexOf(mention.text);
            return start < 0 ? rest : { ...rest, mention: { ...mention, start, end: start + mention.text.length } };
          });
          await this.getClient().command(sessionID, command[1]!, argumentsText, commandFiles, delivery);
        } else await this.getClient().prompt(sessionID, text, files, delivery);
        if (!delivery) this.lastPrompt = { sessionID, id: "", text, ...(files.length ? { files } : {}) };
        if (message.type === "send" && message.attachmentIDs.length) {
          for (const id of message.attachmentIDs) this.attachments.delete(id);
          this.post({ type: "attachmentsCleared" });
        }
      } finally {
        this.sending = false;
      }
      this.post({ type: "sent", text, sessionID, retry });
      if (sessionID === this.sessionID) {
        try {
          await Promise.all([this.refreshMessages(sessionID), this.refreshInbox(sessionID)]);
        } catch (error) {
          this.error(error);
        }
      }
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
        const { interrupted } = await this.getClient().interrupt(sessionID);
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
    } else if (message.type === "model") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before changing models."));
      const model = this.models.get(message.modelKey);
      if (!model) throw new Error(vscode.l10n.t("This model is no longer available. Refresh the list."));
      const sessionID = this.sessionID;
      if (message.sessionID !== (sessionID ?? "")) throw new Error(vscode.l10n.t("The conversation changed. Select the model again."));
      if (sessionID) await this.getClient().switchModel(sessionID, model);
      this.selectedModel = model;
      if (sessionID) this.sessionModels.set(sessionID, model);
      this.postModelSelection();
      this.post({ type: "modelChanged" });
    } else if (message.type === "permission") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before responding to a permission request."));
      const sessionID = this.sessionID;
      if (!sessionID) throw new Error(vscode.l10n.t("No conversation selected."));
      await this.getClient().replyPermission(sessionID, message.requestID, message.decision);
      await this.refreshPermissions(sessionID);
    } else if (message.type === "formReply" || message.type === "formCancel") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before responding to an agent question."));
      const fields = this.forms.get(message.formID);
      if (message.sessionID !== this.sessionID || !fields) {
        throw new Error(vscode.l10n.t("This agent question is no longer available."));
      }
      if (message.type === "formReply") {
        const invalid = validateFormAnswer(fields, message.answer);
        if (invalid) {
          const field = fields.find(candidate => candidate.key === invalid.key);
          throw new Error(vscode.l10n.t("The answer for {0} is invalid.", field?.title || field?.key || invalid.key));
        }
      }
      try {
        if (message.type === "formReply") await this.getClient().replyForm(message.sessionID, message.formID, message.answer);
        else await this.getClient().cancelForm(message.sessionID, message.formID);
      } catch (error) {
        await this.refreshForms(message.sessionID).catch(refreshError => this.error(refreshError));
        throw error;
      }
      await this.refreshForms(message.sessionID);
    } else if (message.type === "agent") {
      if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before changing agents."));
      if (!this.agentsSupported || !this.agents.has(message.agentName)) {
        throw new Error(vscode.l10n.t("This agent is no longer available. Refresh the list."));
      }
      if (message.sessionID !== (this.sessionID ?? "")) {
        throw new Error(vscode.l10n.t("The conversation changed. Select the agent again."));
      }
      if (this.changingAgent) throw new Error(vscode.l10n.t("An agent change is already in progress."));
      const sessionID = this.sessionID;
      if (this.sending || (sessionID && (isRunning(this.executions.get(sessionID)) || this.stopping.has(sessionID)))) {
        throw new Error(vscode.l10n.t("Stop the response before changing agents."));
      }
      this.changingAgent = true;
      try {
        if (sessionID) await this.getClient().switchAgent(sessionID, message.agentName);
        if (sessionID && this.sessions.has(sessionID)) this.sessionAgents.set(sessionID, message.agentName);
        if (sessionID === this.sessionID) {
          this.selectedAgent = message.agentName;
          this.postAgentSelection();
        }
        this.post({ type: "agentChanged" });
      } finally {
        this.changingAgent = false;
      }
    } else if (message.type === "rename") {
      try {
        if (!vscode.workspace.isTrusted) throw new Error(vscode.l10n.t("Trust this folder before renaming a conversation."));
        const sessionID = this.sessionID;
        if (!sessionID || message.sessionID !== sessionID || !this.sessions.has(sessionID)) {
          throw new Error(vscode.l10n.t("Select a valid conversation before renaming it."));
        }
        const title = await vscode.window.showInputBox({
          value: this.sessionTitles.get(sessionID) ?? "",
          prompt: vscode.l10n.t("Enter a new conversation title."),
          placeHolder: vscode.l10n.t("Conversation title"),
          validateInput: value => value.trim() ? undefined : vscode.l10n.t("Conversation title cannot be empty.")
        });
        if (title === undefined) return;
        const trimmed = title.trim();
        if (!trimmed) throw new Error(vscode.l10n.t("Conversation title cannot be empty."));
        if (sessionID !== this.sessionID) {
          throw new Error(vscode.l10n.t("The conversation changed; renaming was cancelled."));
        }
        await this.getClient().renameSession(sessionID, trimmed);
        this.sessionTitles.set(sessionID, trimmed);
        this.post({ type: "renamed", sessionID, title: trimmed });
      } finally {
        this.post({ type: "renameFinished" });
      }
    }
  }

  private async events(): Promise<void> {
    this.serviceManager.setEventStream("connecting");
    for await (const update of subscribeWithReconnect(() => this.getClient(), () => this.connect(), this.eventAbort.signal)) {
      if (update.type === "disconnected") {
        this.serviceManager.setEventStream("reconnecting");
        this.error("error" in update ? update.error : new Error(vscode.l10n.t("Event stream interrupted.")));
        this.post({ type: "status", message: vscode.l10n.t("Disconnected - retrying in 3 seconds") });
        continue;
      }
      const { event } = update;
      if (event.type === "server.connected") {
        this.serviceManager.setEventStream("connected");
        this.post({ type: "status", message: vscode.l10n.t("Connected") });
        if (this.sessionID) {
          const sessionID = this.sessionID;
          void Promise.all([this.refreshSession(sessionID), this.listModels()]).catch(error => this.error(error));
        }
      } else {
        const eventSessionID = "sessionID" in event.data ? event.data.sessionID
          : event.type === "form.created" ? event.data.form.sessionID : undefined;
        if (typeof eventSessionID !== "string" ||
            (!this.sessions.has(eventSessionID) && eventSessionID !== this.sessionID)) continue;
        const sessionID = eventSessionID;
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
          if (event.type === "session.execution.failed" && isProviderAuthenticationError(event.data.error)) {
            this.error(event.data.error);
          }
          if (event.type !== "session.execution.interrupted" && isRunning(previous) && this.panel && !this.panel.visible) {
            void this.notifyCompletion(sessionID, event.type === "session.execution.failed").catch(error => this.error(error));
          }
        } else if ((event.type === "session.idle" ||
                    (event.type === "session.status" && event.data.status.type === "idle")) && isRunning(previous)) {
          this.setExecution(sessionID, { state: "finished", started: previous?.started, ended: event.created ?? Date.now() });
        }
        if (event.type === "session.agent.selected") this.sessionAgents.set(sessionID, event.data.agent);
        if (event.type === "session.usage.updated") {
          this.usage.set(sessionID, usageTotals(event.data));
          this.postUsage(sessionID);
        } else if (event.type === "session.compaction.started") {
          this.compacting.add(sessionID);
          this.postUsage(sessionID);
        } else if (event.type === "session.compaction.ended" || event.type === "session.compaction.failed") {
          this.compacting.delete(sessionID);
          this.postUsage(sessionID);
          if (event.type === "session.compaction.failed" && sessionID === this.sessionID) {
            this.error(new Error(vscode.l10n.t("Compaction failed: {0}", event.data.error.message)));
          }
          if (event.type === "session.compaction.ended" && sessionID === this.sessionID) {
            void this.refreshMessages(sessionID).catch(error => this.error(error));
          }
        }
        if (sessionID !== this.sessionID) continue;
        if (event.type === "session.inbox.enqueued" || event.type === "session.inbox.delivered" ||
            event.type === "session.inbox.cancelled" || event.type === "session.inbox.delivery.changed") {
          void this.refreshInbox(sessionID).catch(error => this.error(error));
        }
        if (activity) this.post({ type: "activity", sessionID, ...activity });
        if (event.type === "session.model.selected") {
          this.sessionModels.set(sessionID, event.data.model);
          this.selectedModel = event.data.model;
          this.postModelSelection();
        } else if (event.type === "session.agent.selected") {
          this.selectedAgent = event.data.agent;
          this.postAgentSelection();
        } else if (event.type === "session.execution.succeeded" || event.type === "session.execution.interrupted" ||
                   event.type === "session.execution.failed" || event.type === "session.inbox.delivered" || event.type === "session.idle" ||
                   (event.type === "session.status" && event.data.status.type === "idle")) {
          void this.refreshMessages(sessionID).catch(error => this.error(error));
        } else if (event.type === "permission.asked" || event.type === "permission.replied") {
          void this.refreshPermissions(sessionID).catch(error => this.error(error));
        } else if (event.type === "form.created" || event.type === "form.replied" || event.type === "form.cancelled") {
          void this.refreshForms(sessionID).catch(error => this.error(error));
        }
      }
    }
  }
}
