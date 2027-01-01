import * as vscode from "vscode";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import type { Endpoint } from "@opencode/client/service";
import { isTestedOpenCodeVersion, openCodeModules, supportsOpenCodeVersion } from "./openCodeGateway.js";

const execFile = promisify(execFileCallback);
const authPattern = /authentication|authenticate|unauthori[sz]ed|forbidden|invalid.{0,20}(?:api.?key|credential|token|auth)|(?:api.?key|credential|token|auth).{0,20}(?:invalid|missing|expired)|no.{0,20}(?:api.?key|credential|token)|not.{0,20}authenticated|login required|auth(?:entication|orization|orisation)?[\s._-]*(?:error|failed|required|missing)/i;
const customEndpointReason = "A custom endpoint is configured. The extension cannot start or stop that service.";

export type EventStreamState = "not started" | "connecting" | "connected" | "reconnecting";
export type CapabilityState = "available" | "unavailable" | "unknown";
export type CapabilityName = "Forms" | "Diffs" | "Message queue";
export type ServicePhase = "connected" | "starting" | "stopping" | "stopped" | "error";
export type ServiceState = ServicePhase | "unmanaged";
export type ServiceHelp = "install" | "diagnostics";
export type ServiceStateView = {
  state: ServiceState;
  action?: "start" | "stop";
  error?: string;
  reason?: string;
  help?: ServiceHelp[];
};

export type ServiceDiagnostics = {
  cliVersion: string;
  sdkVersion: string;
  endpoint?: string;
  serviceVersion?: string;
  connection: "connected" | "not found" | "error";
  eventStream: EventStreamState;
  capabilities: Record<string, CapabilityState>;
  serverCapabilities?: Record<string, unknown>;
  error?: string;
};

function safeEndpoint(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return "invalid endpoint";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Service.ensure spawns the command without shell options. On Windows, .cmd/.bat files
// and the default "opencode" shim require cmd.exe with verbatim quoting, so relay through
// the current Node runtime which is itself safe to spawn.
const cliRelay = [
  'const { spawn } = require("node:child_process");',
  'const [, command, ...args] = process.argv;',
  'const quote = value => `"${String(value).replace(/"/g, \'""\')}"`;',
  'const line = [quote(command), ...args.map(quote)].join(" ");',
  'const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], {',
  '  stdio: "inherit", windowsVerbatimArguments: true, windowsHide: true',
  '});',
  'child.on("error", error => { console.error(error.message); process.exit(1); });',
  'child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));'
].join("\n");

function cliInvocation(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform !== "win32") return { command, args };
  const lower = command.toLowerCase();
  const needsCommandShell = lower === "opencode" || /\.(?:cmd|bat)$/i.test(command) || !/\.[^\\/]+$/.test(lower);
  if (!needsCommandShell) return { command, args };
  return { command: process.execPath, args: ["-e", cliRelay, command, ...args] };
}

export function isProviderAuthenticationError(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  for (let depth = 0; pending.length && depth < 24; depth++) {
    const current = pending.shift();
    if (typeof current === "string") {
      if (authPattern.test(current)) return true;
      continue;
    }
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    for (const key of ["type", "reason", "_tag", "message", "name"]) {
      if (typeof record[key] === "string" && authPattern.test(record[key] as string)) return true;
    }
    for (const key of ["cause", "error", "data", "response", "body", "detail", "details"]) {
      if (record[key] !== undefined) pending.push(record[key]);
    }
  }
  return false;
}

export class ServiceManager implements vscode.Disposable {
  private readonly capabilities = new Map<string, CapabilityState>([
    ["Forms", "unknown"], ["Diffs", "unknown"], ["Message queue", "unknown"]
  ]);
  private readonly listeners = new Set<() => void>();
  private eventStream: EventStreamState = "not started";
  private phase: ServicePhase = "stopped";
  private serviceVersion?: string;
  private stateError?: string;
  private starting?: Promise<Endpoint>;
  private queue: Promise<void> = Promise.resolve();
  private startedByExtension = false;
  private autoStartSuppressed = false;
  private ownedPID?: number;
  private disposed = false;

  constructor(private readonly sdkVersion: string, private readonly output: vscode.OutputChannel) {}

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn("OpenCode Prompt GUI: service listener failed.", error);
      }
    }
  }

  private setPhase(phase: ServicePhase): void {
    const changed = this.phase !== phase;
    this.phase = phase;
    if (changed) this.emit();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private settings() {
    const config = vscode.workspace.getConfiguration("opencodeCompanion");
    return {
      cliPath: config.get<string>("cliPath", "").trim() || "opencode",
      endpoint: config.get<string>("endpoint", "").trim(),
      autoStart: config.get<boolean>("autoStart", false),
      stopOnDeactivate: config.get<boolean>("stopOnDeactivate", false)
    };
  }

  canManageLocalService(): boolean {
    return !this.settings().endpoint;
  }

  getState(): ServiceStateView {
    const customError = this.phase === "error" && this.stateError ? { error: this.stateError } : {};
    if (!this.canManageLocalService()) {
      return {
        state: "unmanaged",
        reason: vscode.l10n.t(customEndpointReason),
        ...(this.phase === "error" && this.stateError
          ? { error: this.stateError, help: ["diagnostics" as const] }
          : {})
      };
    }
    if (this.phase === "connected") {
      return {
        state: "connected", action: "stop",
        ...(this.stateError ? { error: this.stateError, help: ["diagnostics" as const] } : {})
      };
    }
    if (this.phase === "stopped") return { state: "stopped", action: "start" };
    if (this.phase === "error") {
      return {
        state: "error", action: "start", ...customError,
        help: ["install", "diagnostics"]
      };
    }
    return { state: this.phase };
  }

  getVersion(): string | undefined {
    return this.phase === "connected" || this.phase === "error" ? this.serviceVersion : undefined;
  }

  getNotice(): string | undefined {
    if (this.phase !== "connected") return undefined;
    const parts: string[] = [];
    if (this.serviceVersion && !isTestedOpenCodeVersion(this.serviceVersion)) {
      parts.push(vscode.l10n.t(
        "OpenCode service version {0} has not been tested with this extension (tested versions: 2.0.x to 2.3.x). Some features may not work as expected.",
        this.serviceVersion
      ));
    }
    const unavailable = [...this.capabilities.entries()]
      .filter(([, state]) => state === "unavailable")
      .map(([name]) => vscode.l10n.t(name));
    if (unavailable.length) {
      parts.push(vscode.l10n.t("Optional features unavailable with this OpenCode service: {0}.", unavailable.join(", ")));
    }
    return parts.length ? parts.join(" ") : undefined;
  }

  private customEndpoint(value: string): Endpoint {
    let url: URL;
    try {
      url = new URL(value);
    } catch (error) {
      throw new Error(vscode.l10n.t("OpenCode endpoint must be valid HTTP or HTTPS."), { cause: error });
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(vscode.l10n.t("Use an HTTP or HTTPS endpoint."));
    }
    const username = url.username;
    const password = url.password;
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    const base = url.toString().replace(/\/$/, "");
    if (!username && !password) return { url: base };
    if (!username) throw new Error(vscode.l10n.t("Basic authentication requires a username in the endpoint URL."));
    const decode = (text: string) => {
      try { return decodeURIComponent(text); } catch { return text; }
    };
    return { url: base, auth: { type: "basic", username: decode(username), password: decode(password) } };
  }

  private async discover(): Promise<Endpoint | undefined> {
    const settings = this.settings();
    if (settings.endpoint) return this.customEndpoint(settings.endpoint);
    const { Service } = await openCodeModules();
    return Service.discover({ version: supportsOpenCodeVersion });
  }

  private async serverInfo(endpoint: Endpoint) {
    const { OpenCode, Service } = await openCodeModules();
    return OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) }).server.info();
  }

  private async verifyEndpoint(endpoint: Endpoint): Promise<void> {
    try {
      const info = await this.serverInfo(endpoint);
      if (!supportsOpenCodeVersion(info.version)) {
        throw new Error(vscode.l10n.t("OpenCode service version {0} is not supported. Use version 2.0.0 or newer.", info.version));
      }
      this.serviceVersion = info.version;
      this.stateError = undefined;
      this.setPhase("connected");
    } catch (error) {
      this.serviceVersion = undefined;
      this.stateError = errorMessage(error);
      this.setPhase("error");
      throw error;
    }
  }

  private setStopped(): void {
    this.serviceVersion = undefined;
    this.stateError = undefined;
    this.phase = "stopped";
    this.emit();
  }

  async endpointForChat(): Promise<Endpoint | undefined> {
    const found = await this.discover();
    if (found) {
      await this.verifyEndpoint(found);
      return found;
    }
    if (this.settings().autoStart && !this.autoStartSuppressed) return this.start();
    if (this.phase !== "stopped" || this.stateError || this.serviceVersion) this.setStopped();
    return undefined;
  }

  start(): Promise<Endpoint> {
    if (this.settings().endpoint) {
      return Promise.reject(new Error(vscode.l10n.t(customEndpointReason)));
    }
    this.autoStartSuppressed = false;
    if (this.starting) return this.starting;
    this.stateError = undefined;
    if (this.phase !== "stopping") this.setPhase("starting");
    const run = this.enqueue(async () => {
      this.setPhase("starting");
      this.stateError = undefined;
      try {
        const endpoint = await this.startService();
        this.stateError = undefined;
        this.setPhase("connected");
        return endpoint;
      } catch (error) {
        this.serviceVersion = undefined;
        this.stateError = errorMessage(error);
        this.setPhase("error");
        throw error;
      }
    });
    this.starting = run;
    void run.finally(() => { if (this.starting === run) this.starting = undefined; }).catch(() => undefined);
    return run;
  }

  private async startService(): Promise<Endpoint> {
    const settings = this.settings();
    let spawnedByThisCall = false;
    const { Service } = await openCodeModules();
    const invocation = cliInvocation(settings.cliPath, ["serve", "--service", "--hostname", "127.0.0.1", "--port", "0"]);
    const endpoint = await Service.ensure({
      command: [invocation.command, ...invocation.args],
      version: supportsOpenCodeVersion,
      onStart: () => { spawnedByThisCall = true; }
    });
    let info;
    try {
      info = await this.serverInfo(endpoint);
    } catch (error) {
      this.output.appendLine(vscode.l10n.t("The service started, but its process ID could not be recorded: {0}", String(error)));
      return endpoint;
    }
    if (!supportsOpenCodeVersion(info.version)) {
      throw new Error(vscode.l10n.t("OpenCode service version {0} is not supported. Use version 2.0.0 or newer.", info.version));
    }
    this.serviceVersion = info.version;
    if (spawnedByThisCall) {
      this.startedByExtension = true;
      this.ownedPID = info.pid;
    } else if (this.ownedPID !== info.pid) {
      this.startedByExtension = false;
      this.ownedPID = undefined;
    }
    return endpoint;
  }

  stop(): Promise<boolean> {
    if (this.settings().endpoint) {
      return Promise.reject(new Error(vscode.l10n.t(customEndpointReason)));
    }
    return this.enqueue(async () => {
      const previous: ServicePhase = this.phase === "connected" ? "connected" : this.phase === "error" ? "error" : "stopped";
      const previousVersion = this.serviceVersion;
      this.stateError = undefined;
      this.setPhase("stopping");
      try {
        const { Service } = await openCodeModules();
        const endpoint = await Service.discover({ version: supportsOpenCodeVersion });
        if (!endpoint) {
          this.autoStartSuppressed = true;
          this.ownedPID = undefined;
          this.startedByExtension = false;
          this.eventStream = "not started";
          this.setStopped();
          return false;
        }
        await Service.stop({ pty: "handoff" });
        this.autoStartSuppressed = true;
        this.ownedPID = undefined;
        this.startedByExtension = false;
        this.eventStream = "not started";
        this.setStopped();
        return true;
      } catch (error) {
        this.stateError = vscode.l10n.t("Could not stop the OpenCode service: {0}", errorMessage(error));
        this.serviceVersion = previousVersion;
        this.phase = previous;
        this.emit();
        throw new Error(this.stateError, { cause: error });
      }
    });
  }

  async diagnose(): Promise<ServiceDiagnostics> {
    const settings = this.settings();
    let cliVersion = vscode.l10n.t("Could not run the OpenCode CLI.");
    try {
      const invocation = cliInvocation(settings.cliPath, ["--version"]);
      const result = await execFile(invocation.command, invocation.args, { timeout: 5000, windowsHide: true });
      cliVersion = `${result.stdout}${result.stderr}`.trim().split(/\r?\n/, 1)[0] || vscode.l10n.t("Version unavailable");
    } catch (error) {
      const failure = error && typeof error === "object" ? error as { code?: unknown; stderr?: unknown } : undefined;
      const missing = failure?.code === "ENOENT" ||
        /is not recognized|n'est pas reconnu|no se reconoce|nicht erkannt|non riconosciuto/i.test(String(failure?.stderr ?? ""));
      cliVersion = missing ? vscode.l10n.t("CLI not found")
        : vscode.l10n.t("CLI check failed: {0}", error instanceof Error ? error.message : String(error));
    }

    const result: ServiceDiagnostics = {
      cliVersion, sdkVersion: this.sdkVersion, connection: "not found", eventStream: this.eventStream,
      capabilities: Object.fromEntries(this.capabilities)
    };
    try {
      const endpoint = await this.discover();
      if (!endpoint) return result;
      result.endpoint = safeEndpoint(endpoint.url);
      const info = await this.serverInfo(endpoint);
      if (!supportsOpenCodeVersion(info.version)) {
        result.connection = "error";
        result.error = vscode.l10n.t("OpenCode service version {0} is not supported. Use version 2.0.0 or newer.", info.version);
        return result;
      }
      result.connection = "connected";
      result.serviceVersion = info.version;
      if (info.capabilities) result.serverCapabilities = info.capabilities as Record<string, unknown>;
      if (settings.endpoint) result.endpoint = safeEndpoint(settings.endpoint);
    } catch (error) {
      result.connection = "error";
      result.error = error instanceof Error ? error.message : String(error);
    }
    return result;
  }

  noteCapability(name: CapabilityName, state: CapabilityState): void {
    const previous = this.capabilities.get(name);
    if (previous !== state) {
      this.output.appendLine(vscode.l10n.t("{0}: {1}", vscode.l10n.t(name), vscode.l10n.t(state)));
      this.capabilities.set(name, state);
      this.emit();
    } else {
      this.capabilities.set(name, state);
    }
  }

  setEventStream(state: EventStreamState): void {
    if (this.eventStream !== state) this.output.appendLine(vscode.l10n.t("Event stream: {0}", vscode.l10n.t(state)));
    this.eventStream = state;
  }

  async disposeAsync(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.starting) await this.starting.catch(() => undefined);
    if (!this.startedByExtension || !this.ownedPID || !this.settings().stopOnDeactivate || this.settings().endpoint) return;
    try {
      const { Service } = await openCodeModules();
      const endpoint = await Service.discover({ version: supportsOpenCodeVersion });
      if (!endpoint) return;
      const info = await this.serverInfo(endpoint);
      if (info.pid === this.ownedPID) await Service.stop({ pty: "handoff" });
    } catch (error) {
      this.output.appendLine(vscode.l10n.t("Could not stop the managed OpenCode service: {0}", String(error)));
    }
  }

  dispose(): void {
    void this.disposeAsync();
  }
}

export function formatDiagnostics(diagnostics: ServiceDiagnostics): string {
  const lines = [
    vscode.l10n.t("OpenCode CLI: {0}", diagnostics.cliVersion),
    vscode.l10n.t("OpenCode SDK: {0}", diagnostics.sdkVersion),
    vscode.l10n.t("Service: {0}", vscode.l10n.t(diagnostics.connection)),
    vscode.l10n.t("Endpoint: {0}", diagnostics.endpoint ?? vscode.l10n.t("Not detected")),
    vscode.l10n.t("Service version: {0}", diagnostics.serviceVersion ?? vscode.l10n.t("Not detected")),
    vscode.l10n.t("Event stream: {0}", vscode.l10n.t(diagnostics.eventStream)),
    vscode.l10n.t("Observed optional APIs:")
  ];
  for (const [name, state] of Object.entries(diagnostics.capabilities)) {
    lines.push(`  ${vscode.l10n.t(name)}: ${vscode.l10n.t(state)}`);
  }
  if (diagnostics.serverCapabilities) lines.push(vscode.l10n.t("Server capabilities: {0}", JSON.stringify(diagnostics.serverCapabilities)));
  if (diagnostics.error) lines.push(vscode.l10n.t("Error: {0}", diagnostics.error.replace(/https?:\/\/[^\s]+/g, value => safeEndpoint(value))));
  return lines.join("\n");
}
