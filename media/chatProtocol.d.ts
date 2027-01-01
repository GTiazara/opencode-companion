export type ToolPart = {
  type: "tool"; id: string; name?: string; state?: "preparing" | "running" | "succeeded" | "failed";
  input?: string; output?: string; error?: string;
};
export type Part = { type: "text" | "reasoning"; ordinal: number; text: string; complete?: boolean } | ToolPart;
export type ChatMessage = { id: string; role: "user"; text: string } |
  { id: string; role: "assistant"; parts: Part[]; duration?: number };
export type Execution = {
  state: "running" | "retrying" | "finished" | "interrupted" | "failed";
  started?: number; ended?: number; detail?: string;
};
type Session = { sessionID: string };
export type Agent = { name: string; label: string; description?: string };
export type ChangedFile = { path: string; additions: number; deletions: number; textDiff: boolean; ignored?: boolean };
export type ReviewFile = ChangedFile & {
  status: "added" | "modified" | "deleted";
  complete: boolean;
  reviewed: boolean;
  restoreAvailable: boolean;
  undoable?: boolean;
  blocks: { id: string; line: number; additions: number; deletions: number; reviewed: boolean }[];
};
export type FormField = {
  key: string; type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external";
  title?: string; description?: string; required?: boolean; hidden?: boolean; default?: string | number | boolean | string[];
  placeholder?: string; options?: { value: string; label: string; description?: string }[];
  pattern?: string;
  format?: "date" | "date-time" | "email" | "uri"; minimum?: number; maximum?: number; minLength?: number; maxLength?: number;
  minItems?: number; maxItems?: number; custom?: boolean; url?: string;
  when?: { key: string; op: "eq" | "neq"; value: string | number | boolean }[];
};
export type FormAnswer = Record<string, string | number | boolean | string[]>;

export type Incoming =
  | { type: "ready"; sessionID?: string }
  | { type: "refresh" | "new" | "loadMoreSessions" }
  | { type: "archivedSessions"; archived?: boolean }
  | ({ type: "select" | "delete" | "stop" | "rename" | "archive" | "unarchive" | "fork" | "compact" | "exportMarkdown" } & Session)
  | { type: "saveDraft"; text: string; sessionID?: string }
  | ({ type: "editMessage"; messageID: string } & Session)
  | { type: "searchSessions"; query: string }
  | ({ type: "retry"; messageID: string } & Session)
  | ({ type: "model"; modelKey: string } & Session)
  | ({ type: "agent"; agentName: string } & Session)
  | { type: "send"; text: string; attachmentIDs: string[]; sessionID?: string; delivery?: "queue" | "steer" }
  | { type: "searchCommands"; query: string }
  | ({ type: "loadReview"; background?: boolean } & Session)
  | ({ type: "reviewDecision"; path: string; target: "file" | "block"; id: string; reviewed: boolean } & Session)
  | ({ type: "reviewAll"; reviewed: boolean } & Session)
  | ({ type: "undoReviewFile"; path: string } & Session)
  | ({ type: "undoReviewBlock"; path: string; blockID: string } & Session)
  | ({ type: "restoreReviewFile"; path: string } & Session)
  | ({ type: "openReview" } & Session)
  | ({ type: "openReviewFile"; path: string } & Session)
  | ({ type: "cancelInbox"; inboxID: string } & Session)
  | { type: "copy"; text: string }
  | { type: "openLink"; url: string }
  | { type: "openFile"; path: string; line: number }
  | ({ type: "attachActive" | "terminalOutput" } & Session)
  | ({ type: "responseChanges"; messageID: string } & Session)
  | ({ type: "openChange"; messageID: string; path: string } & Session)
  | ({ type: "changeTurn"; messageID: string; action: "undo" | "restore" } & Session)
  | { type: "searchFiles"; query: string }
  | ({ type: "attachWorkspaceFile"; path: string } & Session)
  | ({ type: "attachDroppedFile"; name: string; mimeType: string; data: string } & Session)
  | ({ type: "attachDroppedUris"; uris: string[] } & Session)
  | { type: "removeAttachment"; id: string }
  | { type: "permission"; requestID: string; decision: "once" | "always" | "reject";
      scope?: "session" | "workspace"; sessionID?: string }
  | ({ type: "formReply"; formID: string; answer: FormAnswer } & Session)
  | ({ type: "formCancel"; formID: string } & Session)
  | { type: "service"; action: "start" | "stop" }
  | { type: "serviceHelp"; action: "install" | "diagnostics" };

export type Outgoing =
  | { type: "status" | "error"; message: string }
  | { type: "settings"; reviewBehavior: "automatic" | "on-demand" }
  | { type: "sessions"; sessions: { id: string; title: string; attention?: boolean }[]; truncated: boolean;
      query?: string; archived?: boolean }
  | ({ type: "sessionAttention"; attention: boolean } & Session)
  | ({ type: "archivedChanged"; archived: boolean } & Session)
  | ({ type: "usage"; tokens: number; cost: number; context?: number; contextLimit?: number; compacting: boolean } & Session)
  | ({ type: "draft"; text: string; attachments?: { id: string; label: string }[] } & Session)
  | { type: "agents"; agents: Agent[] }
  | { type: "models"; models: { key: string; name: string; id: string; providerID: string; variant?: string }[] }
  | { type: "modelSelection"; key: string; label: string }
  | { type: "serviceState"; state: "connected" | "starting" | "stopping" | "stopped" | "error" | "unmanaged";
      action?: "start" | "stop"; error?: string; reason?: string; help?: ("install" | "diagnostics")[] }
  | { type: "serviceNotice"; message?: string }
  | { type: "agentSelection"; name: string; label: string }
  | { type: "fileSuggestions"; query: string; paths: string[] }
  | { type: "commandSuggestions"; query: string; commands: { name: string; description?: string }[] }
  | ({ type: "inbox"; supported: boolean; items: { id: string; text: string; delivery: "queue" | "steer" }[] } & Session)
  | { type: "attachmentAdded"; id: string; label: string; kind: "file" | "terminal"; source?: "explorer" }
  | { type: "attachmentRemoved"; id: string }
  | { type: "attachmentsCleared" | "attachmentFailed" | "terminalCaptureStarted" }
  | { type: "permissions"; sessionID?: string; permissions: { id: string; action: string; resources: string[]; message?: string | null }[] }
  | ({ type: "forms"; supported: boolean; forms: { id: string; title: string; fields: FormField[] }[] } & Session)
  | ({ type: "selected"; title: string; preserveAttachments?: boolean; archived?: boolean } & Session)
  | ({ type: "deleted" } & Session)
  | ({ type: "renamed"; title: string } & Session)
  | ({ type: "messages"; messages: ChatMessage[]; retryID?: string; changeIDs?: string[];
      turnChange?: { messageID: string; action: "undo" | "restore" } } & Session)
  | ({ type: "responseChanges"; messageID: string; files: ChangedFile[] } & Session)
  | ({ type: "conversationChanges"; files: ReviewFile[] } & Session)
  | ({ type: "reviewActionFinished" } & Session)
  | ({ type: "reviewLoadFailed"; message: string } & Session)
  | ({ type: "turnChangeFinished" } & Session)
  | ({ type: "activity"; id: string; part: Part; append?: boolean } & Session)
  | ({ type: "execution"; execution?: Execution; stopping: boolean; canStop: boolean } & Session)
  | ({ type: "sent"; text: string; retry: boolean } & Session)
  | { type: "modelChanged" | "modelChangeFailed" | "agentChanged" | "agentChangeFailed" |
      "deleteFinished" | "renameFinished" | "sessionActionFinished" | "sendFailed" | "copied" };

export function isIncoming(value: unknown): value is Incoming;
export function isOutgoing(value: unknown): value is Outgoing;
