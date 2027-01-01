(function () {
  const string = value => typeof value === "string";
  const boolean = value => typeof value === "boolean";
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const optional = check => value => value === undefined || check(value);
  const array = check => value => Array.isArray(value) && value.every(check);
  const oneOf = (...values) => value => values.includes(value);
  const shape = fields => value => value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(fields).every(([key, check]) => check(value[key]));
  const formAnswerValue = value => string(value) || typeof value === "boolean" || Number.isFinite(value) || array(string)(value);
  const formAnswer = value => shape(Object.fromEntries(Object.keys(value ?? {}).map(key => [key, formAnswerValue])))(value);
  const formField = shape({ key: string, type: oneOf("string", "number", "integer", "boolean", "multiselect", "external"),
    title: optional(string), description: optional(string), required: optional(boolean), hidden: optional(boolean),
    default: optional(formAnswerValue), placeholder: optional(string), pattern: optional(string), options: optional(array(shape({
      value: string, label: string, description: optional(string)
    }))), minimum: optional(Number.isFinite), maximum: optional(Number.isFinite), minLength: optional(count),
    maxLength: optional(count), minItems: optional(count), maxItems: optional(count), format: optional(oneOf("date", "date-time", "email", "uri")),
    custom: optional(boolean), url: optional(string), when: optional(array(shape({
      key: string, op: oneOf("eq", "neq"), value: value => string(value) || Number.isFinite(value) || boolean(value)
    }))) });
  const session = { sessionID: string };
  const text = { text: string };
  const empty = {};
  const part = value => (value?.type === "tool" ? shape({
    id: string, name: optional(string), state: optional(oneOf("preparing", "running", "succeeded", "failed")),
    input: optional(string), output: optional(string), error: optional(string)
  }) : shape({
    type: oneOf("text", "reasoning"), ordinal: Number.isInteger, text: string, complete: optional(boolean)
  }))(value);
  const chatMessage = value => (value?.role === "user" ? shape({ id: string, ...text }) : shape({
    role: oneOf("assistant"), id: string, parts: array(part), duration: optional(Number.isFinite)
  }))(value);

  const incoming = {
    ready: { sessionID: optional(string) }, refresh: empty, new: empty, loadMoreSessions: empty,
    select: session, delete: session, stop: session, rename: session,
    archive: session, unarchive: session, fork: session, compact: session, exportMarkdown: session,
    archivedSessions: { archived: optional(boolean) },
    saveDraft: { ...text, sessionID: optional(string) },
    editMessage: { ...session, messageID: string }, searchSessions: { query: string },
    retry: { ...session, messageID: string }, model: { ...session, modelKey: string },
    agent: { ...session, agentName: string },
    send: { ...text, attachmentIDs: array(string), sessionID: optional(string), delivery: optional(oneOf("queue", "steer")) },
    searchCommands: { query: string }, cancelInbox: { ...session, inboxID: string },
    loadReview: { ...session, background: optional(boolean) }, reviewDecision: { ...session, path: string, target: oneOf("file", "block"),
      id: string, reviewed: boolean }, reviewAll: { ...session, reviewed: boolean },
    undoReviewFile: { ...session, path: string },
    undoReviewBlock: { ...session, path: string, blockID: string }, restoreReviewFile: { ...session, path: string },
    openReview: session, openReviewFile: { ...session, path: string },
    copy: text, openLink: { url: string }, openFile: { path: string, line: Number.isInteger },
    attachActive: session, searchFiles: { query: string },
    responseChanges: { ...session, messageID: string },
    openChange: { ...session, messageID: string, path: string },
    changeTurn: { ...session, messageID: string, action: oneOf("undo", "restore") },
    attachWorkspaceFile: { ...session, path: string },
    attachDroppedFile: { ...session, name: string, mimeType: string, data: string },
    attachDroppedUris: { ...session, uris: array(string) },
    removeAttachment: { id: string }, terminalOutput: session,
    permission: { requestID: string, decision: oneOf("once", "always", "reject"),
      scope: optional(oneOf("session", "workspace")), sessionID: optional(string) },
    formReply: { ...session, formID: string, answer: formAnswer },
    formCancel: { ...session, formID: string },
    service: { action: oneOf("start", "stop") },
    serviceHelp: { action: oneOf("install", "diagnostics") }
  };
  const outgoing = {
    status: { message: string }, error: { message: string },
    settings: { reviewBehavior: oneOf("automatic", "on-demand") },
    sessions: { sessions: array(shape({ id: string, title: string, attention: optional(boolean) })), truncated: boolean,
      query: optional(string), archived: optional(boolean) },
    sessionAttention: { ...session, attention: boolean },
    archivedChanged: { ...session, archived: boolean },
    usage: { ...session, tokens: count, cost: value => Number.isFinite(value) && value >= 0,
      context: optional(count), contextLimit: optional(count), compacting: boolean },
    draft: { ...session, ...text, attachments: optional(array(shape({ id: string, label: string }))) },
    agents: { agents: array(shape({ name: string, label: string, description: optional(string) })) },
    models: { models: array(shape({ id: string, key: string, providerID: string, name: string, variant: optional(string) })) },
    modelSelection: { key: string, label: string },
    serviceState: { state: oneOf("connected", "starting", "stopping", "stopped", "error", "unmanaged"),
      action: optional(oneOf("start", "stop")), error: optional(string), reason: optional(string),
      help: optional(array(oneOf("install", "diagnostics"))) },
    serviceNotice: { message: optional(string) },
    agentSelection: { name: string, label: string },
    fileSuggestions: { query: string, paths: array(string) },
    commandSuggestions: { query: string, commands: array(shape({ name: string, description: optional(string) })) },
    inbox: { ...session, supported: boolean, items: array(shape({
      id: string, text: string, delivery: oneOf("queue", "steer")
    })) },
    attachmentAdded: { id: string, label: string, kind: oneOf("file", "terminal"), source: optional(oneOf("explorer")) },
    attachmentRemoved: { id: string },
    attachmentsCleared: empty, attachmentFailed: empty,
    terminalCaptureStarted: empty,
    permissions: { sessionID: optional(string), permissions: array(shape({
      id: string, action: string, resources: array(string), message: optional(value => value === null || string(value))
    })) },
    forms: { ...session, supported: boolean, forms: array(shape({ id: string, title: string, fields: array(formField) })) },
    selected: { ...session, title: string, preserveAttachments: optional(boolean), archived: optional(boolean) },
    deleted: session, renamed: { ...session, title: string },
    messages: { ...session, messages: array(chatMessage), retryID: optional(string), changeIDs: optional(array(string)),
      turnChange: optional(shape({ messageID: string, action: oneOf("undo", "restore") })) },
    responseChanges: { ...session, messageID: string, files: array(shape({
      path: string, additions: count, deletions: count, textDiff: boolean, ignored: optional(boolean)
    })) },
    conversationChanges: { ...session, files: array(shape({
      path: string, status: oneOf("added", "modified", "deleted"), additions: count, deletions: count,
      textDiff: boolean, complete: boolean, reviewed: boolean, restoreAvailable: boolean,
      ignored: optional(boolean), undoable: optional(boolean), blocks: array(shape({
        id: string, line: value => count(value) && value > 0, additions: count, deletions: count, reviewed: boolean
      }))
    })) },
    reviewActionFinished: session, reviewLoadFailed: { ...session, message: string },
    turnChangeFinished: session,
    activity: { ...session, id: string, part, append: optional(boolean) },
    execution: { ...session, stopping: boolean, canStop: boolean, execution: optional(shape({
      state: oneOf("running", "retrying", "finished", "interrupted", "failed"),
      started: optional(Number.isFinite), ended: optional(Number.isFinite), detail: optional(string)
    })) },
    sent: { ...session, ...text, retry: boolean },
    modelChanged: empty, modelChangeFailed: empty, agentChanged: empty, agentChangeFailed: empty,
    deleteFinished: empty, renameFinished: empty, sessionActionFinished: empty, sendFailed: empty, copied: empty
  };
  const check = (variants, value) => typeof value?.type === "string" && Object.hasOwn(variants, value.type) &&
    shape(variants[value.type])(value);
  const protocol = {
    isIncoming: value => check(incoming, value),
    isOutgoing: value => check(outgoing, value)
  };
  if (typeof module === "object" && module.exports) module.exports = protocol;
  else globalThis.chatProtocol = protocol;
}());
