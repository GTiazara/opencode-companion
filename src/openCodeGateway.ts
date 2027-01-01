import type { OpenCodeClient, ModelRef, PermissionRequest, SessionPromptInput } from "@opencode/client";
import type { Endpoint } from "@opencode/client/service";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

// @opencode/client is ESM-only while the extension is compiled to CommonJS.
// Load it with dynamic import() so Node does not emit a static require().
type OpenCodeModules = {
  OpenCode: typeof import("@opencode/client").OpenCode;
  Service: typeof import("@opencode/client/service").Service;
  fallback: typeof import("@opencode/client/service").fallback;
};
let openCodeModulesPromise: Promise<OpenCodeModules> | undefined;
export function openCodeModules(): Promise<OpenCodeModules> {
  return openCodeModulesPromise ??= Promise.all([import("@opencode/client"), import("@opencode/client/service")])
    .then(([client, service]) => ({ OpenCode: client.OpenCode, Service: service.Service, fallback: service.fallback }))
    .catch(error => { openCodeModulesPromise = undefined; throw error; });
}

type LegacyServiceRegistration = {
  version: string;
  url: string;
  pid: number;
  password?: string;
};

// Larger values can overflow Git's hunk merging and duplicate entire files in OpenCode's patch.
const fullDiffContext = 1_000_000;

export function isMissingApi(error: unknown, ...otherStatuses: number[]): boolean {
  if (!(error instanceof Error) || error.name !== "ClientError") return false;
  if (error.cause && typeof error.cause === "object" && "status" in error.cause &&
      typeof error.cause.status === "number" &&
      (error.cause.status === 404 || otherStatuses.includes(error.cause.status))) return true;
  // Plain-text 404 responses from older services have no JSON status in the SDK error.
  return otherStatuses.length === 0 && "reason" in error && error.reason === "UnsupportedContentType";
}

function missingPermissionApi(message: string): Error {
  const error = new Error(message);
  error.name = "ClientError";
  (error as Error & { cause?: unknown }).cause = { status: 404 };
  return error;
}

function isLegacyServiceRegistration(value: unknown): value is LegacyServiceRegistration {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    "version" in value && typeof value.version === "string" &&
    "url" in value && typeof value.url === "string" &&
  "pid" in value && typeof value.pid === "number" && Number.isSafeInteger(value.pid) && value.pid > 0 &&
    (!("password" in value) || typeof value.password === "string");
}

async function discoverLegacyEndpoint(file: string) {
  const contents = await readFile(file, "utf8").catch(error => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!contents) return undefined;
  let registration: unknown;
  try {
    registration = JSON.parse(contents);
  } catch {
    return undefined;
  }
  if (!isLegacyServiceRegistration(registration) || !supportsOpenCodeVersion(registration.version)) return undefined;
  let url: URL;
  try {
    url = new URL(registration.url);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  try {
    process.kill(registration.pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return undefined;
    if (!(error instanceof Error && "code" in error && error.code === "EPERM")) throw error;
  }
  return {
    url: registration.url,
    auth: registration.password
      ? { type: "basic" as const, username: "opencode", password: registration.password }
      : undefined
  };
}

export function supportsOpenCodeVersion(version: string): boolean {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
  if (!match) return false;
  return BigInt(match[1]!) >= 2n;
}

export function isTestedOpenCodeVersion(version: string): boolean {
  if (!supportsOpenCodeVersion(version)) return false;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  return BigInt(match[1]!) === 2n && BigInt(match[2]!) <= 3n;
}

export class OpenCodeGateway {
  constructor(private readonly sdk: OpenCodeClient, private readonly directory: string) {}

  static async fromEndpoint(endpoint: Endpoint, directory: string): Promise<OpenCodeGateway> {
    const { OpenCode, Service } = await openCodeModules();
    return new OpenCodeGateway(OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) }), directory);
  }

  static async discover(directory: string): Promise<OpenCodeGateway | undefined> {
    const { OpenCode, Service, fallback } = await openCodeModules();
    const endpoint = await Service.discover({ version: supportsOpenCodeVersion }) ??
      await discoverLegacyEndpoint(fallback());
    if (endpoint) return new OpenCodeGateway(OpenCode.make({
      baseUrl: endpoint.url, headers: Service.headers(endpoint)
    }), directory);
  }

  listSessions(search?: string, cursor?: string, archived = false) {
    return this.sdk.session.list({
      directory: this.directory, parentID: null, archived, limit: 100, order: "desc",
      ...(search ? { search } : {}), ...(cursor ? { cursor } : {})
    });
  }

  listModels() {
    const location = { directory: this.directory };
    return Promise.all([this.sdk.model.list({ location, types: ["chat"] }), this.sdk.model.default({ location })]);
  }

  listAgents() {
    return this.sdk.agent.list({ location: { directory: this.directory } });
  }

  listCommands() {
    return this.sdk.command.list({ location: { directory: this.directory } });
  }

  listMessages(sessionID: string, cursor?: string) {
    return this.sdk.message.list(cursor ? { sessionID, cursor } : { sessionID, limit: 100, order: "asc" });
  }

  async latestPromptID(sessionID: string): Promise<string | undefined> {
    let cursor: string | undefined;
    do {
      const page = await this.sdk.message.list(cursor ? { sessionID, cursor } : { sessionID, limit: 100, order: "desc" });
      const prompt = page.data.find(message => message.type === "user");
      if (prompt) return prompt.id;
      cursor = page.cursor.next ?? undefined;
    } while (cursor);
  }

  async sessionDiff(sessionID: string, from: string, to: string) {
    try {
      return await this.sdk.session.diff({ sessionID, from, to, context: fullDiffContext });
    } catch (error) {
      // On the diff route the SDK decodes JSON 404s as NotFoundError, and plain 404s without a status.
      if (isMissingApi(error, 405, 501) || (error instanceof Error && (error.name === "NotFoundError" ||
          (error.name === "ClientError" && "reason" in error && error.reason === "UnsupportedContentType")))) {
        console.warn("OpenCode Prompt GUI: file diffs unavailable.", error);
        return null;
      }
      throw error;
    }
  }
  getSession(sessionID: string) { return this.sdk.session.get({ sessionID }); }
  stageRevert(sessionID: string, messageID: string) { return this.sdk.session.revert.stage({ sessionID, messageID, files: true }); }
  restoreRevert(sessionID: string) { return this.sdk.session.revert.clear({ sessionID }); }

  async activeSessions() {
    try {
      return await this.sdk.session.active();
    } catch (error) {
      if (isMissingApi(error)) {
        console.warn("OpenCode Prompt GUI: active session lookup not supported.");
        return null;
      }
      throw error;
    }
  }

  createSession(model?: ModelRef, agent?: string) {
    return this.sdk.session.create({ location: { directory: this.directory }, model, agent });
  }
  removeSession(sessionID: string) { return this.sdk.session.remove({ sessionID }); }
  renameSession(sessionID: string, title: string) { return this.sdk.session.update({ sessionID, title }); }
  archiveSession(sessionID: string, archived = true) { return this.sdk.session.update({ sessionID, archived }); }
  forkSession(sessionID: string, before?: string) {
    return this.sdk.session.fork({ sessionID, ...(before ? { before } : {}) });
  }
  compactSession(sessionID: string) { return this.sdk.session.compact({ sessionID }); }
  switchAgent(sessionID: string, agent: string) { return this.sdk.session.switchAgent({ sessionID, agent }); }
  prompt(sessionID: string, text: string, files?: SessionPromptInput["files"], delivery?: "queue" | "steer") {
    return this.sdk.session.prompt({ sessionID, text, ...(files?.length ? { files } : {}), ...(delivery ? { delivery } : {}) });
  }
  command(sessionID: string, name: string, text: string, files?: SessionPromptInput["files"], delivery?: "queue" | "steer") {
    return this.sdk.session.command({ sessionID, name, text, ...(files?.length ? { files } : {}), ...(delivery ? { delivery } : {}) });
  }
  listInbox(sessionID: string) { return this.sdk.session.inbox.list({ sessionID }); }
  cancelInbox(sessionID: string, inboxID: string) { return this.sdk.session.inbox.cancel({ sessionID, inboxID }); }
  interrupt(sessionID: string) { return this.sdk.session.interrupt({ sessionID }); }
  switchModel(sessionID: string, model: ModelRef) { return this.sdk.session.switchModel({ sessionID, model }); }
  listPermissions(sessionID: string) { return this.sdk.permission.list({ sessionID }); }
  replyPermission(sessionID: string, requestID: string, decision: "once" | "always" | "reject") {
    if (typeof this.sdk.permission?.reply !== "function") {
      throw missingPermissionApi("Permission replies are not supported by this OpenCode service.");
    }
    return this.sdk.permission.reply({ sessionID, requestID, decision });
  }
  async saveSessionPermission(sessionID: string, request: PermissionRequest) {
    const get = this.sdk.session?.get;
    const update = this.sdk.session?.update;
    if (typeof get !== "function" || typeof update !== "function" || typeof this.sdk.permission?.reply !== "function") {
      throw missingPermissionApi("Session permissions are not supported by this OpenCode service.");
    }
    const session = await get({ sessionID });
    const resources = request.save ?? request.resources;
    const existing = session?.permissions ?? [];
    const permissions = [
      ...existing.filter(rule => !(rule.action === request.action && resources.includes(rule.resource))),
      ...resources.map(resource => ({ action: request.action, resource, effect: "allow" as const }))
    ];
    await update({ sessionID, permissions });
  }
  listForms(sessionID: string) {
    const form = this.sdk.session.form;
    if (!form?.list) {
      const error = new Error("Interactive forms are not supported by this OpenCode service.");
      error.name = "ClientError";
      (error as Error & { cause?: unknown }).cause = { status: 404 };
      throw error;
    }
    return form.list({ sessionID });
  }
  replyForm(sessionID: string, formID: string, answer: Record<string, string | number | boolean | string[]>) {
    return this.sdk.session.form.reply({ sessionID, formID, answer });
  }
  cancelForm(sessionID: string, formID: string) {
    return this.sdk.session.form.cancel({ sessionID, formID });
  }

  subscribe(signal: AbortSignal) { return this.sdk.event.subscribe({ signal }); }

  probeCapabilities(): Record<"Forms" | "Diffs" | "Message queue", boolean> {
    return {
      Forms: typeof this.sdk.session?.form?.list === "function",
      Diffs: typeof this.sdk.session?.diff === "function",
      "Message queue": typeof this.sdk.session?.inbox?.list === "function"
    };
  }
}

export async function* subscribeWithReconnect(
  current: () => OpenCodeGateway, reconnect: () => Promise<void>, signal: AbortSignal
) {
  let retry = false;
  while (!signal.aborted) {
    try {
      if (retry) await reconnect();
      for await (const event of current().subscribe(signal)) {
        if (signal.aborted) return;
        yield { type: "event" as const, event };
      }
      if (signal.aborted) return;
      yield { type: "disconnected" as const };
    } catch (error) {
      if (signal.aborted) return;
      yield { type: "disconnected" as const, error };
    }
    retry = true;
    try {
      await setTimeout(3000, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
