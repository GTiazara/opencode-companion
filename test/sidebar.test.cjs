const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { mkdtemp, mkdir, writeFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { OpenCodeGateway } = require("../dist/openCodeGateway.js");

function setup(workspacePath = "/workspace") {
  let provider;
  let command;
  let disposeView;
  let visibilityChanged;
  let listenerDisposed = false;
  let onMessage;
  const posted = [];
  const outputs = new Map();
  const invoked = [];
  let choice;
  let inputValue = "Renamed conversation";
  const dialogs = [];
  const translations = require("../l10n/bundle.l10n.fr.json");
  const vscode = {
    env: { language: "en" },
    l10n: { t: (message, ...args) => {
      const localized = vscode.env.language.startsWith("fr") ? translations[message] ?? message : message;
      return localized.replace(/\{(\d+)\}/g, (match, index) => args[index] ?? match);
    } },
    Uri: {
      joinPath: (...parts) => parts.join("/"),
      file: fsPath => ({ scheme: "file", fsPath, toString: () => pathToFileURL(fsPath).toString() }),
      parse: value => {
        const parsed = new URL(value);
        if (parsed.protocol !== "file:") return { scheme: parsed.protocol.slice(0, -1), fsPath: "", toString: () => value };
        const fsPath = fileURLToPath(parsed);
        return { scheme: "file", fsPath, toString: () => pathToFileURL(fsPath).toString() };
      }
    },
    RelativePattern: class {
      constructor(base, pattern) { this.base = base; this.pattern = pattern; }
    },
    Position: class { constructor(line, character) { this.line = line; this.character = character; } },
    Range: class { constructor(start, end) { this.start = start; this.end = end; } },
    workspace: {
      isTrusted: true,
      textDocuments: [],
      workspaceFolders: [{ uri: { scheme: "file", fsPath: workspacePath } }],
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
      fs: { stat: async () => ({ type: 1 }) },
      findFiles: async () => [],
      openTextDocument: async uri => ({ uri, lineCount: 1 }),
      onDidChangeWorkspaceFolders: () => ({ dispose() {} })
    },
    window: {
      createTreeView: () => ({ dispose() {} }),
      activeTextEditor: undefined,
      activeTerminal: undefined,
      onDidStartTerminalShellExecution: () => ({ dispose() {} }),
      showTextDocument: async () => {},
      showWarningMessage: async (...args) => { dialogs.push(args); return choice; },
      showInformationMessage: async (...args) => { dialogs.push(args); return choice; },
      showInputBox: async options => {
        dialogs.push([options]);
        return inputValue;
      },
      registerWebviewViewProvider: (id, value, options) => {
        assert.equal(id, "opencodeCompanion.chat");
        assert.equal(options.webviewOptions.retainContextWhenHidden, true);
        provider = value;
        return { dispose() {} };
      }
    },
    commands: {
      registerCommand: (id, handler) => {
        if (id === "opencodeCompanion.open") command = handler;
        return { dispose() {} };
      },
      executeCommand: id => { invoked.push(id); }
    }
  };
  const load = Module._load;
  for (const file of ["extension", "chatController", "chatWebview", "explorerDropView", "workspaceContext", "terminalOutput"]) {
    delete require.cache[require.resolve(`../dist/${file}.js`)];
  }
  Module._load = function (id, ...args) {
    return id === "vscode" ? vscode : load.call(this, id, ...args);
  };
  let extension;
  try { extension = require("../dist/extension.js"); }
  finally { Module._load = load; }

  const context = { extensionUri: "/extension", subscriptions: [] };
  extension.activate(context);
  const view = {
    webview: {
      cspSource: "vscode-resource:",
      asWebviewUri: value => value,
      onDidReceiveMessage: callback => {
        onMessage = callback;
        return { dispose() { listenerDisposed = true; } };
      },
      postMessage: message => {
        posted.push(message);
        outputs.get(message.type)?.(message);
      }
    },
    visible: true,
    onDidDispose: callback => { disposeView = callback; },
    onDidChangeVisibility: callback => { visibilityChanged = callback; return { dispose() {} }; }
  };
  provider.resolveWebviewView(view);
  return {
    provider, view, vscode, posted, command, invoked, dialogs, translations,
    setChoice: value => { choice = value; },
    setInputValue: value => { inputValue = value; },
    onMessage: message => onMessage(message),
    nextOutput: type => new Promise(resolve => { outputs.set(type, resolve); }),
    setVisible: value => { view.visible = value; visibilityChanged(); },
    dispose: () => { disposeView(); return listenerDisposed; }
  };
}

test("registers a sidebar view, focuses it from the command, and disposes its chat", async () => {
  const {
    provider, view, vscode, posted, command, invoked, dialogs, translations,
    setChoice, onMessage, nextOutput, dispose
  } = setup();
  command();
  assert.deepEqual(invoked, ["opencodeCompanion.chat.focus"]);
  assert.match(view.webview.html, /id="messages"/);
  assert.match(view.webview.html, /id="form"/);
  assert.match(view.webview.html, /<html lang="en">/);
  assert.match(view.webview.html, />Ready to help</);

  const requests = [];
  const switches = [];
  const removals = [];
  let removeError;
  provider.chat.client = new OpenCodeGateway({
    message: { list: async input => {
      requests.push(input);
      if (input.cursor) {
        assert.equal(input.order, undefined);
        assert.equal(input.limit, undefined);
        return { data: [{ id: "m2", type: "user", text: "deux" }], cursor: {} };
      }
      return { data: [{ id: "m1", type: "user", text: "un" }], cursor: { next: "next-page" } };
    } },
    permission: { list: async () => [] },
    model: {
      list: async () => ({ data: [
        { id: "first", providerID: "test", name: "First", enabled: true },
        { id: "hidden", providerID: "test", name: "Hidden", enabled: false }
      ] }),
      default: async () => ({ data: { id: "first", providerID: "test" } })
    },
    session: {
      active: async () => ({}),
      inbox: { list: async () => [] },
      switchModel: async input => { switches.push(input); },
      remove: async input => {
        if (removeError) throw removeError;
        removals.push(input);
      },
      list: async () => ({ data: [], cursor: {} })
    }
  }, "/workspace");
  await provider.chat.listModels();
  assert.deepEqual(posted.find(message => message.type === "models").models.map(model => model.id), ["first"]);
  provider.chat.sessions = new Set(["session"]);
  const messagesPosted = nextOutput("messages");
  onMessage({ type: "select", sessionID: "session" });
  const result = await messagesPosted;
  assert.deepEqual(requests, [
    { sessionID: "session", limit: 100, order: "asc" },
    { sessionID: "session", cursor: "next-page" }
  ]);
  assert.deepEqual(result.messages.map(message => message.text), ["un", "deux"]);
  const modelChanged = nextOutput("modelChanged");
  onMessage({ type: "model", sessionID: "session", modelKey: '["test","first"]' });
  await modelChanged;
  assert.deepEqual(switches, [{ sessionID: "session", model: { id: "first", providerID: "test" } }]);
  provider.chat.sessionTitles.set("session", "Ma conversation");
  await provider.chat.handle({ type: "delete", sessionID: "session" });
  assert.equal(dialogs[0][1].modal, true);
  assert.equal(dialogs[0][0], 'Delete "Ma conversation"?');
  assert.match(dialogs[0][1].detail, /child conversations/);
  assert.equal(dialogs[0][2], "Delete");
  assert.equal(removals.length, 0);
  assert.equal(provider.chat.sessionID, "session");

  setChoice("Delete");
  removeError = new Error("Échec du serveur");
  await assert.rejects(provider.chat.handle({ type: "delete", sessionID: "session" }), /Échec du serveur/);
  assert.equal(provider.chat.sessionID, "session");
  assert.equal(posted.some(message => message.type === "deleted"), false);

  removeError = undefined;
  vscode.env.language = "fr";
  setChoice("Supprimer");
  await provider.chat.handle({ type: "delete", sessionID: "session" });
  assert.equal(dialogs.at(-1)[0], "Supprimer « Ma conversation » ?");
  assert.match(dialogs.at(-1)[1].detail, /sous-conversations/);
  assert.equal(dialogs.at(-1)[2], "Supprimer");
  assert.deepEqual(removals, [{ sessionID: "session" }]);
  assert.equal(provider.chat.sessionID, undefined);
  assert.equal(posted.some(message => message.type === "deleted" && message.sessionID === "session"), true);
  await provider.render(view);
  assert.match(view.webview.html, /<html lang="fr">/);
  assert.match(view.webview.html, />Prêt à vous aider</);
  assert.match(view.webview.html, /"allowOnce":"Autoriser une fois"/);
  const originalNewConversation = translations["New conversation"];
  translations["New conversation"] = '"</script><img src=x>';
  await provider.render(view);
  assert.match(view.webview.html, /title="&quot;&lt;\/script&gt;&lt;img src=x&gt;"/);
  assert.match(view.webview.html, /\\u003c\/script>/);
  assert.doesNotMatch(view.webview.html, /<\/script><img src=x>/);
  translations["New conversation"] = originalNewConversation;
  assert.equal(dispose(), true);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
const model = { id: "chat", providerID: "fixture" };
const session = { id: "session", title: "Original", model };

function stubConnection(t, chat, listSessions, active = async () => ({})) {
  const listModels = t.mock.fn(async () => ({ data: [{ ...model, name: "Chat", enabled: true }] }));
  const listMessages = t.mock.fn(async () => ({ data: [], cursor: {} }));
  const listPermissions = t.mock.fn(async () => []);
  const listAgents = t.mock.fn(async () => ({ data: [
    { id: "build", name: "Build", mode: "primary", hidden: false, description: "Implement changes" },
    { id: "plan", name: "Plan", mode: "primary", hidden: false, description: "Plan the work" },
    { id: "hidden", name: "Hidden", mode: "subagent", hidden: false, description: "Internal helper" }
  ] }));
  const switchedAgents = [];
  const renamedSessions = [];
  const createdSessions = [];
  const connect = t.mock.method(chat, "connect", async () => {
    chat.client = new OpenCodeGateway({
      session: {
        list: listSessions, active,
        inbox: { list: async () => [] },
        create: async input => {
          createdSessions.push(input);
          return { id: "created", title: "Created", agent: input.agent };
        },
        switchAgent: async input => { switchedAgents.push(input); },
        update: async input => { renamedSessions.push(input); }
      },
      model: { list: listModels, default: async () => ({ data: model }) },
      message: { list: listMessages },
      permission: { list: listPermissions },
      agent: { list: listAgents }
    }, chat.directory);
  });
  const events = t.mock.method(chat, "events", async () => {});
  return { connect, events, listModels, listMessages, listPermissions, listAgents,
    switchedAgents, renamedSessions, createdSessions };
}

test("refreshes once per reopen, not on hide or during the initial load", async t => {
  const { provider, posted, onMessage, setVisible, dispose } = setup();
  t.after(dispose);
  let finishInitialLoad;
  const initialLoad = new Promise(resolve => { finishInitialLoad = resolve; });
  const listSessions = t.mock.fn(async () => initialLoad);
  const { connect, events, listModels, listMessages, listPermissions } = stubConnection(t, provider.chat, listSessions);

  assert.equal(listSessions.mock.callCount(), 0);
  onMessage({ type: "ready" });
  await settle();
  setVisible(false);
  setVisible(true);
  await settle();
  assert.equal(listSessions.mock.callCount(), 1);
  assert.equal(listModels.mock.callCount(), 1);
  finishInitialLoad({ data: [session], cursor: {} });
  await settle();

  onMessage({ type: "select", sessionID: session.id });
  await settle();
  setVisible(false);
  await settle();
  assert.equal(listSessions.mock.callCount(), 1);
  assert.equal(listModels.mock.callCount(), 1);
  setVisible(true);
  await settle();
  assert.equal(listSessions.mock.callCount(), 2);
  assert.equal(listModels.mock.callCount(), 2);
  assert.equal(listMessages.mock.callCount(), 2);
  assert.deepEqual(listPermissions.mock.calls.map(call => call.arguments), [[{ sessionID: session.id }], [{ sessionID: session.id }]]);
  assert.deepEqual(posted.filter(message => message.type === "selected"), [
    { type: "selected", sessionID: session.id, title: session.title }
  ]);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(events.mock.callCount(), 1);
});

test("a successful manual retry after an initial list error restores refresh on reopen", async t => {
  const { provider, posted, onMessage, setVisible, dispose } = setup();
  t.after(dispose);
  t.mock.method(console, "error", () => {});
  let response = new Error("Session list unavailable");
  const listSessions = t.mock.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const { connect, events } = stubConnection(t, provider.chat, listSessions);

  onMessage({ type: "ready" });
  await settle();
  assert.deepEqual(posted.find(message => message.type === "error"), { type: "error", message: response.message });

  response = { data: [session], cursor: {} };
  onMessage({ type: "refresh" });
  await settle();
  assert.equal(posted.findLast(message => message.type === "sessions").sessions[0].title, session.title);

  response = { data: [{ ...session, title: "Updated" }], cursor: {} };
  setVisible(false);
  setVisible(true);
  await settle();
  assert.equal(posted.findLast(message => message.type === "sessions").sessions[0].title, "Updated");
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(events.mock.callCount(), 1);
});

test("reopening retries discovery if OpenCode was unavailable on first opening", async t => {
  const { provider, posted, onMessage, setVisible, dispose } = setup();
  t.after(dispose);
  t.mock.method(console, "error", () => {});
  const { connect, events } = stubConnection(t, provider.chat, async () => ({ data: [session], cursor: {} }));
  connect.mock.mockImplementationOnce(async () => { throw new Error("OpenCode service not found"); });

  onMessage({ type: "ready" });
  await settle();
  assert.deepEqual(posted.find(message => message.type === "error"), { type: "error", message: "OpenCode service not found" });
  setVisible(false);
  await settle();
  assert.equal(connect.mock.callCount(), 1);
  setVisible(true);
  await settle();
  assert.deepEqual(posted.find(message => message.type === "sessions").sessions, [{ id: session.id, title: session.title }]);
  assert.equal(connect.mock.callCount(), 2);
  assert.equal(events.mock.callCount(), 1);
});

test("switching folders ignores the previous folder's in-flight history", async t => {
  const { provider, vscode, posted, onMessage, dispose } = setup();
  t.after(dispose);
  const secondFolder = { uri: { scheme: "file", fsPath: "/second" } };
  vscode.workspace.workspaceFolders.push(secondFolder);
  vscode.window.showWorkspaceFolderPick = async () => secondFolder;
  let finishOldHistory;
  const oldHistory = new Promise(resolve => { finishOldHistory = resolve; });
  const oldList = t.mock.fn(() => oldHistory);
  stubConnection(t, provider.chat, oldList);
  onMessage({ type: "ready" });
  await settle();
  assert.equal(oldList.mock.calls[0].arguments[0].directory, "/workspace");

  await provider.chooseFolder();
  const newList = t.mock.fn(async () => ({ data: [{ ...session, id: "second", title: "Second folder" }], cursor: {} }));
  stubConnection(t, provider.chat, newList);
  onMessage({ type: "ready" });
  await settle();
  finishOldHistory({ data: [session], cursor: {} });
  await settle();

  assert.deepEqual(newList.mock.calls.map(call => call.arguments[0]), [
    { directory: "/second", parentID: null, archived: false, limit: 100, order: "desc" }
  ]);
  assert.deepEqual(posted.filter(message => message.type === "sessions"), [
    { type: "sessions", sessions: [{ id: "second", title: "Second folder" }], truncated: false }
  ]);
});

test("the newest transcript refresh wins when responses settle out of order", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  const previousUpdates = posted.filter(message => message.type === "messages").length;
  const pending = [];
  listMessages.mock.mockImplementation(() => new Promise(resolve => pending.push(resolve)));

  const olderRefresh = chat.select(session.id);
  await settle();
  const newerRefresh = chat.select(session.id);
  await settle();
  assert.equal(pending.length, 2);

  const prompt = { id: "prompt", type: "user", text: "Question" };
  const response = (text) => ({
    id: "response", type: "assistant", time: { created: 1, completed: 2 },
    content: [{ type: "text", text }]
  });
  pending[1]({ data: [prompt, response("Latest answer")], cursor: {} });
  await newerRefresh;
  pending[0]({ data: [prompt, response("Stale answer")], cursor: {} });
  await olderRefresh;

  const updates = posted.filter(message => message.type === "messages").slice(previousUpdates);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].messages.map(message => message.id), ["prompt", "response"]);
  assert.equal(updates[0].messages[1].parts[0].text, "Latest answer");
});

test("a restored conversation can stop a running turn and reports a declined interruption", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const other = { ...session, id: "other" };
  let active = { [session.id]: { type: "running" } };
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session, other], cursor: {} }), async () => active);
  const started = Date.now() - 15000;
  listMessages.mock.mockImplementation(async () => ({
    data: [{ id: "response", type: "assistant", time: { created: started }, content: [{ type: "text", text: "Partial" }] }],
    cursor: {}
  }));
  await chat.handle({ type: "ready", sessionID: session.id });
  const interrupt = t.mock.fn(async () => {
    active = {};
    return { interrupted: false };
  });
  chat.client.sdk.session.interrupt = interrupt;
  assert.deepEqual(posted.filter(item => item.type === "execution").at(-1).execution, { state: "running", started, detail: undefined });
  await chat.select(other.id);
  await assert.rejects(chat.handle({ type: "stop", sessionID: session.id }), /Select the running conversation/);
  assert.equal(interrupt.mock.callCount(), 0);
  await chat.select(session.id);
  await assert.rejects(chat.handle({ type: "stop", sessionID: session.id }), /did not interrupt/);
  assert.deepEqual(interrupt.mock.calls[0].arguments, [{ sessionID: session.id }]);
  assert.equal(posted.filter(item => item.type === "execution").at(-1).execution, undefined);
  assert.equal(posted.filter(item => item.type === "execution").at(-1).stopping, false);
  assert.equal(posted.filter(item => item.type === "messages").at(-1).messages[0].parts[0].text, "Partial");
});

test("a missing active-session endpoint does not prevent reading the conversation", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.active = async () => {
    throw Object.assign(new Error("Not found", { cause: { status: 404 } }), { name: "ClientError" });
  };
  await chat.select(session.id);
  assert.ok(posted.some(message => message.type === "messages" && message.sessionID === session.id));
  assert.equal(posted.some(message => message.type === "error"), false);
});

test("a service without agent selection still loads models and conversations", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  t.mock.method(chat, "connect", async () => {
    chat.client = new OpenCodeGateway({
      session: { list: async () => ({ data: [session], cursor: {} }), active: async () => ({}) },
      model: {
        list: async () => ({ data: [{ ...model, name: "Chat", enabled: true }] }),
        default: async () => ({ data: model })
      },
      message: { list: async () => ({ data: [], cursor: {} }) },
      permission: { list: async () => [] },
      agent: { list: async () => {
        throw Object.assign(new Error("Not found"), { name: "ClientError", cause: { status: 404 } });
      } }
    }, chat.directory);
  });
  t.mock.method(chat, "events", async () => {});
  await chat.handle({ type: "ready" });
  assert.ok(posted.some(message => message.type === "sessions"));
  assert.ok(posted.some(message => message.type === "models"));
  assert.ok(posted.some(message => message.type === "agents" && message.agents.length === 0));
  assert.ok(posted.some(message => message.type === "error" &&
    message.message === "Agent selection is not supported by this OpenCode service."));
});

test("commands missing the fields of their action are rejected before reaching OpenCode", async t => {
  const { provider, posted, onMessage, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  const interrupt = t.mock.fn(async () => ({ interrupted: true }));
  const prompt = t.mock.fn(async () => {});
  chat.client.sdk.session.interrupt = interrupt;
  chat.client.sdk.session.prompt = prompt;
  for (const message of [{ type: "stop" }, { type: "retry", sessionID: session.id }, { type: "send", text: 1 }, null]) {
    posted.length = 0;
    onMessage(message);
    assert.deepEqual(posted, [{ type: "error", message: "Invalid chat request." }]);
  }
  assert.equal(interrupt.mock.callCount(), 0);
  assert.equal(prompt.mock.callCount(), 0);
});

test("queue, steering and slash commands target the selected running session", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  const requests = [];
  const inbox = [];
  chat.client.sdk.command = { list: async () => ({ data: [{ name: "review", description: "Review" }] }) };
  chat.client.sdk.session.prompt = async input => {
    requests.push({ type: "prompt", ...input });
    inbox.push({ id: "q1", type: "user", delivery: input.delivery, payload: { text: input.text } });
  };
  chat.client.sdk.session.command = async input => { requests.push({ type: "command", ...input }); };
  chat.client.sdk.session.inbox.list = async () => inbox;
  chat.client.sdk.session.inbox.cancel = async ({ inboxID }) => {
    requests.push({ type: "cancel", inboxID });
    inbox.splice(inbox.findIndex(item => item.id === inboxID), 1);
  };
  chat.setExecution(session.id, { state: "running" });
  await chat.handle({ type: "searchCommands", query: "rev" });
  assert.deepEqual(posted.findLast(message => message.type === "commandSuggestions").commands, [
    { name: "review", description: "Review" }
  ]);
  await chat.handle({ type: "send", sessionID: session.id, text: "Next", attachmentIDs: [], delivery: "queue" });
  assert.deepEqual(requests[0], { type: "prompt", sessionID: session.id, text: "Next", delivery: "queue" });
  assert.equal(posted.findLast(message => message.type === "inbox").items[0].text, "Next");
  chat.addAttachment({ label: "src/app.ts", kind: "file", mentionText: "@src/app.ts",
    file: { uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" } } });
  const attachmentID = posted.findLast(message => message.type === "attachmentAdded").id;
  await chat.handle({ type: "send", sessionID: session.id, text: "/review @src/app.ts", attachmentIDs: [attachmentID], delivery: "steer" });
  assert.deepEqual(requests[1], { type: "command", sessionID: session.id, name: "review", text: "@src/app.ts", delivery: "steer",
    files: [{ uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" },
      mention: { start: 0, end: 11, text: "@src/app.ts" } }] });
  await chat.handle({ type: "cancelInbox", sessionID: session.id, inboxID: "q1" });
  assert.deepEqual(requests[2], { type: "cancel", inboxID: "q1" });
  assert.deepEqual(posted.findLast(message => message.type === "inbox").items, []);
  await assert.rejects(chat.handle({ type: "cancelInbox", sessionID: session.id, inboxID: "q1" }), /no longer available/);
  await assert.rejects(chat.handle({ type: "send", sessionID: "other", text: "Wrong", attachmentIDs: [], delivery: "queue" }),
    /conversation changed/);
});

test("an older service without an inbox leaves normal chat available and rejects queued sends", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  t.mock.method(console, "error", () => {});
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  chat.client.sdk.session.inbox.list = async () => {
    throw Object.assign(new Error("Not found"), { name: "ClientError", cause: { status: 404 } });
  };
  await chat.refreshInbox(session.id);
  assert.equal(posted.findLast(message => message.type === "inbox").supported, false);
  assert.match(posted.findLast(message => message.type === "error").message, /not supported/);
  chat.setExecution(session.id, { state: "running" });
  await assert.rejects(chat.handle({
    type: "send", sessionID: session.id, text: "Next", attachmentIDs: [], delivery: "queue"
  }), /not available/);
  chat.executions.clear();
  const prompts = [];
  chat.client.sdk.session.prompt = async input => { prompts.push(input); };
  await chat.handle({ type: "send", sessionID: session.id, text: "Hello", attachmentIDs: [] });
  assert.equal(prompts[0].text, "Hello");
});

test("a failed inbox refresh after acceptance does not report the message as unsent", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  t.mock.method(console, "error", () => {});
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  chat.client.sdk.session.prompt = async () => {};
  chat.client.sdk.session.inbox.list = async () => { throw new Error("Inbox unavailable"); };
  await chat.handle({ type: "send", sessionID: session.id, text: "Hello", attachmentIDs: [] });
  assert.ok(posted.some(message => message.type === "sent" && message.text === "Hello"));
  assert.ok(posted.some(message => message.type === "error" && message.message === "Inbox unavailable"));
});

test("an inbox failure does not prevent restoring the running execution", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  t.mock.method(console, "error", () => {});
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }),
    async () => ({ [session.id]: { type: "running" } }));
  await chat.handle({ type: "ready", sessionID: session.id });
  chat.executions.clear();
  chat.client.sdk.session.inbox.list = async () => { throw new Error("Inbox unavailable"); };
  await chat.refreshSession(session.id);
  assert.equal(posted.findLast(message => message.type === "execution").execution.state, "running");
  assert.equal(posted.findLast(message => message.type === "inbox").supported, false);
  assert.ok(posted.some(message => message.type === "error" && message.message === "Inbox unavailable"));
});

test("the selected agent is bound to the conversation and sent through the gateway", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const current = { ...session, agent: "build" };
  const { switchedAgents } = stubConnection(t, chat, async () => ({ data: [current], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: current.id });
  assert.ok(posted.some(message => message.type === "agents" &&
    message.agents.map(agent => agent.name).join(",") === "build,plan"));
  assert.ok(posted.some(message => message.type === "agentSelection" && message.name === "build"));
  await chat.handle({ type: "agent", sessionID: current.id, agentName: "plan" });
  assert.deepEqual(switchedAgents, [{ sessionID: current.id, agent: "plan" }]);
  assert.ok(posted.some(message => message.type === "agentSelection" && message.name === "plan"));
  assert.ok(posted.some(message => message.type === "agentChanged"));
});

test("the selected agent is used when a new conversation is created", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  let sessions = [];
  const { createdSessions } = stubConnection(t, chat, async () => ({ data: sessions, cursor: {} }));
  await chat.handle({ type: "ready" });
  await chat.handle({ type: "agent", sessionID: "", agentName: "plan" });
  sessions = [{ ...session, id: "created", title: "Created", agent: "plan" }];
  await chat.handle({ type: "new" });
  assert.deepEqual(createdSessions, [{
    location: { directory: "/workspace" }, model, agent: "plan"
  }]);
  assert.ok(posted.some(message => message.type === "selected" && message.sessionID === "created" && message.title === "Created"));
});

test("rename validates the title and updates the conversation without changing its selection", async t => {
  const { provider, posted, setInputValue, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const { renamedSessions } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  setInputValue("  Refined title  ");
  await chat.handle({ type: "rename", sessionID: session.id });
  assert.deepEqual(renamedSessions, [{ sessionID: session.id, title: "Refined title" }]);
  assert.ok(posted.some(message => message.type === "renamed" && message.title === "Refined title"));
  assert.ok(posted.some(message => message.type === "renameFinished"));
  assert.equal(chat.sessionID, session.id);
  setInputValue("  ");
  await assert.rejects(chat.handle({ type: "rename", sessionID: session.id }), /cannot be empty/);
  assert.equal(renamedSessions.length, 1);
});

test("history search, archive with undo, and usage totals use the gateway", async t => {
  const { provider, posted, dialogs, setChoice, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const used = { ...session, cost: 0.25, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 50, write: 0 } } };
  const other = { ...session, id: "other", title: "Other" };
  const list = t.mock.fn(async input => ({ data: input.search ? [other] : [used, other], cursor: {} }));
  const { renamedSessions: updates, listModels, listMessages } = stubConnection(t, chat, list);
  listModels.mock.mockImplementation(async () => ({ data: [{ ...model, name: "Chat", enabled: true, limit: { context: 1000 } }] }));
  listMessages.mock.mockImplementation(async () => ({ data: [
    { id: "u1", type: "user", text: "Hi" },
    { id: "a1", type: "assistant", content: [], tokens: { input: 300, output: 40, reasoning: 0, cache: { read: 60, write: 0 } }, time: { completed: 1 } }
  ], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  assert.deepEqual(posted.findLast(message => message.type === "usage"),
    { type: "usage", sessionID: session.id, tokens: 175, cost: 0.25, compacting: false, context: 400, contextLimit: 1000 });

  await chat.handle({ type: "searchSessions", query: "  Oth " });
  assert.equal(list.mock.calls.at(-1).arguments[0].search, "Oth");
  assert.deepEqual(posted.findLast(message => message.type === "sessions"),
    { type: "sessions", sessions: [{ id: "other", title: "Other" }], truncated: false, query: "Oth" });
  assert.equal(chat.sessions.has(session.id), true);

  setChoice("Undo");
  await chat.handle({ type: "archive", sessionID: session.id });
  assert.deepEqual(updates[0], { sessionID: session.id, archived: true });
  assert.ok(posted.some(message => message.type === "deleted" && message.sessionID === session.id));
  assert.ok(posted.some(message => message.type === "sessionActionFinished"));
  await settle();
  await settle();
  assert.match(dialogs.at(-1)[0], /"Original" was archived/);
  assert.deepEqual(updates[1], { sessionID: session.id, archived: false });
  assert.equal(chat.sessionID, session.id);

  chat.setExecution(session.id, { state: "running" });
  await assert.rejects(chat.handle({ type: "archive", sessionID: session.id }), /Wait for the response/);
  assert.equal(updates.length, 2);
});

test("fork and edit create a fork and restore the edited prompt with its files", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const fork = { ...session, id: "fork", title: "Original (fork)" };
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session, fork], cursor: {} }));
  listMessages.mock.mockImplementation(async () => ({ data: [
    { id: "u1", type: "user", text: "Fix @src/app.ts", files: [{ name: "src/app.ts", mime: "text/plain",
      source: { type: "uri", uri: "file:///workspace/src/app.ts" }, mention: { start: 4, end: 15, text: "@src/app.ts" } }] }
  ], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  const forks = [];
  chat.client.sdk.session.fork = async input => { forks.push(input); return fork; };

  await chat.handle({ type: "fork", sessionID: session.id });
  assert.deepEqual(forks[0], { sessionID: session.id });
  assert.equal(chat.sessionID, fork.id);

  await assert.rejects(chat.handle({ type: "editMessage", sessionID: fork.id, messageID: "missing" }), /no longer available/);
  chat.setExecution(fork.id, { state: "running" });
  await assert.rejects(chat.handle({ type: "editMessage", sessionID: fork.id, messageID: "u1" }), /Wait for the response/);
  chat.executions.clear();
  await chat.handle({ type: "editMessage", sessionID: fork.id, messageID: "u1" });
  assert.deepEqual(forks[1], { sessionID: fork.id, before: "u1" });
  assert.equal(posted.findLast(message => message.type === "attachmentAdded").label, "@src/app.ts");
  assert.deepEqual(posted.findLast(message => message.type === "draft"), { type: "draft", sessionID: fork.id, text: "Fix @src/app.ts" });
  const [attachment] = chat.attachments.values();
  assert.equal(attachment.mentionText, "@src/app.ts");
  assert.equal(attachment.file.mention, undefined);
});

test("export opens the full conversation as an unsaved Markdown document", async t => {
  const { provider, vscode, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  listMessages.mock.mockImplementation(async input => input.cursor
    ? { data: [{ id: "a1", type: "assistant", content: [{ type: "text", text: "Done" }], time: { created: 1, completed: 2 } }], cursor: {} }
    : { data: [{ id: "u1", type: "user", text: "Hello" }], cursor: { next: "page2" } });
  const opened = [];
  vscode.workspace.isTrusted = false;
  vscode.workspace.openTextDocument = async options => { opened.push(options); return options; };
  await chat.handle({ type: "exportMarkdown", sessionID: session.id });
  assert.equal(opened[0].language, "markdown");
  assert.match(opened[0].content, /^# Original\n\n## You\n\n```text\nHello\n```\n\n## OpenCode\n\nDone\n$/);
});

test("usage, compaction and completion notifications follow OpenCode events", async t => {
  const { provider, posted, invoked, dialogs, setChoice, setVisible, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const { events } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  events.mock.restore();
  const data = { sessionID: session.id };
  const stream = [
    { type: "session.execution.started", data },
    { type: "session.usage.updated", data: { ...data, cost: 1.5, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } },
    { type: "session.compaction.started", data: { ...data, reason: "manual" } },
    { type: "session.compaction.ended", data: { ...data, reason: "manual", text: "Summary" } },
    { type: "session.execution.succeeded", data },
    { type: "session.execution.started", data },
    { type: "session.execution.interrupted", data }
  ];
  chat.client.sdk.event = { subscribe: async function* ({ signal }) {
    for (const event of stream) yield { created: 1, ...event };
    await new Promise(resolve => signal.addEventListener("abort", resolve));
  } };
  setVisible(false);
  setChoice("Open");
  void chat.events();
  for (let i = 0; i < 6; i++) await settle();
  const usage = posted.filter(message => message.type === "usage" && message.tokens === 15);
  assert.deepEqual(usage.slice(0, 3).map(message => message.compacting), [false, true, false]);
  assert.equal(usage[0].cost, 1.5);
  const notifications = dialogs.filter(([text]) => /finished answering/.test(text));
  assert.equal(notifications.length, 1);
  assert.match(notifications[0][0], /"Original"/);
  assert.ok(invoked.includes("opencodeCompanion.chat.focus"));
});

test("retry uses only the last saved prompt of the selected conversation", async t => {
  const { provider, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  listMessages.mock.mockImplementation(async () => ({
    data: [
      { id: "old", type: "user", text: "Old request" },
      { id: "last", type: "user", text: "Last request", files: [{
        data: "YQ==", mime: "text/plain", source: { type: "inline" }, name: "notes.txt"
      }] }
    ],
    cursor: {}
  }));
  await chat.handle({ type: "ready", sessionID: session.id });
  const prompt = t.mock.fn(async () => {});
  chat.client.sdk.session.prompt = prompt;
  const request = { type: "retry", sessionID: session.id, messageID: "last", text: "Ignored" };
  await assert.rejects(chat.handle({ ...request, sessionID: "other" }), /last request changed/);
  await assert.rejects(chat.handle({ ...request, messageID: "old" }), /last request changed/);
  assert.equal(prompt.mock.callCount(), 0);
  await chat.handle(request);
  assert.deepEqual(prompt.mock.calls[0].arguments, [{
    sessionID: session.id,
    text: "Last request",
    files: [{
      uri: "data:text/plain;base64,YQ==",
      source: { type: "inline" },
      name: "notes.txt",
      description: undefined,
      mention: undefined
    }]
  }]);
});

test("active selections and workspace mentions are sent as OpenCode file context", async t => {
  const { provider, vscode, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  vscode.window.activeTextEditor = {
    document: {
      uri: {
        scheme: "file",
        fsPath: "/workspace/src/app.ts",
        toString: () => "file:///workspace/src/app.ts"
      },
      isDirty: true,
      getText: selection => selection ? "selected()" : "unsaved file"
    },
    selection: { isEmpty: false, start: { line: 2 }, end: { line: 3 } }
  };
  await chat.handle({ type: "attachActive", sessionID: session.id });
  const selectionID = posted.findLast(message => message.type === "attachmentAdded").id;
  const prompts = [];
  chat.client.sdk.session.prompt = async input => { prompts.push(input); };
  await chat.handle({ type: "send", text: "Inspect this selection", attachmentIDs: [selectionID] });
  assert.deepEqual(prompts[0].files, [{
    uri: `data:text/plain;base64,${Buffer.from("selected()").toString("base64")}`,
    source: { type: "inline" },
    name: "src/app.ts",
    description: "Selection, lines 3-4"
  }]);

  await chat.handle({ type: "attachWorkspaceFile", sessionID: session.id, path: "src/app.ts" });
  const fileID = posted.findLast(message => message.type === "attachmentAdded").id;
  await chat.handle({ type: "send", text: "Read @src/app.ts", attachmentIDs: [fileID] });
  assert.equal(prompts[1].files[0].uri, pathToFileURL(path.resolve("/workspace", "src", "app.ts")).toString());
  assert.deepEqual(prompts[1].files[0].mention, {
    start: 5, end: 16, text: "@src/app.ts"
  });
  await assert.rejects(
    chat.handle({ type: "attachWorkspaceFile", sessionID: session.id, path: "../outside.ts" }),
    /outside the selected workspace/
  );
});

test("an untrusted workspace can read history but cannot mutate an OpenCode session", async t => {
  const { provider, vscode, posted, dialogs, onMessage, setChoice, dispose } = setup();
  t.after(dispose);
  vscode.workspace.isTrusted = false;
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  onMessage({ type: "ready" });
  await settle();
  await chat.handle({ type: "select", sessionID: session.id });
  assert.ok(posted.some(message => message.type === "messages"));

  const mutate = t.mock.fn();
  Object.assign(chat.client.sdk.session, { create: mutate, prompt: mutate, switchModel: mutate, remove: mutate, interrupt: mutate });
  chat.client.sdk.permission.reply = mutate;
  setChoice("Delete");
  for (const message of [
    { type: "new" },
    { type: "send", text: "Hello" },
    { type: "retry", sessionID: session.id, messageID: "last" },
    { type: "model", modelKey: '["fixture","chat"]', sessionID: session.id },
    { type: "permission", requestID: "req_fixture", decision: "once" },
    { type: "stop", sessionID: session.id },
    { type: "delete", sessionID: session.id }
  ]) {
    await assert.rejects(chat.handle(message), /Trust this folder/, message.type);
  }
  assert.equal(mutate.mock.callCount(), 0);
  assert.equal(dialogs.length, 0);
  assert.ok(posted.some(message => message.type === "deleteFinished"));
});

test("dropped files with any MIME parameters and dropped workspace URIs attach context safely", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "opencode-drop-uri-"));
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all([mkdir(workspace), mkdir(outside)]);
  const insideFile = path.join(workspace, "data.custom");
  const outsideFile = path.join(outside, "secret.txt");
  await Promise.all([writeFile(insideFile, "payload"), writeFile(outsideFile, "secret")]);

  const { provider, posted, dispose } = setup(workspace);
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });

  await chat.handle({
    type: "attachDroppedFile",
    sessionID: session.id,
    name: "Makefile",
    mimeType: "text/plain; charset=utf-8",
    data: Buffer.from("all:").toString("base64")
  });
  assert.equal(posted.findLast(message => message.type === "attachmentAdded").label, "Makefile");

  await chat.handle({
    type: "attachDroppedUris",
    sessionID: session.id,
    uris: [pathToFileURL(insideFile).toString()]
  });
  assert.equal(posted.findLast(message => message.type === "attachmentAdded").label, "@data.custom");

  await assert.rejects(
    chat.handle({ type: "attachDroppedUris", sessionID: session.id, uris: [pathToFileURL(outsideFile).toString()] }),
    /selected workspace/
  );
  assert.equal(posted.at(-1).type, "attachmentFailed");
});
