const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

class Element {
  constructor() {
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    const classes = new Set();
    this.classList = {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name)
    };
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  click() { if (!this.disabled) this.listeners.click?.(); }
  addEventListener(type, fn) {
    const previous = this.listeners[type];
    this.listeners[type] = previous ? (...args) => { previous(...args); fn(...args); } : fn;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
    }
  }
  add(node) { this.append(node); }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...nodes.flatMap(node => node.fragment ? node.children : [node]));
  }
  insertBefore(node, reference) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const index = reference === null ? this.children.length : this.children.indexOf(reference);
    node.parentNode = this;
    this.children.splice(index < 0 ? this.children.length : index, 0, node);
    return node;
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    node.parentNode = null;
    return node;
  }
  querySelector() { return this.children[1]; }
  requestSubmit() { this.listeners.submit({ preventDefault() {} }); }
  setRangeText(value, start, end) {
    this.value = `${this.value.slice(0, start)}${value}${this.value.slice(end)}`;
    this.selectionStart = this.selectionEnd = start + value.length;
  }
  focus() {}
}

function setup(locale = "en", reviewBehavior = "automatic") {
  const ids = ["models", "history-menu", "history-button", "history-list", "history-delete-icon",
    "agent-menu", "agent-picker", "agent-name", "agent-list", "mode-build", "mode-plan",
    "conversation-title", "messages", "permissions", "forms", "status", "history-note", "error", "input", "submit", "stop", "steer", "inbox",
    "execution", "execution-status", "execution-time", "new", "refresh", "delete", "rename", "more-menu", "form",
    "welcome", "jump", "retry", "turn-change", "review-menu", "review-button", "review-files", "open-review-all",
    "quick-review", "quick-review-toggle", "quick-review-summary", "quick-review-totals", "quick-review-files",
    "quick-review-keep", "quick-review-open",
    "copy-status", "attachments", "attachment-status",
    "context-menu", "attach-active", "attach-files", "attach-terminal", "file-picker", "file-suggestions",
    "fork", "compact", "export", "archive", "history-search", "history-archived-toggle", "history-more", "usage",
    "service-toggle", "service-notice", "service-error", "service-error-text", "service-install", "service-diagnostics"];
  const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
  elements["history-delete-icon"].content = { cloneNode: () => new Element() };
  elements["file-suggestions"].hidden = true;
  elements["attachment-status"].hidden = true;
  elements["quick-review"].hidden = true;
  const posted = [];
  const listeners = new Map();
  const captures = new Map();
  const document = {
    documentElement: { lang: locale },
    body: { dataset: { reviewBehavior } },
    getElementById: id => elements[id],
    createElement: () => new Element(),
    createDocumentFragment: () => Object.assign(new Element(), { fragment: true })
  };
  class Option extends Element {
    constructor(text, value) { super(); this.textContent = text; this.value = value; }
  }
  const translations = locale === "fr" ? require("../l10n/bundle.l10n.fr.json") : {};
  const translate = value => translations[value] ?? value;
  const chatL10n = Object.fromEntries(Object.entries({
    newConversation: "New conversation", emptyHistory: "No conversations yet.", noAgent: "No agent available",
    attentionRequired: "Action required",
    deleteFromHistory: "Delete conversation: {0}",
    unarchiveFromHistory: "Unarchive conversation: {0}",
    archived: "Archived", showArchived: "Show archived conversations", showRecent: "Show recent conversations",
    loadMoreSessions: "Load more conversations", archive: "Archive conversation",
    unarchive: "Unarchive conversation",
    removeAttachment: "Remove attachment: {0}", noFilesFound: "No matching workspace files.",
    noAgents: "No agents available", noModelSelected: "No model selected",
    noModels: "No models available", unavailableModel: "{0} (unavailable)", you: "You",
    permissionRequested: "Permission requested: {0}", allowOnce: "Allow once",
    alwaysAllowSession: "Always allow in this session", alwaysAllowWorkspace: "Always allow in this workspace",
    reject: "Reject",
    agentQuestions: "Questions from the agent", submitAnswers: "Submit answers", cancelQuestion: "Cancel question",
    required: "Required", customAnswer: "Other", selectAtLeast: "Select at least {0} options.",
    selectAtMost: "Select at most {0} options.",
    running: "Running", retrying: "Retrying", finished: "Completed", interrupted: "Interrupted",
    reasoning: "Reasoning provided by the model", preparing: "Preparing", succeeded: "Succeeded", failed: "Failed",
    toolInput: "Input", toolOutput: "Output", truncated: "Truncated", duration: "Duration: {0}",
    droppedFileTooLarge: "Dropped files must be non-empty and no larger than 1 MB.",
    droppedFileReadFailed: "Could not read the dropped file.",
    send: "Send", queue: "Queue", steer: "Steer", cancelQueued: "Cancel queued message", noCommands: "No matching commands.",
    invalidUpdate: "Invalid chat update.",
    reviewChanges: "Review conversation changes", openAllChanges: "Open all complete diffs",
    quickReviewOne: "1 file changed", quickReviewMany: "{0} files changed",
    quickReviewKeepAll: "Keep all", quickReviewAllReviewed: "All reviewed",
    quickReviewKeepAllDetail: "Mark all files and blocks as reviewed", quickReviewOpen: "Open diffs",
    quickReviewExpand: "Expand changed files", quickReviewCollapse: "Collapse changed files",
    loadingChanges: "Loading changes...", noConversationChanges: "No changes in this conversation.",
    added: "Added", modified: "Modified", deleted: "Deleted", openFileDiff: "Open file diff",
    incompleteDiff: "The full diff is unavailable.", noTextDiff: "No text diff is available.",
    ignoredByGit: "Ignored by Git",
    blockSummary: "Line {0} (+{1} / −{2})", keep: "Keep", reviewed: "Reviewed",
    markFileReviewed: "Mark file as reviewed: {0}", markFileUnreviewed: "Mark file as not reviewed: {0}",
    markBlockReviewed: "Mark block as reviewed: {0}, {1}",
    markBlockUnreviewed: "Mark block as not reviewed: {0}, {1}",
    undoFileChanges: "Undo file changes", undoFileChangesFor: "Undo file changes: {0}",
    restoreFileChanges: "Restore file changes", restoreFileChangesFor: "Restore file changes: {0}",
    undoBlockChanges: "Undo block changes", undoBlockChangesFor: "Undo block changes: {0}, {1}",
    usageTokens: "{0} tokens", usageContext: "Context: {0}", usageContextLimit: "Context: {0} / {1} ({2})",
    compacting: "Compacting...", editMessage: "Edit", noHistoryMatches: "No matching conversations.",
    serviceStart: "Start the OpenCode service", serviceStop: "Stop the OpenCode service",
    serviceStarting: "Starting the OpenCode service", serviceStopping: "Stopping the OpenCode service",
    serviceUnmanaged: "OpenCode service is managed externally", serviceInstall: "Install OpenCode CLI",
    serviceDiagnostics: "Show diagnostics"
  }).map(([key, value]) => [key, translate(value)]));
  let time = 15000;
  let tick;
  let frame;
  const context = {
    chatProtocol: require("../media/chatProtocol.js"),
    transcriptState: require("../media/transcriptState.js"),
    document, Option, chatL10n, acquireVsCodeApi: () => ({
      postMessage: value => posted.push(value), getState() {}, setState() {}
    }),
    renderChatMarkdown: value => Object.assign(new Element(), { textContent: value }),
    Date: { now: () => time }, setInterval: fn => { tick = fn; }, clearInterval: () => { tick = undefined; },
    requestAnimationFrame: fn => { frame = fn; return 1; },
    window: { addEventListener: (type, listener, capture = false) => { listeners.set(type, listener); captures.set(type, Boolean(capture)); } },
    setTimeout, clearTimeout, btoa
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../media/chat.js"), "utf8"), context);
  return {
    elements, posted, captures, advance: ms => { time += ms; tick?.(); },
    receive: data => { listeners.get("message")({ data }); const paint = frame; frame = undefined; paint?.(); },
    keydown: event => listeners.get("keydown")(event),
    dispatchWindow: (type, event) => listeners.get(type)(event)
  };
}

function activity(receive, part, append = false, sessionID = "s1") {
  receive({ type: "activity", sessionID, id: "m1", part, append });
}

test("streaming is rendered as text and reconciled with persisted messages", () => {
  const { elements, receive } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  assert.equal(elements.welcome.hidden, false);
  activity(receive, { type: "text", ordinal: 0, text: "<script>" }, true);
  activity(receive, { type: "text", ordinal: 0, text: "bonjour" }, true);
  assert.equal(elements.messages.children[0].children[1].textContent, "<script>bonjour");
  assert.equal(elements.welcome.hidden, true);
  receive({ type: "messages", sessionID: "s1", messages: [{
    id: "m1", role: "assistant", parts: [{ type: "text", ordinal: 0, text: "<script>bonjour", complete: true }]
  }] });
  assert.equal(elements.messages.children.length, 1);
  assert.equal(elements.messages.children[0].children[1].textContent, "<script>bonjour");
  receive({ type: "selected", sessionID: "s2", title: "Conversation 2" });
  assert.equal(elements.messages.children.length, 0);
  assert.equal(elements.welcome.hidden, false);
});

test("malformed updates and late streams from another conversation do not touch the transcript", () => {
  const { elements, receive } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  receive({ type: "activity", sessionID: "s1", id: "m1", part: { type: "text", text: "no ordinal" } });
  assert.equal(elements.error.textContent, "Invalid chat update.");
  assert.equal(elements.messages.children.length, 0);
  receive({ type: "selected", sessionID: "s2", title: "Conversation 2" });
  activity(receive, { type: "text", ordinal: 0, text: "late" }, true, "s1");
  assert.equal(elements.messages.children.length, 0);
  assert.equal(elements.welcome.hidden, false);
});

test("Stop targets only the active conversation and keeps its partial output", () => {
  const { elements, receive, posted, advance } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  receive({ type: "execution", sessionID: "s2", stopping: false, canStop: true, execution: { state: "running" } });
  assert.equal(elements.stop.hidden, true);
  receive({ type: "execution", sessionID: "s1", stopping: false, canStop: true, execution: { state: "running", started: 3000 } });
  assert.equal(elements.submit.hidden, false);
  assert.equal(elements.submit.disabled, true);
  assert.equal(elements["execution-time"].textContent, "Duration: 12 sec");
  advance(1000);
  assert.equal(elements["execution-time"].textContent, "Duration: 13 sec");
  receive({ type: "status", message: "Disconnected" });
  assert.equal(elements["execution-status"].textContent, "Running");
  activity(receive, { type: "text", ordinal: 0, text: "Partial" }, true);
  elements.stop.listeners.click();
  elements.stop.listeners.click();
  assert.equal(posted.filter(message => message.type === "stop").length, 1);
  assert.equal(posted.at(-1).sessionID, "s1");
  receive({ type: "execution", sessionID: "s1", stopping: false, canStop: true,
    execution: { state: "interrupted", started: 3000, ended: 16000 } });
  assert.equal(elements.stop.hidden, true);
  assert.equal(elements.submit.disabled, false);
  assert.equal(elements.messages.children[0].children[1].textContent, "Partial");
  advance(1000);
  assert.equal(elements["execution-time"].textContent, "Duration: 13 sec");
});

test("running turns queue by default, allow steering and show cancellable pending messages", () => {
  const { elements, receive, posted } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation" });
  receive({ type: "inbox", sessionID: "s1", supported: true, items: [] });
  receive({ type: "execution", sessionID: "s1", stopping: false, canStop: true, execution: { state: "running" } });
  elements.input.value = "Next";
  elements.form.requestSubmit();
  assert.equal(posted.at(-1).delivery, "queue");
  assert.equal(posted.at(-1).sessionID, "s1");
  receive({ type: "sent", sessionID: "s1", text: "Next", retry: false });
  receive({ type: "inbox", sessionID: "s1", supported: true,
    items: [{ id: "q1", text: "<queued>", delivery: "queue" }] });
  assert.equal(elements.inbox.hidden, false);
  assert.equal(elements.inbox.children[0].children[0].textContent, "Queue: <queued>");
  elements.inbox.children[0].children[1].click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "cancelInbox", sessionID: "s1", inboxID: "q1" });
  elements.input.value = "Change direction";
  elements.steer.click();
  assert.equal(posted.at(-1).delivery, "steer");
  receive({ type: "selected", sessionID: "s2", title: "Other" });
  receive({ type: "inbox", sessionID: "s1", supported: true, items: [{ id: "q1", text: "old", delivery: "queue" }] });
  assert.equal(elements.inbox.hidden, true);
});

test("deleting the selected conversation clears pending messages", () => {
  const { elements, receive } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation" });
  receive({ type: "inbox", sessionID: "s1", supported: true,
    items: [{ id: "q1", text: "Pending", delivery: "queue" }] });
  receive({ type: "deleted", sessionID: "s1" });
  assert.equal(elements.inbox.hidden, true);
  assert.equal(elements.inbox.children.length, 0);
});

test("slash suggestions insert a command and keep its arguments editable", async () => {
  const { elements, receive, posted } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation" });
  elements.input.value = "/rev";
  elements.input.selectionStart = 4;
  elements.input.listeners.input();
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.deepEqual({ ...posted.at(-1) }, { type: "searchCommands", query: "rev" });
  receive({ type: "commandSuggestions", query: "rev", commands: [{ name: "review", description: "Review code" }] });
  elements["file-suggestions"].children[0].click();
  assert.equal(elements.input.value, "/review ");
  assert.deepEqual({ ...posted.at(-1) }, { type: "saveDraft", text: "/review ", sessionID: "s1" });
});

test("reasoning and tools share the transcript in order and stay plain text", () => {
  const { elements, receive } = setup("fr");
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  activity(receive, { type: "reasoning", ordinal: 0, text: "Résumé" }, true);
  assert.equal(elements.messages.children[0].children[1].open, true);
  activity(receive, { type: "reasoning", ordinal: 0, text: "Résumé", complete: true });
  activity(receive, { type: "tool", id: "t1", name: "read", state: "preparing" });
  activity(receive, { type: "tool", id: "t1", state: "running" });
  activity(receive, { type: "tool", id: "t1", state: "succeeded", output: `<script>${"x".repeat(4000)}` });
  activity(receive, { type: "tool", id: "t2", name: "write", state: "failed", error: "Denied" });
  activity(receive, { type: "text", ordinal: 3, text: "Réponse" }, true);
  const [, reasoning, tool, failed, answer] = elements.messages.children[0].children;
  assert.equal(reasoning.open, false);
  assert.equal(reasoning.children[0].textContent, "Raisonnement fourni par le modèle");
  assert.equal(tool.children[0].textContent, "read — Réussi");
  assert.equal(tool.children[2].textContent, `<script>${"x".repeat(3992)}\nTronqué`);
  assert.equal(failed.children[0].textContent, "write — Échec");
  assert.equal(answer.textContent, "Réponse");
});

test("Enter sends a message; Shift+Enter and composition do not", () => {
  const { elements, posted } = setup();
  elements.input.value = "bonjour";
  let prevented = false;
  const keydown = elements.input.listeners.keydown;
  keydown({ key: "Enter", shiftKey: true, isComposing: false, preventDefault() { prevented = true; } });
  keydown({ key: "Enter", shiftKey: false, isComposing: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(posted.length, 1);
  keydown({ key: "Enter", shiftKey: false, isComposing: false, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(posted.at(-1).type, "send");
  assert.equal(posted.at(-1).text, "bonjour");
  assert.deepEqual(Array.from(posted.at(-1).attachmentIDs), []);
});

test("workspace mentions become removable attachments included with the prompt", async () => {
  const { elements, posted, receive } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  elements.input.value = "Inspect @src/app";
  elements.input.selectionStart = elements.input.selectionEnd = elements.input.value.length;
  elements.input.listeners.input();
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(posted.at(-1).type, "searchFiles");
  assert.equal(posted.at(-1).query, "src/app");

  receive({ type: "fileSuggestions", query: "src/app", paths: ["src/app.ts"] });
  elements["file-suggestions"].children[0].click();
  assert.equal(elements.input.value, "Inspect @src/app.ts ");
  assert.deepEqual({ ...posted.at(-2) }, { type: "saveDraft", text: "Inspect @src/app.ts ", sessionID: "s1" });
  assert.equal(posted.at(-1).type, "attachWorkspaceFile");
  assert.equal(posted.at(-1).sessionID, "s1");
  assert.equal(posted.at(-1).path, "src/app.ts");
  receive({ type: "attachmentAdded", id: "file-1", label: "src/app.ts", kind: "file" });
  assert.equal(elements.attachments.children[0].children[0].textContent, "src/app.ts");
  elements.form.listeners.submit({ preventDefault() {} });
  assert.equal(posted.at(-1).type, "send");
  assert.equal(posted.at(-1).text, "Inspect @src/app.ts ");
  assert.deepEqual(Array.from(posted.at(-1).attachmentIDs), ["file-1"]);
  receive({ type: "sent", sessionID: "s1", text: "Inspect @src/app.ts ", retry: false });
  assert.equal(elements.attachments.children.length, 0);
});

test("Explorer drops keep the draft and do not finish an in-flight chat attachment", () => {
  const { elements, receive } = setup();
  elements.input.value = "Keep this draft";
  elements["attach-active"].click();

  receive({ type: "attachmentAdded", id: "drop", label: "@notes.txt", kind: "file", source: "explorer" });
  assert.equal(elements.attachments.children[0].children[0].textContent, "@notes.txt");
  assert.equal(elements.input.value, "Keep this draft");
  assert.equal(elements.submit.disabled, true);

  receive({ type: "attachmentAdded", id: "active", label: "src/app.ts", kind: "file" });
  assert.equal(elements.submit.disabled, false);
});

test("permission actions carry the requested decision without interpreting resources as HTML", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  receive({ type: "permissions", sessionID: "s1", permissions: [{ id: "p1", action: "shell", resources: ["<script>"] }] });
  const section = elements.permissions.children[0];
  assert.equal(section.children[1].textContent, "<script>");
  section.children[2].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "permission", requestID: "p1", decision: "once", sessionID: "s1" });
  section.children[3].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "permission", requestID: "p1", decision: "always", scope: "session", sessionID: "s1" });
  section.children[4].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "permission", requestID: "p1", decision: "always", scope: "workspace", sessionID: "s1" });
  section.children[5].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "permission", requestID: "p1", decision: "reject", sessionID: "s1" });
  receive({ type: "permissions", sessionID: "other", permissions: [{ id: "p2", action: "write", resources: [] }] });
  assert.equal(elements.permissions.children[0].children[1].textContent, "<script>");
});

test("dynamic chat labels follow the editor language", () => {
  for (const [locale, expected] of [
    ["en", ["No conversations yet.", "No models available", "Permission requested: shell", "Allow once",
      "Always allow in this session", "Always allow in this workspace", "Reject", "You"]],
    ["fr", ["Aucune conversation pour le moment.", "Aucun modèle disponible", "Autorisation demandée : shell", "Autoriser une fois",
      "Toujours autoriser dans cette session", "Toujours autoriser dans cet espace de travail", "Refuser", "Vous"]]
  ]) {
    const { elements, receive } = setup(locale);
    receive({ type: "sessions", sessions: [], truncated: false });
    receive({ type: "models", models: [] });
    receive({ type: "permissions", permissions: [{ id: "p1", action: "shell", resources: [] }] });
    receive({ type: "messages", sessionID: "", messages: [{ id: "m1", role: "user", text: "Hello" }] });
    const section = elements.permissions.children[0];
    assert.deepEqual([
      elements["history-list"].children[0].textContent, elements.models.children[0].textContent,
      section.children[0].textContent, section.children[2].textContent,
      section.children[3].textContent, section.children[4].textContent,
      section.children[5].textContent, elements.messages.children[0].children[0].textContent
    ], expected);
  }
});

test("send failure preserves the draft and allows retry", () => {
  const { elements, posted, receive } = setup();
  elements.input.value = "bonjour";
  elements.form.listeners.submit({ preventDefault() {} });
  assert.equal(elements.submit.disabled, true);
  assert.equal(posted.at(-1).text, "bonjour");
  receive({ type: "sendFailed" });
  assert.equal(elements.submit.disabled, false);
  assert.equal(elements.input.value, "bonjour");
});

test("model choices are shown and a failed change restores the previous model", () => {
  const { elements, posted, receive } = setup();
  const first = '["provider","first"]';
  const second = '["provider","second"]';
  receive({ type: "models", models: [
    { key: first, id: "first", providerID: "provider", name: "First" },
    { key: second, id: "second", providerID: "provider", name: "Second" }
  ] });
  receive({ type: "modelSelection", key: first, label: "provider / first" });
  receive({ type: "selected", sessionID: "session", title: "Conversation" });
  assert.equal(elements.models.value, first);
  assert.equal(elements.models.children[2].textContent, "provider / Second");
  elements.models.value = second;
  elements.models.listeners.change();
  assert.equal(posted.at(-1).type, "model");
  assert.equal(posted.at(-1).modelKey, second);
  assert.equal(posted.at(-1).sessionID, "session");
  assert.equal(elements.submit.disabled, true);
  receive({ type: "modelSelection", key: first, label: "provider / first" });
  receive({ type: "modelChangeFailed" });
  assert.equal(elements.models.value, first);
  assert.equal(elements.submit.disabled, false);
});

test("model variants are rendered with distinct keys, labels, and selection", () => {
  const { elements, posted, receive } = setup();
  const base = '["provider","model"]';
  const low = '["provider","model","low"]';
  const high = '["provider","model","high"]';
  receive({ type: "models", models: [
    { key: base, id: "model", providerID: "provider", name: "Model" },
    { key: low, id: "model", providerID: "provider", name: "Model", variant: "low" },
    { key: high, id: "model", providerID: "provider", name: "Model", variant: "high" }
  ] });
  receive({ type: "modelSelection", key: base, label: "provider / model" });
  assert.deepEqual(elements.models.children.slice(1).map(option => option.textContent),
    ["provider / Model", "provider / Model (low)", "provider / Model (high)"]);
  assert.deepEqual(elements.models.children.slice(1).map(option => option.value), [base, low, high]);
  receive({ type: "modelSelection", key: high, label: "provider / model (high)" });
  assert.equal(elements.models.value, high);
  elements.models.value = low;
  elements.models.listeners.change();
  assert.equal(posted.at(-1).type, "model");
  assert.equal(posted.at(-1).modelKey, low);
});

test("service controls reflect states, transitions, notices, and troubleshooting actions", () => {
  const { elements, posted, receive } = setup();
  const toggle = elements["service-toggle"];
  const notice = elements["service-notice"];
  const error = elements["service-error"];
  assert.equal(toggle.getAttribute("data-state"), "stopped");
  assert.equal(toggle.getAttribute("aria-label"), "Start the OpenCode service");
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.getAttribute("aria-busy"), "false");
  assert.equal(notice.hidden, true);
  assert.equal(error.hidden, true);
  assert.equal(elements["service-install"].hidden, true);
  assert.equal(elements["service-diagnostics"].hidden, true);

  toggle.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "service", action: "start" });
  assert.equal(toggle.getAttribute("data-state"), "starting");
  assert.equal(toggle.getAttribute("aria-label"), "Starting the OpenCode service");
  assert.equal(toggle.getAttribute("aria-busy"), "true");
  assert.equal(toggle.disabled, true);
  toggle.click();
  assert.equal(posted.filter(message => message.type === "service").length, 1, "Disabled transitions ignore clicks.");

  receive({ type: "serviceState", state: "error", action: "start", error: "CLI not found",
    help: ["install", "diagnostics"] });
  assert.equal(toggle.getAttribute("data-state"), "error");
  assert.equal(toggle.getAttribute("aria-label"), "Start the OpenCode service");
  assert.equal(toggle.disabled, false);
  assert.equal(error.hidden, false);
  assert.equal(elements["service-error-text"].textContent, "CLI not found");
  assert.equal(elements["service-install"].hidden, false);
  assert.equal(elements["service-diagnostics"].hidden, false);
  elements["service-install"].click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "serviceHelp", action: "install" });
  elements["service-diagnostics"].click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "serviceHelp", action: "diagnostics" });

  receive({ type: "serviceNotice", message: "Version warning" });
  assert.equal(notice.textContent, "Version warning");
  assert.equal(notice.hidden, false);
  receive({ type: "serviceState", state: "connected", action: "stop" });
  assert.equal(toggle.getAttribute("data-state"), "connected");
  assert.equal(toggle.getAttribute("aria-label"), "Stop the OpenCode service");
  assert.equal(toggle.disabled, false);
  assert.equal(error.hidden, true);
  assert.equal(elements["service-install"].hidden, true);
  assert.equal(elements["service-diagnostics"].hidden, true);
  assert.equal(notice.textContent, "Version warning");
  toggle.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "service", action: "stop" });
  assert.equal(toggle.getAttribute("data-state"), "stopping");
  assert.equal(toggle.getAttribute("aria-label"), "Stopping the OpenCode service");
  assert.equal(toggle.disabled, true);

  receive({ type: "serviceNotice" });
  receive({ type: "serviceState", state: "unmanaged", reason: "Custom endpoint configured" });
  assert.equal(toggle.getAttribute("data-state"), "unmanaged");
  assert.equal(toggle.getAttribute("aria-label"), "OpenCode service is managed externally");
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.getAttribute("aria-disabled"), "true");
  assert.equal(notice.textContent, "Custom endpoint configured");
  assert.equal(notice.hidden, false);
  toggle.click();
  assert.equal(posted.filter(message => message.type === "service").length, 2);
});

test("service control labels are localized in French", () => {
  const { elements, receive } = setup("fr");
  const toggle = elements["service-toggle"];
  assert.equal(toggle.getAttribute("aria-label"), "Démarrer le service OpenCode");
  receive({ type: "serviceState", state: "connected", action: "stop" });
  assert.equal(toggle.getAttribute("aria-label"), "Arrêter le service OpenCode");
  receive({ type: "serviceState", state: "starting" });
  assert.equal(toggle.getAttribute("aria-label"), "Démarrage du service OpenCode");
  receive({ type: "serviceState", state: "unmanaged", reason: "Point de terminaison personnalisé" });
  assert.equal(toggle.getAttribute("aria-label"), "Le service OpenCode est géré à l’extérieur");
  assert.equal(elements["service-notice"].textContent, "Point de terminaison personnalisé");
});

test("composer modes share the header selection and wait for confirmation", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "agents", agents: [
    { name: "build", label: "Build", description: "Implement changes" },
    { name: "plan", label: "Plan", description: "Plan the work" }
  ] });
  receive({ type: "agentSelection", name: "build", label: "Build" });
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  assert.equal(elements["agent-name"].textContent, "Build");
  assert.equal(elements["mode-build"].getAttribute("aria-pressed"), "true");
  elements["mode-plan"].click();
  assert.equal(posted.at(-1).type, "agent");
  assert.equal(posted.at(-1).sessionID, "s1");
  assert.equal(posted.at(-1).agentName, "plan");
  receive({ type: "agentSelection", name: "plan", label: "Plan" });
  assert.equal(elements["mode-plan"].disabled, true);
  receive({ type: "agentChanged" });
  assert.equal(elements["agent-name"].textContent, "Plan");
  assert.equal(elements["mode-plan"].getAttribute("aria-pressed"), "true");
  assert.equal(elements["agent-list"].children[1].getAttribute("aria-pressed"), "true");
  assert.equal(elements["agent-picker"].getAttribute("aria-disabled"), "false");
});

test("history menu selects a conversation and rename updates the compact title", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [{ id: "s1", title: "First" }, { id: "s2", title: "Second" }], truncated: false });
  elements["history-menu"].open = true;
  elements["history-list"].children[1].children[0].click();
  assert.equal(elements["history-menu"].open, false);
  assert.equal(posted.at(-1).type, "select");
  assert.equal(posted.at(-1).sessionID, "s2");
  receive({ type: "selected", sessionID: "s2", title: "Second" });
  elements.rename.listeners.click();
  assert.equal(posted.at(-1).type, "rename");
  assert.equal(posted.at(-1).sessionID, "s2");
  receive({ type: "renamed", sessionID: "s2", title: "Updated" });
  receive({ type: "renameFinished" });
  assert.equal(elements["conversation-title"].textContent, "Updated");
  assert.equal(elements["history-list"].children[1].children[0].textContent, "Updated");
});

test("Escape stops the active response", () => {
  const { elements, posted, receive, keydown } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  receive({ type: "execution", sessionID: "s1", stopping: false, canStop: true, execution: { state: "running" } });
  let prevented = false;
  keydown({ key: "Escape", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(posted.at(-1).type, "stop");
  assert.equal(posted.at(-1).sessionID, "s1");
  assert.equal(elements.stop.disabled, true);
});

test("history rows show a localized attention badge for waiting conversations", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [
    { id: "s1", title: "First" },
    { id: "s2", title: "Second", attention: true }
  ], truncated: false });
  const rows = () => elements["history-list"].children.filter(row => row.getAttribute("role") === "group");
  assert.equal(rows()[0].children.length, 2);
  assert.equal(rows()[1].children.length, 3);
  assert.equal(rows()[1].children[0].textContent, "Second");
  assert.equal(rows()[1].children[1].className, "history-attention");
  assert.equal(rows()[1].children[1].textContent, "Action required");
  assert.equal(rows()[1].children[1].getAttribute("title"), "Action required");
  assert.equal(rows()[1].children[1].getAttribute("aria-label"), "Action required");

  receive({ type: "sessionAttention", sessionID: "s1", attention: true });
  assert.equal(rows()[0].children[1].textContent, "Action required");
  receive({ type: "sessionAttention", sessionID: "s2", attention: false });
  assert.equal(rows()[1].children.length, 2);
  rows()[0].children[0].click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "select", sessionID: "s1" });

  const french = setup("fr");
  french.receive({ type: "sessions", sessions: [{ id: "s1", title: "Un", attention: true }], truncated: false });
  assert.equal(french.elements["history-list"].children[0].children[1].textContent, "Action requise");
});

test("the history limit notice does not replace connection status and clears after refresh", () => {
  const { elements, receive } = setup();
  receive({ type: "status", message: "Connecté" });
  receive({ type: "sessions", sessions: [], truncated: true });
  assert.equal(elements.status.textContent, "Connecté");
  assert.equal(elements["history-note"].hidden, false);
  assert.equal(elements["history-more"].hidden, false);
  receive({ type: "sessions", sessions: [], truncated: false });
  assert.equal(elements["history-note"].hidden, true);
  assert.equal(elements["history-more"].hidden, true);
});

test("history paginates, toggles archives, and restores archived conversations", () => {
  const { elements, posted, receive } = setup();
  assert.equal(elements["history-archived-toggle"].textContent, "Show archived conversations");
  assert.equal(elements["history-archived-toggle"].getAttribute("aria-pressed"), "false");
  assert.equal(elements["history-more"].hidden, true);

  receive({ type: "sessions", sessions: [{ id: "s1", title: "Recent" }], truncated: true });
  assert.equal(elements["history-more"].hidden, false);
  assert.equal(elements["history-note"].hidden, false);
  elements["history-more"].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "loadMoreSessions" });

  elements["history-archived-toggle"].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "archivedSessions", archived: true });
  receive({ type: "sessions", sessions: [{ id: "a1", title: "Old" }], truncated: false, archived: true });
  assert.equal(elements["history-archived-toggle"].textContent, "Show recent conversations");
  assert.equal(elements["history-archived-toggle"].getAttribute("aria-pressed"), "true");
  assert.equal(elements["history-more"].hidden, true);
  const row = elements["history-list"].children[0];
  assert.equal(row.children[0].textContent, "Old");
  assert.equal(row.children[1].className, "history-archived");
  assert.equal(row.children[1].textContent, "Archived");
  assert.equal(row.children[1].getAttribute("aria-label"), "Archived");
  assert.equal(row.children[2].className, "icon-button history-restore");
  assert.equal(row.children[2].getAttribute("aria-label"), "Unarchive conversation: Old");
  row.children[2].listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "unarchive", sessionID: "a1" });
  assert.equal(elements["history-archived-toggle"].disabled, true);
  receive({ type: "sessionActionFinished" });
  assert.equal(elements["history-archived-toggle"].disabled, false);

  receive({ type: "selected", sessionID: "a1", title: "Old", archived: true });
  assert.equal(elements.archive.textContent, "Unarchive conversation");
  elements.archive.listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "unarchive", sessionID: "a1" });
  receive({ type: "sessionActionFinished" });
  receive({ type: "selected", sessionID: "s1", title: "Recent" });
  assert.equal(elements.archive.textContent, "Archive conversation");
  elements.archive.listeners.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "archive", sessionID: "s1" });
  receive({ type: "sessionActionFinished" });

  receive({ type: "sessions", sessions: [{ id: "a1", title: "Old" }], truncated: false, archived: true });
  receive({ type: "archivedChanged", sessionID: "a1", archived: false });
  assert.equal(elements["history-list"].children.filter(child => child.getAttribute("role") === "group").length, 0);
  receive({ type: "selected", sessionID: "a1", title: "Old", archived: true });
  receive({ type: "archivedChanged", sessionID: "a1", archived: false });
  assert.equal(elements.archive.textContent, "Archive conversation");
  assert.equal(elements.archive.disabled, false);

  receive({ type: "selected", sessionID: "s1", title: "Recent", archived: true });
  receive({ type: "deleted", sessionID: "s1" });
  assert.equal(elements.archive.textContent, "Archive conversation");
});

test("history archive, pagination, and restore labels are localized in French", () => {
  const { elements, receive } = setup("fr");
  assert.equal(elements["history-archived-toggle"].textContent, "Afficher les conversations archivées");
  receive({ type: "sessions", sessions: [{ id: "a1", title: "Ancienne" }], truncated: true, archived: true });
  assert.equal(elements["history-archived-toggle"].textContent, "Afficher les conversations récentes");
  assert.equal(elements["history-more"].textContent, "Charger plus de conversations");
  const row = elements["history-list"].children[0];
  assert.equal(row.children[1].textContent, "Archivée");
  assert.equal(row.children[2].getAttribute("aria-label"), "Désarchiver la conversation : Ancienne");
  receive({ type: "selected", sessionID: "a1", title: "Ancienne", archived: true });
  assert.equal(elements.archive.textContent, "Désarchiver la conversation");
});

test("toggling archived history while searching restarts the active search in the new mode", async () => {
  const { elements, posted } = setup();
  elements["history-search"].value = "  Old ";
  elements["history-search"].listeners.input();
  elements["history-archived-toggle"].listeners.click();
  assert.deepEqual(posted.slice(-2).map(message => ({ ...message })), [
    { type: "archivedSessions", archived: true },
    { type: "searchSessions", query: "Old" }
  ]);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(posted.filter(message => message.type === "searchSessions").length, 1);
});

test("delete keeps the conversation on cancellation and clears it only after success", () => {
  const { elements, posted, receive } = setup();
  assert.equal(elements.delete.disabled, true);
  receive({ type: "sessions", sessions: [{ id: "s1", title: "Test" }, { id: "s2", title: "Autre" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "Test" });
  receive({ type: "messages", sessionID: "s1", messages: [{ id: "m1", role: "user", text: "Bonjour" }] });
  assert.equal(elements.delete.disabled, false);
  elements.delete.listeners.click();
  assert.equal(posted.at(-1).type, "delete");
  assert.equal(posted.at(-1).sessionID, "s1");
  assert.equal(elements.rename.disabled, true);
  receive({ type: "deleteFinished" });
  assert.equal(elements.messages.children.length, 1);
  assert.equal(elements.delete.disabled, false);
  elements.delete.listeners.click();
  receive({ type: "deleted", sessionID: "s1" });
  receive({ type: "deleteFinished" });
  assert.equal(elements.messages.children.length, 0);
  assert.equal(elements.welcome.hidden, false);
  assert.equal(elements.delete.disabled, true);
  assert.deepEqual(elements["history-list"].children.filter(row => row.getAttribute("role") === "group")
    .map(row => row.children[0].textContent), ["Autre"]);
});

test("drag and drop captures files of any extension and Explorer URIs while ignoring plain text", async () => {
  const { elements, posted, captures, receive, dispatchWindow } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  assert.equal(captures.get("dragenter"), true);
  assert.equal(captures.get("dragover"), true);
  assert.equal(captures.get("drop"), true);

  let textPrevented = false;
  dispatchWindow("dragover", {
    dataTransfer: { types: ["text/plain"], items: [{ kind: "string" }] },
    preventDefault() { textPrevented = true; },
    stopImmediatePropagation() {}
  });
  assert.equal(textPrevented, false);
  assert.equal(elements.form.classList.contains("drop-target"), false);

  let filePrevented = false;
  let fileStopped = false;
  const moveTransfer = { types: ["Files"], items: [], effectAllowed: "move" };
  dispatchWindow("dragover", {
    dataTransfer: moveTransfer,
    preventDefault() { filePrevented = true; },
    stopImmediatePropagation() { fileStopped = true; }
  });
  assert.equal(filePrevented, true);
  assert.equal(fileStopped, true);
  assert.equal(moveTransfer.dropEffect, "move");
  assert.equal(elements.form.classList.contains("drop-target"), true);

  let dropPrevented = false;
  let dropStopped = false;
  dispatchWindow("drop", {
    dataTransfer: {
      files: [
        { name: "Makefile", size: 4, type: "", arrayBuffer: async () => Buffer.from("all:") },
        { name: "notes.md", size: 2, type: "text/markdown; charset=utf-8", arrayBuffer: async () => Buffer.from("hi") }
      ]
    },
    preventDefault() { dropPrevented = true; },
    stopPropagation() { dropStopped = true; }
  });
  assert.equal(dropPrevented, true);
  assert.equal(dropStopped, true);
  assert.equal(elements.form.classList.contains("drop-target"), false);
  await new Promise(resolve => setTimeout(resolve, 10));
  const fileMessages = posted.filter(message => message.type === "attachDroppedFile");
  assert.equal(fileMessages.length, 2);
  assert.deepEqual({ ...fileMessages[0] }, {
    type: "attachDroppedFile", sessionID: "s1", name: "Makefile", mimeType: "application/octet-stream", data: "YWxsOg=="
  });
  assert.deepEqual({ ...fileMessages[1] }, {
    type: "attachDroppedFile", sessionID: "s1", name: "notes.md", mimeType: "text/markdown", data: "aGk="
  });

  let uriPrevented = false;
  let uriStopped = false;
  dispatchWindow("dragover", {
    dataTransfer: { types: ["resourceurls", "text/uri-list"], items: [] },
    preventDefault() { uriPrevented = true; },
    stopImmediatePropagation() { uriStopped = true; }
  });
  assert.equal(uriPrevented, true);
  assert.equal(uriStopped, true);
  dispatchWindow("drop", {
    dataTransfer: {
      files: [],
      getData: type => type === "resourceurls" ? '["file:///workspace/src/app.ts"]' : ""
    },
    preventDefault() {},
    stopPropagation() {}
  });
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), {
    type: "attachDroppedUris", sessionID: "s1", uris: ["file:///workspace/src/app.ts"]
  });

  let uriListPrevented = false;
  dispatchWindow("dragover", {
    dataTransfer: { types: ["text/uri-list"], items: [] },
    preventDefault() { uriListPrevented = true; },
    stopImmediatePropagation() {}
  });
  assert.equal(uriListPrevented, true);
  dispatchWindow("drop", {
    dataTransfer: {
      types: ["text/uri-list"], items: [], files: [],
      getData: type => type === "text/uri-list" ? "# comment\nfile:///workspace/notes.txt\n" : ""
    },
    preventDefault() {},
    stopPropagation() {}
  });
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), {
    type: "attachDroppedUris", sessionID: "s1", uris: ["file:///workspace/notes.txt"]
  });
  dispatchWindow("drop", {
    dataTransfer: { types: ["text/uri-list"], items: [], files: [], getData: () => "" },
    preventDefault() {},
    stopPropagation() {}
  });
  assert.equal(elements.error.textContent, "Could not read the dropped file.");
});

test("multiple dropped URIs keep sending disabled until every file is attached", () => {
  const { elements, posted, receive, dispatchWindow } = setup();
  receive({ type: "selected", sessionID: "s1", title: "Conversation 1" });
  dispatchWindow("drop", {
    dataTransfer: {
      types: ["text/uri-list"], items: [], files: [],
      getData: type => type === "text/uri-list" ? "file:///workspace/a.txt\nfile:///workspace/b.txt" : ""
    },
    preventDefault() {},
    stopPropagation() {}
  });
  const requests = posted.filter(message => message.type === "attachDroppedUris");
  assert.equal(requests.length, 2);
  assert.equal(elements.submit.disabled, true);
  receive({ type: "attachmentAdded", id: "a", label: "@a.txt", kind: "file" });
  assert.equal(elements.submit.disabled, true);
  receive({ type: "attachmentAdded", id: "b", label: "@b.txt", kind: "file" });
  assert.equal(elements.submit.disabled, false);
});

test("history search ignores stale results, and productivity actions follow the busy state", async () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }, { id: "s2", title: "Two" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "One" });
  elements["history-search"].value = " Tw ";
  elements["history-search"].listeners.input();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual({ ...posted.at(-1) }, { type: "searchSessions", query: "Tw" });
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }], truncated: false, query: "T" });
  assert.equal(posted.at(-1).type, "searchSessions");
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }], truncated: false });
  assert.equal(posted.filter(message => message.type === "searchSessions").length, 2);
  receive({ type: "sessions", sessions: [{ id: "s2", title: "Two" }], truncated: false, query: "Tw" });
  const rows = elements["history-list"].children.filter(row => row.getAttribute("role") === "group");
  assert.deepEqual(rows.map(row => row.children[0].textContent), ["Two"]);
  assert.equal(elements["conversation-title"].textContent, "One");

  receive({ type: "usage", sessionID: "s1", tokens: 1234, cost: 0.5, context: 250, contextLimit: 1000, compacting: true });
  assert.equal(elements.usage.textContent, "1,234 tokens · $0.50 · Context: 250 / 1,000 (25%) · Compacting...");
  assert.equal(elements.usage.hidden, false);
  assert.equal(elements.fork.disabled, true);
  assert.equal(elements.export.disabled, false);
  receive({ type: "usage", sessionID: "s1", tokens: 1234, cost: 0.5, compacting: false });
  elements.fork.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "fork", sessionID: "s1" });
  assert.equal(elements.archive.disabled, true);
  receive({ type: "sessionActionFinished" });

  receive({ type: "messages", sessionID: "s1", messages: [{ id: "u1", role: "user", text: "Hello" }] });
  const edit = elements.messages.children[0].children[3];
  assert.equal(edit.textContent, "Edit");
  edit.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "editMessage", sessionID: "s1", messageID: "u1" });
  assert.equal(edit.disabled, true);
  receive({ type: "draft", sessionID: "s1", text: "Hello again" });
  assert.equal(elements.input.value, "Hello again");
  receive({ type: "sessionActionFinished" });
  assert.equal(edit.disabled, false);
});

test("conversation review loads a folder tree and opens the selected complete diff", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "One" });
  elements["review-menu"].open = true;
  elements["review-menu"].listeners.toggle();
  assert.deepEqual({ ...posted.find(message => message.type === "loadReview") },
    { type: "loadReview", sessionID: "s1" });

  receive({ type: "conversationChanges", sessionID: "s1", files: [{
    path: "src/app.ts", status: "modified", additions: 2, deletions: 1,
    textDiff: true, complete: true, reviewed: false, restoreAvailable: false,
    blocks: [{ id: "block-1", line: 7, additions: 2, deletions: 1, reviewed: false }]
  }] });
  const folder = elements["review-files"].children[0];
  assert.equal(folder.children[0].textContent, "src");
  const [open, info, fileDecision, undoFile, block] = folder.children[1].children[0].children;
  assert.equal(open.textContent, "app.ts (+2 / −1)");
  assert.equal(info.textContent, "Modified · Open file diff");
  assert.equal(elements["open-review-all"].disabled, false);
  assert.equal(fileDecision.textContent, "Keep");
  fileDecision.click();
  assert.deepEqual({ ...posted.at(-1) }, {
    type: "reviewDecision", sessionID: "s1", path: "src/app.ts", target: "file", id: "src/app.ts", reviewed: true
  });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  assert.equal(block.children[0].textContent, "Line 7 (+2 / −1)");
  block.children[1].click();
  assert.deepEqual({ ...posted.at(-1) }, {
    type: "reviewDecision", sessionID: "s1", path: "src/app.ts", target: "block", id: "block-1", reviewed: true
  });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  assert.equal(undoFile.textContent, "Undo file changes");
  undoFile.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "undoReviewFile", sessionID: "s1", path: "src/app.ts" });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  block.children[2].click();
  assert.deepEqual({ ...posted.at(-1) }, {
    type: "undoReviewBlock", sessionID: "s1", path: "src/app.ts", blockID: "block-1"
  });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  open.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "openReviewFile", sessionID: "s1", path: "src/app.ts" });
});

test("conversation review labels file status, blocks and the replacement restore action in French", () => {
  const { elements, posted, receive } = setup("fr");
  receive({ type: "sessions", sessions: [{ id: "s1", title: "Un" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "Un" });
  elements["review-menu"].open = true;
  elements["review-menu"].listeners.toggle();
  const file = {
    path: "src/ajoute.ts", status: "added", additions: 3, deletions: 0,
    textDiff: true, complete: true, reviewed: false, restoreAvailable: false,
    blocks: [{ id: "block-fr", line: 1, additions: 3, deletions: 0, reviewed: false }]
  };
  receive({ type: "conversationChanges", sessionID: "s1", files: [file] });
  assert.equal(elements["quick-review"].hidden, false);
  assert.equal(elements["quick-review-summary"].textContent, "1 fichier modifié");
  assert.equal(elements["quick-review-keep"].textContent, "Tout garder");
  assert.equal(elements["quick-review-open"].textContent, "Ouvrir les diffs");
  const quickRow = elements["quick-review-files"].children[0];
  assert.equal(quickRow.children[0].attributes["aria-label"],
    "src/ajoute.ts: Ouvrir le diff du fichier (+3 / −0)");
  assert.equal(quickRow.children[1].attributes["aria-label"], "Annuler les changements du fichier : src/ajoute.ts");
  assert.equal(quickRow.children[2].attributes["aria-label"], "Marquer le fichier comme relu : src/ajoute.ts");
  const row = elements["review-files"].children[0].children[1].children[0];
  assert.equal(row.children[0].attributes["aria-label"], "src/ajoute.ts: Ouvrir le diff du fichier");
  assert.equal(row.children[1].textContent, "Ajouté · Ouvrir le diff du fichier");
  assert.equal(row.children[2].attributes["aria-label"], "Marquer le fichier comme relu : src/ajoute.ts");
  assert.equal(row.children[3].attributes["aria-label"], "Annuler les changements du fichier : src/ajoute.ts");
  assert.equal(row.children[4].children[1].attributes["aria-label"],
    "Marquer le bloc comme relu : src/ajoute.ts, Ligne 1 (+3 / −0)");
  assert.equal(row.children[4].children[2].attributes["aria-label"],
    "Annuler les changements du bloc : src/ajoute.ts, Ligne 1 (+3 / −0)");
  receive({ type: "conversationChanges", sessionID: "s1", files: [{ ...file, restoreAvailable: true }] });
  const restored = elements["review-files"].children[0].children[1].children[0];
  assert.equal(restored.children[4].children.length, 2, "A restored file cannot be undone a second time.");
  const restoreButton = restored.children[3];
  assert.equal(restoreButton.attributes["aria-label"], "Restaurer les changements du fichier : src/ajoute.ts");
  restoreButton.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "restoreReviewFile", sessionID: "s1", path: "src/ajoute.ts" });
});

test("on-demand diff loading skips automatic review loads and follows live settings", () => {
  const { posted, receive } = setup("en", "on-demand");
  receive({ type: "selected", sessionID: "s1", title: "One" });
  receive({ type: "messages", sessionID: "s1", messages: [{ id: "u1", role: "user", text: "Edit" }],
    changeIDs: ["a1"] });
  assert.equal(posted.some(message => message.type === "loadReview"), false);
  receive({ type: "settings", reviewBehavior: "on-demand" });
  assert.equal(posted.some(message => message.type === "loadReview"), false);
  receive({ type: "settings", reviewBehavior: "automatic" });
  assert.deepEqual({ ...posted.at(-1) }, { type: "loadReview", sessionID: "s1" });
  receive({ type: "settings", reviewBehavior: "invalid" });
  assert.equal(posted.at(-1).type, "loadReview");
});

test("quick change list shows per-file counts, keeps all and opens diffs", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "One" });
  const files = [
    {
      path: "src/app.ts", status: "modified", additions: 2, deletions: 1,
      textDiff: true, complete: true, reviewed: false, restoreAvailable: false,
      blocks: [{ id: "block-1", line: 7, additions: 2, deletions: 1, reviewed: false }]
    },
    {
      path: "assets/logo.png", status: "added", additions: 0, deletions: 0,
      textDiff: false, complete: false, reviewed: false, restoreAvailable: false, blocks: []
    }
  ];
  receive({ type: "conversationChanges", sessionID: "s1", files });
  assert.equal(elements["quick-review"].hidden, false);
  assert.equal(elements["quick-review-summary"].textContent, "2 files changed");
  assert.deepEqual(elements["quick-review-totals"].children.map(child => child.textContent), ["+2", "−1"]);
  assert.equal(elements["quick-review-files"].children.length, 2);
  const [first, second] = elements["quick-review-files"].children;
  const [open, edit, reviewed] = first.children;
  assert.equal(open.children[0].textContent, "M");
  assert.equal(open.children[1].textContent, "app.ts");
  assert.equal(open.children[2].textContent, "src");
  assert.deepEqual(open.children[3].children.map(child => child.textContent), ["+2", "−1"]);
  assert.equal(open.attributes["aria-label"], "src/app.ts: Open file diff (+2 / −1)");
  assert.equal(edit.textContent, "↶");
  assert.equal(edit.attributes["aria-label"], "Undo file changes: src/app.ts");
  assert.equal(reviewed.attributes["aria-label"], "Mark file as reviewed: src/app.ts");
  open.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "openReviewFile", sessionID: "s1", path: "src/app.ts" });
  reviewed.click();
  assert.deepEqual({ ...posted.at(-1) }, {
    type: "reviewDecision", sessionID: "s1", path: "src/app.ts", target: "file", id: "src/app.ts", reviewed: true
  });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  edit.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "undoReviewFile", sessionID: "s1", path: "src/app.ts" });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  const [unavailable] = second.children;
  assert.equal(unavailable.attributes["aria-label"], "assets/logo.png: No text diff is available. (+0 / −0)");
  assert.equal(unavailable.title, "assets/logo.png — No text diff is available.");
  assert.equal(unavailable.disabled, false);
  assert.equal(unavailable.listeners.click, undefined);
  assert.equal(second.children.length, 2, "A binary file has no undo action and keeps its review toggle.");

  elements["quick-review-keep"].click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "reviewAll", sessionID: "s1", reviewed: true });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  receive({ type: "conversationChanges", sessionID: "s1", files: files.map((file, index) => ({
    ...file, reviewed: true, restoreAvailable: index === 0,
    blocks: file.blocks.map(block => ({ ...block, reviewed: true }))
  })) });
  assert.equal(elements["quick-review-keep"].textContent, "All reviewed");
  assert.equal(elements["quick-review-keep"].disabled, true);
  const restore = elements["quick-review-files"].children[0].children[1];
  assert.equal(restore.textContent, "↺");
  assert.equal(restore.attributes["aria-label"], "Restore file changes: src/app.ts");
  restore.click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "restoreReviewFile", sessionID: "s1", path: "src/app.ts" });
  receive({ type: "reviewActionFinished", sessionID: "s1" });
  elements["quick-review-open"].click();
  assert.deepEqual({ ...posted.at(-1) }, { type: "openReview", sessionID: "s1" });

  elements["quick-review-toggle"].click();
  assert.equal(elements["quick-review-toggle"].attributes["aria-expanded"], "false");
  assert.equal(elements["quick-review-toggle"].title, "Expand changed files");
  assert.equal(elements["quick-review-files"].hidden, true);
  elements["quick-review-toggle"].click();
  assert.equal(elements["quick-review-toggle"].attributes["aria-expanded"], "true");
  assert.equal(elements["quick-review-files"].hidden, false);
});

test("messages preload the quick change list quietly and allow retrying an unavailable diff API", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "One" });
  posted.length = 0;
  const messages = [{ id: "u1", role: "user", text: "Edit" }, { id: "a1", role: "assistant", parts: [] }];
  receive({ type: "messages", sessionID: "s1", messages, changeIDs: ["a1"] });
  assert.deepEqual({ ...posted.at(-1) }, { type: "loadReview", sessionID: "s1", background: true });
  assert.equal(elements["quick-review"].hidden, true);
  receive({ type: "reviewLoadFailed", sessionID: "s1",
    message: "File diffs are not available from this OpenCode service." });
  assert.equal(elements["quick-review"].hidden, true);
  assert.equal(elements.error.textContent, "");
  elements["review-menu"].open = true;
  elements["review-menu"].listeners.toggle();
  assert.deepEqual({ ...posted.at(-1) }, { type: "loadReview", sessionID: "s1" });
  receive({ type: "conversationChanges", sessionID: "s1", files: [{
    path: "src/app.ts", status: "modified", additions: 1, deletions: 1,
    textDiff: true, complete: true, reviewed: false, restoreAvailable: false, blocks: []
  }] });
  assert.equal(elements["quick-review"].hidden, false);
  assert.equal(elements["quick-review-summary"].textContent, "1 file changed");
  assert.deepEqual(elements["quick-review-totals"].children.map(child => child.textContent), ["+1", "−1"]);
});

test("ignored files show a localized badge and hide undo when the change cannot be undone safely", () => {
  const { elements, receive } = setup("fr");
  receive({ type: "sessions", sessions: [{ id: "s1", title: "Un" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "Un" });
  const files = [{
    path: "logs/debug.log", status: "added", additions: 1, deletions: 0,
    textDiff: true, complete: true, reviewed: false, restoreAvailable: false,
    ignored: true, undoable: false,
    blocks: [{ id: "b1", line: 1, additions: 1, deletions: 0, reviewed: false }]
  }, {
    path: "logs/out.txt", status: "modified", additions: 1, deletions: 1,
    textDiff: true, complete: true, reviewed: false, restoreAvailable: false,
    ignored: true,
    blocks: [{ id: "b2", line: 1, additions: 1, deletions: 1, reviewed: false }]
  }];
  receive({ type: "conversationChanges", sessionID: "s1", files });
  const [first, second] = elements["quick-review-files"].children;
  assert.deepEqual(first.children.map(child => child.className),
    ["quick-review-file-main", "quick-review-check"], "An unundoable ignored file has no undo action.");
  assert.equal(first.children[0].children[2].className, "ignored-badge");
  assert.equal(first.children[0].children[2].textContent, "Ignoré par Git");
  assert.equal(first.children[0].children[3].textContent, "logs");
  assert.equal(second.children.length, 3, "A safely undoable ignored file keeps its undo action.");
  assert.equal(second.children[0].children[2].textContent, "Ignoré par Git");
  assert.equal(second.children[1].attributes["aria-label"], "Annuler les changements du fichier : logs/out.txt");

  const folder = elements["review-files"].children[0];
  assert.equal(folder.children[0].textContent, "logs");
  const [debugRow, outRow] = folder.children[1].children;
  const [debugOpen, debugInfo, debugDecision, debugBlock] = debugRow.children;
  assert.equal(debugOpen.children[0].className, "ignored-badge");
  assert.equal(debugOpen.children[0].textContent, "Ignoré par Git");
  assert.equal(debugInfo.textContent, "Ajouté · Ouvrir le diff du fichier");
  assert.equal(debugDecision.textContent, "Garder");
  assert.equal(debugBlock.children.length, 2, "An unundoable ignored file hides block undo.");
  const [outOpen, , , outUndo] = outRow.children;
  assert.equal(outOpen.children[0].textContent, "Ignoré par Git");
  assert.equal(outUndo.attributes["aria-label"], "Annuler les changements du fichier : logs/out.txt");
  assert.equal(outRow.children[4].children.length, 3);
});

test("per-response file lists mark ignored files with a badge", () => {
  const { elements, posted, receive } = setup("fr");
  receive({ type: "sessions", sessions: [{ id: "s1", title: "Un" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "Un" });
  receive({ type: "messages", sessionID: "s1", messages: [{
    id: "a1", role: "assistant", parts: [{ type: "text", ordinal: 0, text: "Done", complete: true }]
  }], changeIDs: ["a1"] });
  const article = elements.messages.children[0];
  const details = article.children.find(child => child.className === "activity");
  assert.ok(details);
  details.open = true;
  details.isConnected = true;
  posted.length = 0;
  details.listeners.toggle();
  assert.deepEqual({ ...posted.at(-1) }, { type: "responseChanges", sessionID: "s1", messageID: "a1" });
  receive({ type: "responseChanges", sessionID: "s1", messageID: "a1", files: [
    { path: "logs/debug.log", additions: 1, deletions: 0, textDiff: true, ignored: true },
    { path: "src/app.ts", additions: 1, deletions: 1, textDiff: true }
  ] });
  const list = details.children[1];
  const ignoredRow = list.children[0];
  assert.equal(ignoredRow.children[0].className, "ignored-badge");
  assert.equal(ignoredRow.children[0].textContent, "Ignoré par Git");
  assert.equal(ignoredRow.textContent, "logs/debug.log (+1 / −0)");
  assert.equal(list.children[1].children.length, 0, "Regular files keep their existing list row.");
});

test("conversation drafts save input and restore text and attachments per conversation", () => {
  const { elements, posted, receive } = setup();
  receive({ type: "sessions", sessions: [{ id: "s1", title: "One" }, { id: "s2", title: "Two" }], truncated: false });
  receive({ type: "selected", sessionID: "s1", title: "One" });
  receive({ type: "attachmentAdded", id: "file-1", label: "src/app.ts", kind: "file" });
  elements.input.value = "Draft one";
  elements.input.selectionStart = elements.input.selectionEnd = elements.input.value.length;
  posted.length = 0;
  elements.input.listeners.input();
  assert.deepEqual({ ...posted.find(message => message.type === "saveDraft") },
    { type: "saveDraft", text: "Draft one", sessionID: "s1" });

  receive({ type: "selected", sessionID: "s2", title: "Two" });
  assert.equal(elements.input.value, "");
  assert.equal(elements.attachments.children.length, 0);

  receive({ type: "draft", sessionID: "s2", text: "Draft two", attachments: [{ id: "a2", label: "@brief.md" }] });
  assert.equal(elements.input.value, "Draft two");
  assert.equal(elements.attachments.children.length, 1);
  assert.equal(elements.attachments.children[0].children[0].textContent, "@brief.md");

  receive({ type: "draft", sessionID: "s2", text: "Updated" });
  assert.equal(elements.input.value, "Updated");
  assert.equal(elements.attachments.children.length, 1, "A draft without attachments keeps the current ones.");

  receive({ type: "draft", sessionID: "s1", text: "Ignored" });
  assert.equal(elements.input.value, "Updated");

  receive({ type: "selected", sessionID: "s2", title: "Two", preserveAttachments: true });
  assert.equal(elements.input.value, "Updated");
  assert.equal(elements.attachments.children.length, 1);

  receive({ type: "deleted", sessionID: "s2" });
  assert.equal(elements.input.value, "");
  assert.equal(elements.attachments.children.length, 0);
});
