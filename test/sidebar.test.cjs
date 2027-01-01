const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { mkdtemp, mkdir, readFile, writeFile, rm, symlink } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { OpenCodeGateway } = require("../dist/openCodeGateway.js");

function setup(workspacePath = "/workspace", reviewStorageValues = new Map(), initialSettings = {}, workspaceStorageValues = new Map()) {
  let provider;
  let command;
  let disposeView;
  let visibilityChanged;
  let listenerDisposed = false;
  let onMessage;
  const posted = [];
  const outputs = new Map();
  const textDocuments = new Map();
  const editorEdits = [];
  const workspaceEdits = [];
  const settingsValues = new Map(Object.entries(initialSettings));
  const configurationListeners = [];
  const commands = new Map();
  const outputLogs = [];
  const clipboard = [];
  const openedUris = [];
  const providers = new Map();
  const getConfiguration = section => ({
    get: (key, defaultValue = undefined) => {
      const qualified = `${section}.${key}`;
      if (settingsValues.has(qualified)) return settingsValues.get(qualified);
      if (settingsValues.has(key)) return settingsValues.get(key);
      return defaultValue;
    }
  });
  const setSetting = (key, value) => {
    if (value === undefined) settingsValues.delete(key);
    else settingsValues.set(key, value);
  };
  const fireConfigurationChange = affected => {
    const keys = Array.isArray(affected) ? affected : [affected];
    for (const listener of configurationListeners) {
      listener({
        affectsConfiguration: section => keys.some(key => key === section || key.startsWith(`${section}.`))
      });
    }
  };
  const offsetAt = (text, position) => {
    let offset = 0;
    for (let line = 0; line < position.line; line++) {
      const newline = text.indexOf("\n", offset);
      if (newline < 0) return text.length;
      offset = newline + 1;
    }
    return Math.min(offset + position.character, text.length);
  };
  class WorkspaceEdit {
    operations = [];
    createFile(uri, options) { this.operations.push({ type: "create", uri, options }); }
    insert(uri, position, text) { this.operations.push({ type: "insert", uri, position, text }); }
    deleteFile(uri, options) { this.operations.push({ type: "delete", uri, options }); }
  }
  const globalState = {
    get: (key, defaultValue) => reviewStorageValues.has(key) ? reviewStorageValues.get(key) : defaultValue,
    update: async (key, value) => {
      if (value === undefined) reviewStorageValues.delete(key);
      else reviewStorageValues.set(key, value);
    }
  };
  const workspaceState = {
    get: (key, defaultValue) => workspaceStorageValues.has(key) ? workspaceStorageValues.get(key) : defaultValue,
    update: async (key, value) => {
      if (value === undefined) workspaceStorageValues.delete(key);
      else workspaceStorageValues.set(key, value);
    }
  };
  const invoked = [];
  let choice;
  let inputValue = "Renamed conversation";
  const dialogs = [];
  const translations = require("../l10n/bundle.l10n.fr.json");
  const vscode = {
    env: {
      language: "en",
      clipboard: { writeText: async value => { clipboard.push(value); } },
      openExternal: async uri => { openedUris.push(uri); return true; }
    },
    l10n: { t: (message, ...args) => {
      const localized = vscode.env.language.startsWith("fr") ? translations[message] ?? message : message;
      return localized.replace(/\{(\d+)\}/g, (match, index) => args[index] ?? match);
    } },
    Uri: {
      joinPath: (...parts) => {
        const base = parts[0];
        if (!base || typeof base !== "object") return parts.join("/");
        const joined = [base.path || base.fsPath || "", ...parts.slice(1)].join("/").replace(/\/+/g, "/");
        const local = base.scheme === "file" || base.scheme === "vscode-remote";
        return {
          ...base, path: joined, fsPath: local ? joined : base.fsPath ?? "",
          toString: () => `${base.scheme}://${base.authority ?? ""}${joined}`
        };
      },
      from: ({ scheme, path: fsPath = "", authority, query, fragment }) => ({
        scheme, fsPath, path: fsPath, authority, query, fragment,
        toString: () => `${scheme}:/${String(fsPath).replace(/^\/+/, "")}`
      }),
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
    EndOfLine: { LF: 1, CRLF: 2 },
    WorkspaceEdit,
    workspace: {
      isTrusted: true,
      textDocuments: [],
      workspaceFolders: [{ uri: { scheme: "file", fsPath: workspacePath } }],
      registerTextDocumentContentProvider: (scheme, provider) => {
        providers.set(scheme, provider);
        return { dispose() {} };
      },
      fs: { stat: async () => ({ type: 1 }) },
      findFiles: async () => [],
      openTextDocument: async uri => {
        if (uri.scheme !== "file") return { uri, lineCount: 1 };
        if (textDocuments.has(uri.fsPath)) return textDocuments.get(uri.fsPath);
        const content = await readFile(uri.fsPath, "utf8");
        const document = {
          uri,
          content,
          getText() { return this.content; },
          get lineCount() { return this.content.split(/\r\n|\r|\n/).length; },
          get eol() { return this.content.includes("\r\n") ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF; },
          positionAt(offset) {
            const prefix = this.content.slice(0, offset);
            const line = (prefix.match(/\n/g) || []).length;
            const lastLine = prefix.slice(prefix.lastIndexOf("\n") + 1).replace(/\r$/, "");
            return { line, character: lastLine.length };
          }
        };
        textDocuments.set(uri.fsPath, document);
        vscode.workspace.textDocuments.push(document);
        return document;
      },
      applyEdit: async edit => {
        workspaceEdits.push(edit.operations);
        for (const operation of edit.operations) {
          if (operation.type === "create") await writeFile(operation.uri.fsPath, "", { flag: "wx" });
          else if (operation.type === "insert") {
            const content = await readFile(operation.uri.fsPath, "utf8");
            const offset = offsetAt(content, operation.position);
            await writeFile(operation.uri.fsPath, content.slice(0, offset) + operation.text + content.slice(offset));
          } else if (operation.type === "delete") await rm(operation.uri.fsPath);
        }
        return true;
      },
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      getConfiguration,
      onDidChangeConfiguration: listener => {
        configurationListeners.push(listener);
        return { dispose() { const index = configurationListeners.indexOf(listener); if (index >= 0) configurationListeners.splice(index, 1); } };
      }
    },
    window: {
      createOutputChannel: () => ({
        appendLine: line => outputLogs.push(line),
        clear: () => { outputLogs.length = 0; },
        show: () => {},
        dispose: () => {}
      }),
      createTreeView: () => ({ dispose() {} }),
      activeTextEditor: undefined,
      activeTerminal: undefined,
      onDidStartTerminalShellExecution: () => ({ dispose() {} }),
      showTextDocument: async document => ({
        document,
        edit: async callback => {
          const replacements = [];
          const accepted = callback({
            replace: (range, text) => replacements.push({ range, text })
          });
          if (accepted === false) return false;
          if (!replacements.length) return true;
          let updated = document.getText();
          for (const replacement of replacements.reverse()) {
            const start = offsetAt(updated, replacement.range.start);
            const end = offsetAt(updated, replacement.range.end);
            updated = updated.slice(0, start) + replacement.text + updated.slice(end);
          }
          document.content = updated;
          editorEdits.push(replacements);
          await writeFile(document.uri.fsPath, updated);
          return true;
        }
      }),
      showWarningMessage: async (...args) => { dialogs.push(args); return choice; },
      showInformationMessage: async (...args) => { dialogs.push(args); return choice; },
      showErrorMessage: async (...args) => { dialogs.push(args); return choice; },
      showQuickPick: async (...args) => { dialogs.push(args); return choice; },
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
        commands.set(id, handler);
        if (id === "opencodeCompanion.open") command = handler;
        return { dispose() {} };
      },
      executeCommand: id => { invoked.push(id); }
    }
  };
  const load = Module._load;
  for (const file of ["extension", "chatController", "chatWebview", "codeChanges", "ignoredChanges", "explorerDropView", "workspaceContext", "terminalOutput", "serviceManager", "serviceActions"]) {
    delete require.cache[require.resolve(`../dist/${file}.js`)];
  }
  Module._load = function (id, ...args) {
    return id === "vscode" ? vscode : load.call(this, id, ...args);
  };
  let extension;
  try { extension = require("../dist/extension.js"); }
  finally { Module._load = load; }

  const context = { extensionUri: "/extension", globalState, workspaceState, subscriptions: [] };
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
    provider, view, vscode, posted, command, commands, invoked, dialogs, translations, globalState, reviewStorageValues,
    workspaceState, workspaceStorageValues,
    editorEdits, workspaceEdits, outputLogs, clipboard, openedUris, providers,
    settings: { set: setSetting, fire: fireConfigurationChange },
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
  assert.match(view.webview.html, /"submitAnswers":"Envoyer les réponses"/);
  assert.match(view.webview.html, /"cancelQuestion":"Annuler la question"/);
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
        form: { list: async () => [], reply: async () => {}, cancel: async () => {} },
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

function workspaceStorageKey(prefix, directory) {
  const workspace = path.resolve(directory);
  return `${prefix}:${encodeURIComponent(process.platform === "win32" ? workspace.toLowerCase() : workspace)}`;
}

function reviewMessages(files = ["src/app.ts"], sessionID = session.id) {
  return {
    data: [
      { id: `msg_${sessionID}`, type: "user", text: "Edit the project" },
      { id: "answer", type: "assistant", content: [], time: { created: 0, completed: 1 },
        snapshot: { start: "before", end: "after", files } }
    ],
    cursor: {}
  };
}

test("loads cumulative and per-response changes only for the selected conversation", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const second = { ...session, id: "another-session" };
  stubConnection(t, chat, async () => ({ data: [session, second], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages();
  const requests = [];
  chat.client.sdk.session.diff = async input => {
    requests.push(input);
    return [{ file: "src/app.ts", status: "modified", additions: 2, deletions: 1,
      patch: "@@ -1 +1,2 @@\n-old\n+new\n+extra\n" }];
  };
  await chat.select(session.id);
  posted.length = 0;
  await chat.handle({ type: "responseChanges", sessionID: session.id, messageID: "answer" });
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const expected = { sessionID: session.id, from: "msg_session", to: "msg_session", context: 1_000_000 };
  assert.deepEqual(requests, [expected, expected]);
  assert.equal(posted.find(message => message.type === "responseChanges").files[0].textDiff, true);
  assert.deepEqual(posted.find(message => message.type === "conversationChanges").files.map(file => ({
    path: file.path, status: file.status, additions: file.additions, deletions: file.deletions, complete: file.complete
  })), [{ path: "src/app.ts", status: "modified", additions: 2, deletions: 1, complete: true }]);
  await assert.rejects(chat.handle({ type: "loadReview", sessionID: "another-session" }),
    /Select a valid conversation first/);
  assert.equal(posted.some(message => message.type === "conversationChanges" &&
    message.sessionID === "another-session"), false);
  let finish;
  chat.client.sdk.message.list = () => new Promise(resolve => { finish = resolve; });
  const selecting = chat.select(second.id);
  await chat.handle({ type: "loadReview", sessionID: second.id });
  assert.deepEqual(posted.findLast(message => message.type === "conversationChanges").files, []);
  assert.equal(requests.length, 2);
  finish({ data: [], cursor: {} });
  await selecting;
});

test("an unavailable diff API reports a localized error, leaves chat usable and allows retry", async t => {
  const { provider, posted, vscode, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages();
  await chat.select(session.id);
  chat.client.sdk.session.diff = async () => {
    throw Object.assign(new Error("Not found"), { name: "ClientError", cause: { status: 404 } });
  };
  vscode.env.language = "fr";
  await assert.rejects(chat.handle({ type: "loadReview", sessionID: session.id }), /Ce service OpenCode ne fournit pas/);
  await chat.handle({ type: "refresh" });
  assert.equal(posted.findLast(message => message.type === "messages").messages[0].text, "Edit the project");
  chat.client.sdk.session.diff = async () => [{ file: "src/app.ts", status: "modified", additions: 1, deletions: 1,
    patch: "@@ -30 +30 @@\n-old\n+new\n" }];
  await chat.handle({ type: "loadReview", sessionID: session.id });
  assert.equal(posted.findLast(message => message.type === "conversationChanges").files[0].complete, false);
  await assert.rejects(chat.handle({ type: "undoReviewFile", path: "src/app.ts", sessionID: session.id }),
    /Le diff complet est indisponible/);
});

test("review decisions persist across panel recreation and stay isolated by conversation", async t => {
  const { provider, view, posted, dispose, reviewStorageValues } = setup("/workspace/project");
  t.after(dispose);
  const chat = provider.chat;
  const secondSession = { id: "another-session", title: "Another", model };
  stubConnection(t, chat, async () => ({ data: [session, secondSession], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async ({ sessionID }) => reviewMessages(["src/app.ts"], sessionID);
  chat.client.sdk.session.diff = async () => [{
    file: "src/app.ts", status: "modified", additions: 1, deletions: 1,
    patch: "@@ -1 +1 @@\n-old\n+new\n"
  }];
  await chat.handle({ type: "select", sessionID: session.id });
  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const file = posted.find(message => message.type === "conversationChanges").files[0];
  const blockID = file.blocks[0].id;
  await assert.rejects(chat.handle({ type: "reviewDecision", sessionID: session.id, path: "../outside.ts",
    target: "file", id: "../outside.ts", reviewed: true }), /not part of the conversation review/);
  await assert.rejects(chat.handle({ type: "reviewDecision", sessionID: session.id, path: file.path,
    target: "block", id: "unknown-block", reviewed: true }), /no longer available/);
  assert.equal(reviewStorageValues.size, 0);
  await chat.handle({ type: "reviewDecision", sessionID: session.id, path: file.path,
    target: "file", id: file.path, reviewed: true });
  await chat.handle({ type: "reviewDecision", sessionID: session.id, path: file.path,
    target: "block", id: blockID, reviewed: true });
  const [saved] = reviewStorageValues.values();
  assert.equal(saved.length, 2);
  assert.ok(saved.includes(blockID));
  assert.ok(saved.every(id => /^[a-f0-9]+$/.test(id)), "Only review identifiers should be persisted.");

  await chat.handle({ type: "select", sessionID: secondSession.id });
  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: secondSession.id });
  const secondFile = posted.find(message => message.type === "conversationChanges").files[0];
  assert.equal(secondFile.reviewed, false);
  assert.equal(secondFile.blocks[0].reviewed, false);

  const otherWorkspace = setup("/workspace/other", reviewStorageValues);
  t.after(otherWorkspace.dispose);
  const otherChat = otherWorkspace.provider.chat;
  stubConnection(t, otherChat, async () => ({ data: [session], cursor: {} }));
  await otherChat.handle({ type: "ready" });
  otherChat.client.sdk.session.get = async () => ({});
  otherChat.client.sdk.message.list = chat.client.sdk.message.list;
  otherChat.client.sdk.session.diff = chat.client.sdk.session.diff;
  await otherChat.handle({ type: "select", sessionID: session.id });
  otherWorkspace.posted.length = 0;
  await otherChat.handle({ type: "loadReview", sessionID: session.id });
  assert.equal(otherWorkspace.posted.find(message => message.type === "conversationChanges").files[0].reviewed, false);
  await otherChat.handle({ type: "reviewDecision", sessionID: session.id, path: "src/app.ts",
    target: "file", id: "src/app.ts", reviewed: true });
  assert.equal(reviewStorageValues.size, 2);

  await provider.render(view);
  const reopened = provider.chat;
  stubConnection(t, reopened, async () => ({ data: [session, secondSession], cursor: {} }));
  await reopened.handle({ type: "ready" });
  reopened.client.sdk.session.get = async () => ({});
  reopened.client.sdk.message.list = chat.client.sdk.message.list;
  reopened.client.sdk.session.diff = chat.client.sdk.session.diff;
  await reopened.handle({ type: "select", sessionID: session.id });
  posted.length = 0;
  await reopened.handle({ type: "loadReview", sessionID: session.id });
  const restored = posted.find(message => message.type === "conversationChanges").files[0];
  assert.equal(restored.reviewed, true);
  assert.equal(restored.blocks[0].reviewed, true);
  reopened.client.sdk.session.diff = async () => [{
    file: "src/app.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-old\n+newer\n"
  }];
  await reopened.handle({ type: "refresh" });
  await reopened.handle({ type: "loadReview", sessionID: session.id });
  const updated = posted.findLast(message => message.type === "conversationChanges").files[0];
  assert.equal(updated.reviewed, false);
  assert.equal(updated.blocks[0].reviewed, false);
});

test("review restores persist in workspace state across panel recreation without touching global review storage", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-review-persist-"));
  await mkdir(path.join(directory, "src"), { recursive: true });
  await writeFile(path.join(directory, "src", "added.ts"), "new file\n");
  const { provider, view, posted, dispose, setChoice, workspaceStorageValues, reviewStorageValues } = setup(directory);
  t.after(async () => { dispose(); await rm(directory, { recursive: true, force: true }); });
  setChoice("Undo changes");
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages(["src/added.ts"]);
  chat.client.sdk.session.diff = async () => [{
    file: "src/added.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+new file\n"
  }];
  await chat.select(session.id);
  const restoreKey = workspaceStorageKey("review-restores", directory);
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/added.ts" });
  await assert.rejects(readFile(path.join(directory, "src", "added.ts"), "utf8"), { code: "ENOENT" });
  assert.equal(reviewStorageValues.size, 0);
  assert.ok(workspaceStorageValues.has(restoreKey));
  const saved = workspaceStorageValues.get(restoreKey);
  assert.deepEqual(Object.keys(saved), [session.id]);
  const [fileID] = Object.keys(saved[session.id]);
  assert.equal(saved[session.id][fileID], "new file\n");

  await provider.render(view);
  const reopened = provider.chat;
  stubConnection(t, reopened, async () => ({ data: [session], cursor: {} }));
  await reopened.handle({ type: "ready" });
  reopened.client.sdk.session.get = async () => ({});
  reopened.client.sdk.message.list = async () => reviewMessages(["src/added.ts"]);
  reopened.client.sdk.session.diff = async () => [{
    file: "src/added.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+new file\n"
  }];
  await reopened.select(session.id);
  posted.length = 0;
  await reopened.handle({ type: "loadReview", sessionID: session.id });
  const restored = posted.findLast(message => message.type === "conversationChanges").files
    .find(file => file.path === "src/added.ts");
  assert.equal(restored.restoreAvailable, true);
  setChoice("Restore changes");
  await reopened.handle({ type: "restoreReviewFile", sessionID: session.id, path: "src/added.ts" });
  assert.equal(await readFile(path.join(directory, "src", "added.ts"), "utf8"), "new file\n");
  assert.equal(workspaceStorageValues.has(restoreKey), false);
  assert.equal(reviewStorageValues.size, 0);
  await assert.rejects(reopened.handle({ type: "restoreReviewFile", sessionID: session.id, path: "src/added.ts" }),
    /no review change to restore/);
});

test("review restores without a current file are cleared when loading the review", async t => {
  const directory = "/workspace";
  const restoreKey = workspaceStorageKey("review-restores", directory);
  const workspaceStorageValues = new Map([[restoreKey, { [session.id]: { stale: "old content\n" } }]]);
  const { provider, posted, dispose } = setup(directory, new Map(), {}, workspaceStorageValues);
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages(["src/app.ts"]);
  chat.client.sdk.session.diff = async () => [{
    file: "src/app.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-old\n+new\n"
  }];
  await chat.select(session.id);
  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const file = posted.findLast(message => message.type === "conversationChanges").files[0];
  assert.equal(file.restoreAvailable, false);
  assert.equal(workspaceStorageValues.has(restoreKey), false);
});

test("staged revert turns persist in workspace state and are forgotten when no longer recoverable", async t => {
  const directory = "/workspace";
  const stagedKey = workspaceStorageKey("staged-revert", directory);
  const workspaceStorageValues = new Map([[stagedKey, { [session.id]: "u1" }]]);
  const { provider, view, posted, dispose, setChoice, workspaceStorageValues: storage } =
    setup(directory, new Map(), {}, workspaceStorageValues);
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  let revert = { messageID: "u1", snapshot: "snap" };
  chat.client.sdk.session.get = async () => (revert ? { revert } : {});
  chat.client.sdk.message.list = async () => reviewMessages(["src/app.ts"]);
  chat.client.sdk.session.diff = async () => [];
  const stages = [];
  const clears = [];
  chat.client.sdk.session.revert = {
    stage: async input => { stages.push(input); revert = { messageID: input.messageID, snapshot: "snap" }; },
    clear: async input => { clears.push(input); revert = undefined; }
  };
  await chat.select(session.id);
  assert.equal(storage.get(stagedKey)[session.id], "u1");
  assert.deepEqual(posted.findLast(message => message.type === "messages").turnChange,
    { messageID: "u1", action: "restore" });

  setChoice("Restore changes");
  await chat.handle({ type: "changeTurn", sessionID: session.id, messageID: "u1", action: "restore" });
  assert.deepEqual(clears, [{ sessionID: session.id }]);
  assert.equal(storage.has(stagedKey), false);

  setChoice("Undo changes");
  await chat.handle({ type: "changeTurn", sessionID: session.id, messageID: "msg_session", action: "undo" });
  assert.deepEqual(stages, [{ sessionID: session.id, messageID: "msg_session", files: true }]);
  assert.equal(storage.get(stagedKey)[session.id], "msg_session");

  await provider.render(view);
  const reopened = provider.chat;
  stubConnection(t, reopened, async () => ({ data: [session], cursor: {} }));
  await reopened.handle({ type: "ready" });
  assert.equal(storage.get(stagedKey)[session.id], "msg_session");
  reopened.client.sdk.session.get = async () => ({});
  reopened.client.sdk.message.list = async () => reviewMessages(["src/app.ts"]);
  reopened.client.sdk.session.diff = async () => [];
  await reopened.select(session.id);
  assert.equal(storage.has(stagedKey), false);
  assert.equal(posted.findLast(message => message.type === "messages" && message.sessionID === session.id).turnChange.action, "undo");
});

test("corrupted review workspace state is cleared with localized errors without blocking the chat", async t => {
  const directory = "/workspace";
  const stagedKey = workspaceStorageKey("staged-revert", directory);
  const restoresKey = workspaceStorageKey("review-restores", directory);
  const workspaceStorageValues = new Map([
    [stagedKey, { [session.id]: 42 }],
    [restoresKey, { [session.id]: { file: 7 } }]
  ]);
  const { provider, posted, translations, dispose } = setup(directory, new Map(), {}, workspaceStorageValues);
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  assert.equal(workspaceStorageValues.has(stagedKey), false);
  assert.equal(workspaceStorageValues.has(restoresKey), false);
  const errors = posted.filter(message => message.type === "error").map(message => message.message);
  assert.ok(errors.includes("The saved staged revert state was invalid and has been cleared."));
  assert.ok(errors.includes("The saved review restores were invalid and have been cleared."));
  assert.equal(translations["The saved staged revert state was invalid and has been cleared."],
    "L'état d'annulation enregistré était invalide et a été effacé.");
  assert.equal(translations["The saved review restores were invalid and have been cleared."],
    "Les restaurations de revue enregistrées étaient invalides et ont été effacées.");
  chat.client.sdk.session.get = async () => ({});
  await chat.select(session.id);
  assert.equal(posted.some(message => message.type === "messages" && message.sessionID === session.id), true);
});

test("conversation drafts debounce, flush before switching, and persist per conversation in workspace state", async t => {
  const directory = "/workspace";
  const draftsKey = workspaceStorageKey("conversation-drafts", directory);
  const { provider, view, posted, dispose, workspaceStorageValues, reviewStorageValues } = setup(directory);
  t.after(dispose);
  const chat = provider.chat;
  const second = { ...session, id: "another-session", title: "Another" };
  stubConnection(t, chat, async () => ({ data: [session, second], cursor: {} }));
  await chat.handle({ type: "ready" });
  await chat.handle({ type: "select", sessionID: session.id });
  await chat.handle({ type: "saveDraft", text: "First draft", sessionID: session.id });
  assert.equal(workspaceStorageValues.has(draftsKey), false, "Drafts are persisted after the debounce.");
  await new Promise(resolve => setTimeout(resolve, 300));
  await settle();
  assert.equal(workspaceStorageValues.get(draftsKey).drafts[session.id], "First draft");

  chat.addAttachment({ label: "src/app.ts", kind: "file", mentionText: "@src/app.ts",
    file: { uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" } } });
  const attachmentID = posted.findLast(message => message.type === "attachmentAdded").id;
  await settle();
  const storedAttachments = workspaceStorageValues.get(draftsKey).attachments[session.id];
  assert.deepEqual(storedAttachments.map(({ id, label }) => ({ id, label })),
    [{ id: attachmentID, label: "src/app.ts" }]);

  await chat.handle({ type: "saveDraft", text: "First draft edited", sessionID: session.id });
  await chat.handle({ type: "select", sessionID: second.id });
  assert.equal(workspaceStorageValues.get(draftsKey).drafts[session.id], "First draft edited",
    "Switching conversations flushes the pending draft.");
  assert.equal(posted.some(message => message.type === "draft" && message.sessionID === second.id), false);
  assert.equal(chat.attachments.size, 0);

  await chat.handle({ type: "saveDraft", text: "Second draft edited", sessionID: second.id });
  await chat.handle({ type: "select", sessionID: session.id });
  assert.deepEqual({ ...posted.findLast(message => message.type === "draft" && message.sessionID === session.id) },
    { type: "draft", sessionID: session.id, text: "First draft edited",
      attachments: [{ id: attachmentID, label: "src/app.ts" }] });
  assert.deepEqual([...chat.attachments.values()].map(({ label }) => label), ["src/app.ts"]);
  assert.equal(workspaceStorageValues.get(draftsKey).drafts[second.id], "Second draft edited");
  assert.equal(workspaceStorageValues.get(draftsKey).attachments[second.id], undefined);
  assert.equal(reviewStorageValues.size, 0);

  posted.length = 0;
  await provider.render(view);
  const reopened = provider.chat;
  stubConnection(t, reopened, async () => ({ data: [session, second], cursor: {} }));
  await reopened.handle({ type: "ready", sessionID: session.id });
  assert.deepEqual({ ...posted.findLast(message => message.type === "draft" && message.sessionID === session.id) },
    { type: "draft", sessionID: session.id, text: "First draft edited",
      attachments: [{ id: attachmentID, label: "src/app.ts" }] });
  assert.deepEqual([...reopened.attachments.values()].map(({ label }) => label), ["src/app.ts"]);

  posted.length = 0;
  await reopened.handle({ type: "select", sessionID: second.id });
  assert.deepEqual({ ...posted.findLast(message => message.type === "draft" && message.sessionID === second.id) },
    { type: "draft", sessionID: second.id, text: "Second draft edited" });
  assert.equal(reopened.attachments.size, 0);
  assert.equal(reviewStorageValues.size, 0);
});

test("a new-conversation draft is restored on reopen, migrated to the created conversation, and cleared after sending", async t => {
  const directory = "/workspace";
  const draftsKey = workspaceStorageKey("conversation-drafts", directory);
  const fixtureAttachment = {
    id: "att-1", label: "src/app.ts", kind: "file", mentionText: "@src/app.ts",
    file: { uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" } }
  };
  const workspaceStorageValues = new Map([[draftsKey, {
    drafts: { "": "Hello @src/app.ts" }, attachments: { "": [fixtureAttachment] }
  }]]);
  const { provider, posted, dispose, workspaceStorageValues: storage, reviewStorageValues } =
    setup(directory, new Map(), {}, workspaceStorageValues);
  t.after(dispose);
  const chat = provider.chat;
  const created = { ...session, id: "created", title: "Created" };
  const { createdSessions } = stubConnection(t, chat, async () => ({ data: [created], cursor: {} }));
  await chat.handle({ type: "ready" });
  assert.deepEqual({ ...posted.findLast(message => message.type === "draft" && message.sessionID === "") },
    { type: "draft", sessionID: "", text: "Hello @src/app.ts", attachments: [{ id: "att-1", label: "src/app.ts" }] });
  assert.deepEqual([...chat.attachments.keys()], ["att-1"]);

  const prompts = [];
  chat.client.sdk.session.prompt = async input => { prompts.push(input); };
  await chat.handle({ type: "send", text: "Hello @src/app.ts", attachmentIDs: ["att-1"], sessionID: "" });
  assert.equal(createdSessions.length, 1);
  assert.equal(chat.sessionID, "created");
  assert.equal(prompts[0].sessionID, "created");
  assert.equal(prompts[0].text, "Hello @src/app.ts");
  assert.deepEqual(prompts[0].files, [{
    uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" },
    mention: { start: 6, end: 17, text: "@src/app.ts" }
  }]);
  assert.equal(chat.attachments.size, 0);
  assert.equal(storage.has(draftsKey), false, "A successful send clears the draft and its attachments.");
  assert.equal(reviewStorageValues.size, 0);
});

test("corrupted conversation drafts are cleared with a localized error without blocking the chat", async t => {
  const directory = "/workspace";
  const draftsKey = workspaceStorageKey("conversation-drafts", directory);
  const workspaceStorageValues = new Map([[draftsKey, {
    drafts: { [session.id]: 42 },
    attachments: { [session.id]: [{ id: "", label: "src/app.ts" }] }
  }]]);
  const { provider, posted, translations, dispose, reviewStorageValues } =
    setup(directory, new Map(), {}, workspaceStorageValues);
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  assert.equal(workspaceStorageValues.has(draftsKey), false);
  const errors = posted.filter(message => message.type === "error").map(message => message.message);
  assert.ok(errors.includes("The saved conversation drafts were invalid and have been cleared."));
  assert.equal(translations["The saved conversation drafts were invalid and have been cleared."],
    "Les brouillons de conversation enregistrés étaient invalides et ont été effacés.");
  assert.equal(reviewStorageValues.size, 0);
  chat.client.sdk.session.get = async () => ({});
  await chat.handle({ type: "select", sessionID: session.id });
  assert.equal(posted.some(message => message.type === "messages" && message.sessionID === session.id), true);
});

test("deleting a conversation clears its stored draft and attachments", async t => {
  const directory = "/workspace";
  const draftsKey = workspaceStorageKey("conversation-drafts", directory);
  const { provider, posted, dispose, setChoice, workspaceStorageValues, reviewStorageValues } = setup(directory);
  t.after(dispose);
  const chat = provider.chat;
  const other = { ...session, id: "another-session", title: "Another" };
  let sessions = [session, other];
  stubConnection(t, chat, async () => ({ data: sessions, cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  chat.addAttachment({ label: "src/app.ts", kind: "file", mentionText: "@src/app.ts",
    file: { uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" } } });
  await chat.handle({ type: "saveDraft", text: "Pending draft", sessionID: session.id });
  await settle();
  assert.equal(workspaceStorageValues.has(draftsKey), true);
  chat.client.sdk.session.remove = async () => { sessions = [other]; };
  setChoice("Delete");
  await chat.handle({ type: "delete", sessionID: session.id });
  assert.equal(workspaceStorageValues.has(draftsKey), false);
  assert.equal(posted.some(message => message.type === "deleted" && message.sessionID === session.id), true);
  assert.equal(reviewStorageValues.size, 0);
});

test("archiving a conversation keeps its stored draft and attachments for restoration", async t => {
  const directory = "/workspace";
  const draftsKey = workspaceStorageKey("conversation-drafts", directory);
  const { provider, posted, dispose, workspaceStorageValues } = setup(directory);
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async input => ({ data: [input.archived ? { ...session, archived: true } : session], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  chat.addAttachment({ label: "src/app.ts", kind: "file", mentionText: "@src/app.ts",
    file: { uri: "file:///workspace/src/app.ts", source: { type: "uri", uri: "file:///workspace/src/app.ts" } } });
  const attachmentID = posted.findLast(message => message.type === "attachmentAdded").id;
  await chat.handle({ type: "saveDraft", text: "Archived draft", sessionID: session.id });
  await settle();
  await chat.handle({ type: "archive", sessionID: session.id });
  assert.equal(workspaceStorageValues.get(draftsKey).drafts[session.id], "Archived draft");
  assert.deepEqual(workspaceStorageValues.get(draftsKey).attachments[session.id].map(({ id, label }) => ({ id, label })),
    [{ id: attachmentID, label: "src/app.ts" }]);
  await chat.handle({ type: "archivedSessions", archived: true });
  await chat.handle({ type: "select", sessionID: session.id });
  assert.deepEqual({ ...posted.findLast(message => message.type === "draft" && message.sessionID === session.id) },
    { type: "draft", sessionID: session.id, text: "Archived draft",
      attachments: [{ id: attachmentID, label: "src/app.ts" }] });
  assert.deepEqual([...chat.attachments.values()].map(({ label }) => label), ["src/app.ts"]);
});

test("reviewAll keeps every file and block and background review failures stay quiet", async t => {
  const { provider, posted, dispose, reviewStorageValues } = setup("/workspace/project");
  t.after(dispose);
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages(["src/app.ts"]);
  chat.client.sdk.session.diff = async () => [{
    file: "src/app.ts", status: "modified", additions: 1, deletions: 1,
    patch: "@@ -1 +1 @@\n-old\n+new\n"
  }];
  await chat.handle({ type: "select", sessionID: session.id });
  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const file = posted.find(message => message.type === "conversationChanges").files[0];
  await chat.handle({ type: "reviewAll", sessionID: session.id, reviewed: true });
  const kept = posted.findLast(message => message.type === "conversationChanges").files[0];
  assert.equal(kept.reviewed, true);
  assert.equal(kept.blocks[0].reviewed, true);
  const saved = [...reviewStorageValues.values().next().value];
  assert.equal(saved.length, 2);
  assert.ok(saved.includes(file.blocks[0].id));
  assert.ok(saved.every(id => /^[a-f0-9]+$/.test(id)));
  await chat.handle({ type: "reviewAll", sessionID: session.id, reviewed: false });
  const cleared = posted.findLast(message => message.type === "conversationChanges").files[0];
  assert.equal(cleared.reviewed, false);
  assert.equal(cleared.blocks[0].reviewed, false);
  assert.equal(reviewStorageValues.size, 0);

  chat.client.sdk.session.diff = async () => {
    throw Object.assign(new Error("Not found"), { name: "ClientError", cause: { status: 404 } });
  };
  await chat.handle({ type: "refresh" });
  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: session.id, background: true });
  assert.equal(posted.some(message => message.type === "error"), false);
  const failure = posted.find(message => message.type === "reviewLoadFailed");
  assert.equal(failure?.sessionID, session.id);
  assert.match(failure?.message ?? "", /File diffs are not available/);
  await assert.rejects(chat.handle({ type: "loadReview", sessionID: session.id }), /File diffs are not available/);
});

test("review undo restores modified, added, and deleted files and exposes a safe file restore", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-review-undo-"));
  await mkdir(path.join(directory, "src"), { recursive: true });
  await writeFile(path.join(directory, "src", "whole.ts"), "head\nnew\nkeep\n");
  await writeFile(path.join(directory, "src", "block.ts"), "first\nafter\nthird\n");
  await writeFile(path.join(directory, "src", "added.ts"), "new file\n");
  const { provider, posted, dispose, setChoice, workspaceEdits, editorEdits, vscode } = setup(directory);
  t.after(async () => { dispose(); await rm(directory, { recursive: true, force: true }); });
  setChoice("Undo changes");
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages(files.map(file => file.file));
  const files = [
    { file: "src/whole.ts", status: "modified", additions: 1, deletions: 1,
      patch: "@@ -1,3 +1,3 @@\n head\n-old\n+new\n keep\n" },
    { file: "src/block.ts", status: "modified", additions: 1, deletions: 1,
      patch: "@@ -1,3 +1,3 @@\n first\n-before\n+after\n third\n" },
    { file: "src/added.ts", status: "added", additions: 1, deletions: 0,
      patch: "@@ -0,0 +1 @@\n+new file\n" },
    { file: "src/deleted.ts", status: "deleted", additions: 0, deletions: 1,
      patch: "@@ -1 +0,0 @@\n-old file\n" }
  ];
  chat.client.sdk.session.diff = async () => files;
  await chat.select(session.id);
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/whole.ts" });
  assert.equal(await readFile(path.join(directory, "src", "whole.ts"), "utf8"), "head\nold\nkeep\n");
  assert.equal(editorEdits.length, 1);
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const block = posted.findLast(message => message.type === "conversationChanges").files
    .find(file => file.path === "src/block.ts").blocks[0];
  await chat.handle({ type: "undoReviewBlock", sessionID: session.id, path: "src/block.ts", blockID: block.id });
  assert.equal(await readFile(path.join(directory, "src", "block.ts"), "utf8"), "first\nbefore\nthird\n");
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/added.ts" });
  await assert.rejects(readFile(path.join(directory, "src", "added.ts"), "utf8"), { code: "ENOENT" });
  let latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/added.ts").restoreAvailable, true);
  await writeFile(path.join(directory, "src", "added.ts"), "user file\n");
  vscode.env.language = "fr";
  setChoice("Restaurer les changements");
  await assert.rejects(chat.handle({
    type: "restoreReviewFile", sessionID: session.id, path: "src/added.ts"
  }), /Ce fichier a changé depuis l’annulation de la revue/);
  assert.equal(await readFile(path.join(directory, "src", "added.ts"), "utf8"), "user file\n");
  await rm(path.join(directory, "src", "added.ts"));
  vscode.env.language = "en";
  setChoice("Restore changes");
  await chat.handle({ type: "restoreReviewFile", sessionID: session.id, path: "src/added.ts" });
  assert.equal(await readFile(path.join(directory, "src", "added.ts"), "utf8"), "new file\n");

  setChoice("Undo changes");
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/deleted.ts" });
  assert.equal(await readFile(path.join(directory, "src", "deleted.ts"), "utf8"), "old file\n");
  latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/deleted.ts").restoreAvailable, true);
  const deletedDocument = await vscode.workspace.openTextDocument(
    vscode.Uri.file(path.join(directory, "src", "deleted.ts"))
  );
  deletedDocument.content = "user edit\n";
  setChoice("Restore changes");
  await assert.rejects(chat.handle({
    type: "restoreReviewFile", sessionID: session.id, path: "src/deleted.ts"
  }), /changed after the review undo/);
  assert.equal(deletedDocument.getText(), "user edit\n");
  deletedDocument.content = "old file\n";
  await writeFile(deletedDocument.uri.fsPath, "external change\n");
  await assert.rejects(chat.handle({
    type: "restoreReviewFile", sessionID: session.id, path: "src/deleted.ts"
  }), /changed after the review undo/);
  assert.equal(await readFile(deletedDocument.uri.fsPath, "utf8"), "external change\n");
  await writeFile(deletedDocument.uri.fsPath, "old file\n");
  await chat.handle({ type: "restoreReviewFile", sessionID: session.id, path: "src/deleted.ts" });
  await assert.rejects(readFile(path.join(directory, "src", "deleted.ts"), "utf8"), { code: "ENOENT" });
  assert.equal(workspaceEdits.length, 2);
  latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/added.ts").restoreAvailable, false);
  assert.equal(latest.files.find(file => file.path === "src/deleted.ts").restoreAvailable, false);
  assert.ok(posted.some(message => message.type === "reviewActionFinished" && message.sessionID === session.id));
});

test("review undo refuses unsaved user changes and leaves them untouched", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-review-stale-"));
  await mkdir(path.join(directory, "src"), { recursive: true });
  const filePath = path.join(directory, "src", "app.ts");
  await writeFile(filePath, "agent result\n");
  const { provider, vscode, dispose, setChoice, editorEdits } = setup(directory);
  t.after(async () => { dispose(); await rm(directory, { recursive: true, force: true }); });
  setChoice("Undo changes");
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages();
  chat.client.sdk.session.diff = async () => [{
    file: "src/app.ts", status: "modified", additions: 1, deletions: 1,
    patch: "@@ -1 +1 @@\n-user version\n+agent result\n"
  }];
  await chat.select(session.id);
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
  document.content = "user's unsaved edit\n";
  await assert.rejects(chat.handle({
    type: "undoReviewFile", sessionID: session.id, path: "src/app.ts"
  }), /This file changed after the agent's response/);
  assert.equal(document.getText(), "user's unsaved edit\n");
  assert.equal(await readFile(filePath, "utf8"), "agent result\n");
  assert.equal(editorEdits.length, 0);
});

test("review file actions never follow a redirected folder or apply after switching sessions", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "opencode-review-link-"));
  const workspace = path.join(root, "work");
  const other = path.join(root, "other");
  await Promise.all([mkdir(workspace), mkdir(other)]);
  await symlink(other, path.join(workspace, "src"), "junction");
  await writeFile(path.join(other, "app.ts"), "new\n");
  const { provider, vscode, dispose, setChoice, workspaceEdits } = setup(workspace);
  t.after(async () => { dispose(); await rm(root, { recursive: true, force: true }); });
  setChoice("Undo changes");
  const chat = provider.chat;
  stubConnection(t, chat, async () => ({ data: [session, { ...session, id: "second" }], cursor: {} }));
  await chat.handle({ type: "ready" });
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages();
  chat.client.sdk.session.diff = async () => [{
    file: "src/app.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+new\n"
  }];
  await chat.select(session.id);
  const request = { type: "undoReviewFile", sessionID: session.id, path: "src/app.ts" };
  await assert.rejects(chat.handle(request), /cannot be safely resolved/);
  vscode.window.showWarningMessage = async () => {
    await chat.select("second");
    return "Undo changes";
  };
  await assert.rejects(chat.handle(request), /conversation changed/);
  assert.equal(workspaceEdits.length, 0);
  assert.equal(await readFile(path.join(other, "app.ts"), "utf8"), "new\n");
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

test("history paginates recent and archived conversations, preserves search mode, and unarchives", async t => {
  const { provider, vscode, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const recent = { ...session, id: "recent", title: "Recent" };
  const older = { ...session, id: "older", title: "Older" };
  const archived = { ...session, id: "archived", title: "Archived one" };
  const archivedOlder = { ...session, id: "archived-older", title: "Archived older" };
  const list = t.mock.fn(async input => {
    if (input.archived) {
      if (input.search) return { data: [archived], cursor: {} };
      if (input.cursor) return { data: [archivedOlder], cursor: {} };
      return { data: [archived], cursor: { next: "archive-page" } };
    }
    if (input.search) return { data: [recent], cursor: {} };
    if (input.cursor) return { data: [older, recent], cursor: {} };
    return { data: [recent], cursor: { next: "recent-page" } };
  });
  const { renamedSessions: updates } = stubConnection(t, chat, list);
  await chat.handle({ type: "ready" });
  assert.deepEqual(list.mock.calls[0].arguments[0], {
    directory: "/workspace", parentID: null, archived: false, limit: 100, order: "desc"
  });
  assert.deepEqual(posted.findLast(message => message.type === "sessions"),
    { type: "sessions", sessions: [{ id: "recent", title: "Recent" }], truncated: true });

  await chat.handle({ type: "loadMoreSessions" });
  assert.deepEqual(list.mock.calls.at(-1).arguments[0], {
    directory: "/workspace", parentID: null, archived: false, limit: 100, order: "desc", cursor: "recent-page"
  });
  assert.deepEqual(posted.findLast(message => message.type === "sessions"), {
    type: "sessions", sessions: [{ id: "recent", title: "Recent" }, { id: "older", title: "Older" }], truncated: false
  });
  const calls = list.mock.callCount();
  await chat.handle({ type: "loadMoreSessions" });
  assert.equal(list.mock.callCount(), calls);

  await chat.handle({ type: "archivedSessions", archived: true });
  assert.equal(list.mock.calls.at(-1).arguments[0].archived, true);
  assert.equal(list.mock.calls.at(-1).arguments[0].cursor, undefined);
  assert.deepEqual(posted.findLast(message => message.type === "sessions"), {
    type: "sessions", sessions: [{ id: "archived", title: "Archived one" }], truncated: true, archived: true
  });
  await chat.handle({ type: "loadMoreSessions" });
  assert.equal(list.mock.calls.at(-1).arguments[0].cursor, "archive-page");
  assert.equal(list.mock.calls.at(-1).arguments[0].archived, true);
  assert.deepEqual(posted.findLast(message => message.type === "sessions").sessions,
    [{ id: "archived", title: "Archived one" }, { id: "archived-older", title: "Archived older" }]);

  await chat.handle({ type: "searchSessions", query: " Arch " });
  assert.equal(list.mock.calls.at(-1).arguments[0].search, "Arch");
  assert.equal(list.mock.calls.at(-1).arguments[0].archived, true);
  assert.deepEqual(posted.findLast(message => message.type === "sessions"), {
    type: "sessions", sessions: [{ id: "archived", title: "Archived one" }], truncated: false, query: "Arch", archived: true
  });

  await chat.handle({ type: "select", sessionID: archived.id });
  assert.deepEqual(posted.findLast(message => message.type === "selected"),
    { type: "selected", sessionID: archived.id, title: "Archived one", archived: true });

  await chat.handle({ type: "unarchive", sessionID: archived.id });
  assert.deepEqual(updates.at(-1), { sessionID: archived.id, archived: false });
  assert.ok(posted.some(message => message.type === "archivedChanged" &&
    message.sessionID === archived.id && message.archived === false));
  assert.ok(posted.some(message => message.type === "sessionActionFinished"));
  assert.equal(list.mock.calls.at(-1).arguments[0].search, "Arch");
  assert.equal(list.mock.calls.at(-1).arguments[0].archived, true);

  await chat.handle({ type: "archivedSessions", archived: false });
  assert.equal(list.mock.calls.at(-1).arguments[0].archived, false);
  assert.equal(list.mock.calls.at(-1).arguments[0].search, "Arch");
  assert.equal(posted.findLast(message => message.type === "sessions").query, "Arch");
  assert.equal(posted.findLast(message => message.type === "sessions").archived, undefined);

  vscode.workspace.isTrusted = false;
  await assert.rejects(chat.handle({ type: "unarchive", sessionID: recent.id }), /Trust this folder/);
  vscode.workspace.isTrusted = true;
  chat.changingSession = true;
  await assert.rejects(chat.handle({ type: "unarchive", sessionID: recent.id }), /Another conversation action/);
  chat.changingSession = false;
  await assert.rejects(chat.handle({ type: "unarchive", sessionID: "missing" }), /Unknown conversation in this folder/);
  assert.equal(updates.length, 1);
});

test("archive and session archive events refresh history and notify once per state change", async t => {
  const { provider, posted, setChoice, dialogs, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const other = { ...session, id: "other", title: "Autre" };
  let firstList = true;
  const list = t.mock.fn(async () => {
    if (firstList) {
      firstList = false;
      return { data: [session, other], cursor: {} };
    }
    return { data: [session], cursor: {} };
  });
  const { events, renamedSessions: updates } = stubConnection(t, chat, list);
  await chat.handle({ type: "ready", sessionID: session.id });
  assert.equal(list.mock.callCount(), 1);

  events.mock.restore();
  chat.client.sdk.event = { subscribe: async function* ({ signal }) {
    yield { created: 1, type: "session.archived", data: { sessionID: other.id } };
    yield { created: 2, type: "session.archived", data: { sessionID: other.id } };
    yield { created: 3, type: "session.unarchived", data: { sessionID: other.id } };
    yield { created: 4, type: "session.unarchived", data: { sessionID: other.id } };
    await new Promise(resolve => signal.addEventListener("abort", resolve));
  } };
  void chat.events();
  for (let i = 0; i < 12; i++) await settle();
  assert.deepEqual(posted.filter(message => message.type === "archivedChanged"), [
    { type: "archivedChanged", sessionID: other.id, archived: true },
    { type: "archivedChanged", sessionID: other.id, archived: false }
  ]);
  assert.equal(list.mock.callCount(), 3);

  setChoice("Undo");
  await chat.handle({ type: "archive", sessionID: session.id });
  assert.deepEqual(updates[0], { sessionID: session.id, archived: true });
  assert.ok(posted.some(message => message.type === "archivedChanged" &&
    message.sessionID === session.id && message.archived === true));
  await settle();
  await settle();
  assert.deepEqual(updates[1], { sessionID: session.id, archived: false });
  assert.equal(posted.filter(message => message.type === "archivedChanged" &&
    message.sessionID === session.id && message.archived === false).length, 1);
  assert.match(dialogs.at(-1)[0], /"Original" was archived/);
  assert.equal(chat.sessionID, session.id);
});

test("permissions support explicit session and workspace scopes with localized fallbacks", async t => {
  const { provider, vscode, posted, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const request = { id: "p1", sessionID: session.id, action: "shell", resources: ["echo hi"], save: ["echo hi", "echo bye"] };
  const { listPermissions, renamedSessions } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  listPermissions.mock.mockImplementation(async () => [request]);
  await chat.handle({ type: "ready", sessionID: session.id });
  const replies = [];
  const reads = [];
  chat.client.sdk.permission.reply = async input => { replies.push(input); };
  chat.client.sdk.session.get = async input => {
    reads.push(input);
    return { permissions: [
      { action: "shell", resource: "echo hi", effect: "deny" },
      { action: "read", resource: "src/app.ts", effect: "allow" }
    ] };
  };

  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "always", sessionID: session.id }),
    /Choose a session or workspace scope/);
  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "once", scope: "session", sessionID: session.id }),
    /only valid when always allowing/);
  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "once", sessionID: "another" }),
    /conversation changed/);
  assert.equal(replies.length, 0);

  await chat.handle({ type: "permission", requestID: "p1", decision: "always", scope: "workspace", sessionID: session.id });
  assert.deepEqual(replies[0], { sessionID: session.id, requestID: "p1", decision: "always" });
  assert.equal(reads.length, 0);

  await chat.handle({ type: "permission", requestID: "p1", decision: "always", scope: "session", sessionID: session.id });
  assert.deepEqual(reads, [{ sessionID: session.id }]);
  assert.deepEqual(renamedSessions, [{
    sessionID: session.id,
    permissions: [
      { action: "read", resource: "src/app.ts", effect: "allow" },
      { action: "shell", resource: "echo hi", effect: "allow" },
      { action: "shell", resource: "echo bye", effect: "allow" }
    ]
  }]);
  assert.deepEqual(replies[1], { sessionID: session.id, requestID: "p1", decision: "once" });

  await chat.handle({ type: "permission", requestID: "p1", decision: "reject", sessionID: session.id });
  assert.deepEqual(replies[2], { sessionID: session.id, requestID: "p1", decision: "reject" });

  const savedReply = chat.client.sdk.permission.reply;
  chat.client.sdk.permission.reply = undefined;
  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "once", sessionID: session.id }),
    /Permission replies are not supported/);
  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "always", scope: "session", sessionID: session.id }),
    /Saving session permissions is not supported/);
  chat.client.sdk.permission.reply = savedReply;
  const savedGet = chat.client.sdk.session.get;
  chat.client.sdk.session.get = undefined;
  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "always", scope: "session", sessionID: session.id }),
    /Saving session permissions is not supported/);
  chat.client.sdk.session.get = savedGet;

  listPermissions.mock.mockImplementation(async () => []);
  await chat.refreshPermissions(session.id);
  vscode.env.language = "fr";
  await assert.rejects(chat.handle({ type: "permission", requestID: "p1", decision: "once", sessionID: session.id }),
    /n'est plus disponible/);
  assert.ok(posted.some(message => message.type === "permissions" && message.sessionID === session.id));
});

test("pending requests in other conversations set attention and notify without disrupting the active chat", async t => {
  const { provider, posted, invoked, dialogs, setChoice, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const other = { ...session, id: "other", title: "Autre" };
  const request = { id: "p-other", sessionID: other.id, action: "shell", resources: ["echo hi"] };
  const { events, listPermissions } = stubConnection(t, chat, async () => ({ data: [session, other], cursor: {} }));
  listPermissions.mock.mockImplementation(async input => input.sessionID === other.id ? [request] : []);
  await chat.handle({ type: "ready", sessionID: session.id });
  assert.equal(listPermissions.mock.callCount(), 1);
  await chat.listSessions();
  assert.equal(listPermissions.mock.callCount(), 1);
  assert.equal(posted.some(message => message.type === "permissions" && message.sessionID === other.id), false);
  assert.equal(posted.some(message => message.type === "sessionAttention"), false);

  events.mock.restore();
  chat.client.sdk.event = { subscribe: async function* ({ signal }) {
    yield { created: 1, type: "permission.asked", data: { sessionID: other.id } };
    await new Promise(resolve => signal.addEventListener("abort", resolve));
  } };
  setChoice("Open");
  void chat.events();
  for (let i = 0; i < 12; i++) await settle();
  assert.equal(listPermissions.mock.callCount(), 3);
  assert.deepEqual(listPermissions.mock.calls.map(call => call.arguments[0]),
    [{ sessionID: session.id }, { sessionID: other.id }, { sessionID: other.id }]);
  assert.deepEqual(posted.filter(message => message.type === "sessionAttention"), [
    { type: "sessionAttention", sessionID: other.id, attention: true },
    { type: "sessionAttention", sessionID: other.id, attention: false }
  ]);
  assert.deepEqual(dialogs, [['"Autre" is waiting for your permission.', "Open"]]);
  assert.ok(invoked.includes("opencodeCompanion.chat.focus"));
  assert.equal(chat.sessionID, other.id);
  const shown = posted.filter(message => message.type === "permissions" && message.sessionID === other.id);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].permissions[0].id, "p-other");

  await chat.handle({ type: "select", sessionID: session.id });
  await chat.refreshPermissions(other.id);
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(dialogs.length, 1);
  assert.deepEqual(posted.filter(message => message.type === "sessionAttention").at(-1),
    { type: "sessionAttention", sessionID: other.id, attention: true });
});

test("pending forms notify in the editor language and disabled notifications stay silent", async t => {
  const { provider, vscode, posted, dialogs, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const other = { ...session, id: "other", title: "Autre" };
  const { events } = stubConnection(t, chat, async () => ({ data: [session, other], cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  events.mock.restore();
  const form = { id: "f-other", title: "Question", fields: [{ key: "name", type: "string" }] };
  const formCalls = [];
  chat.client.sdk.session.form.list = async input => {
    formCalls.push(input);
    return input.sessionID === other.id ? [form] : [];
  };
  chat.client.sdk.event = { subscribe: async function* ({ signal }) {
    yield { created: 1, type: "form.created", data: { form: { sessionID: other.id } } };
    await new Promise(resolve => signal.addEventListener("abort", resolve));
  } };
  vscode.env.language = "fr";
  void chat.events();
  for (let i = 0; i < 12; i++) await settle();
  assert.ok(formCalls.some(input => input.sessionID === other.id));
  assert.deepEqual(posted.filter(message => message.type === "sessionAttention"),
    [{ type: "sessionAttention", sessionID: other.id, attention: true }]);
  assert.equal(posted.some(message => message.type === "forms" && message.sessionID === other.id), false);
  assert.deepEqual(dialogs, [["« Autre » attend votre réponse.", "Ouvrir"]]);

  const silent = setup("/workspace", new Map(), { "opencodeCompanion.notifications": false });
  t.after(silent.dispose);
  const silentChat = silent.provider.chat;
  const { listPermissions } = stubConnection(t, silentChat, async () => ({ data: [session, other], cursor: {} }));
  listPermissions.mock.mockImplementation(async input => input.sessionID === other.id
    ? [{ id: "p-silent", sessionID: other.id, action: "shell", resources: ["echo hi"] }] : []);
  await silentChat.handle({ type: "ready", sessionID: session.id });
  await silentChat.refreshPermissions(other.id);
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(silent.dialogs.length, 0);
  assert.deepEqual(silent.posted.filter(message => message.type === "sessionAttention"),
    [{ type: "sessionAttention", sessionID: other.id, attention: true }]);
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

test("interactive agent forms are restored per conversation and their answers use the form API", async t => {
  const { provider, posted, dispose } = setup();
  t.after(dispose);
  const form = { id: "form-1", sessionID: session.id, title: "Choose a plan", fields: [
    { key: "plan", type: "string", title: "Plan", required: true,
      options: [{ value: "safe", label: "Safe" }, { value: "fast", label: "Fast" }] },
    { key: "topics", type: "multiselect", title: "Topics", required: true,
      options: [{ value: "tests", label: "Tests" }] },
    { key: "docs", type: "string", title: "Docs", required: true,
      when: [{ key: "plan", op: "eq", value: "fast" }] }
  ] };
  const replies = [];
  const cancellations = [];
  let listCalls = 0;
  provider.chat.client = new OpenCodeGateway({
    session: { form: {
      list: async input => { listCalls++; return input.sessionID === session.id ? [form] : []; },
      reply: async input => replies.push(input),
      cancel: async input => cancellations.push(input)
    } }
  }, "/workspace");
  provider.chat.sessionID = session.id;
  provider.chat.sessions.add(session.id);
  await provider.chat.refreshForms(session.id);
  assert.deepEqual(posted.findLast(message => message.type === "forms"), {
    type: "forms", sessionID: session.id, supported: true, forms: [{ ...form, sessionID: undefined }].map(({ sessionID: _sessionID, ...item }) => item)
  });
  await assert.rejects(provider.chat.handle({ type: "formReply", sessionID: session.id, formID: "form-1",
    answer: { plan: "safe" } }), /The answer for Topics is invalid/);
  assert.equal(replies.length, 0);
  await assert.rejects(provider.chat.handle({ type: "formReply", sessionID: session.id, formID: "form-1",
    answer: { plan: "safe", topics: ["tests"], docs: "hidden" } }), /The answer for Docs is invalid/);
  assert.equal(replies.length, 0);
  await provider.chat.handle({ type: "formReply", sessionID: session.id, formID: "form-1",
    answer: { plan: "safe", topics: ["tests"] } });
  assert.deepEqual(replies, [{ sessionID: session.id, formID: "form-1", answer: { plan: "safe", topics: ["tests"] } }]);
  await provider.chat.handle({ type: "formCancel", sessionID: session.id, formID: "form-1" });
  assert.deepEqual(cancellations, [{ sessionID: session.id, formID: "form-1" }]);
  await assert.rejects(provider.chat.handle({ type: "formReply", sessionID: "other", formID: "form-1", answer: {} }),
    /no longer available/);
  const refreshCount = listCalls;
  provider.chat.client = new OpenCodeGateway({
    session: { form: {
      list: async input => { listCalls++; return input.sessionID === session.id ? [form] : []; },
      reply: async () => { throw new Error("reply failed"); },
      cancel: async () => {}
    } }
  }, "/workspace");
  await assert.rejects(provider.chat.handle({ type: "formReply", sessionID: session.id, formID: "form-1",
    answer: { plan: "safe", topics: ["tests"] } }), /reply failed/);
  assert.ok(listCalls > refreshCount, "a failed reply refreshes pending forms");
  provider.chat.client = new OpenCodeGateway({ session: {} }, "/workspace");
  await provider.chat.refreshForms(session.id);
  assert.deepEqual(posted.findLast(message => message.type === "forms"), {
    type: "forms", sessionID: session.id, supported: false, forms: []
  });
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

test("live settings reach the webview, update new-conversation defaults, and reconnect on service changes", async t => {
  const { provider, posted, dispose, settings } = setup("/workspace", new Map(), {
    "opencodeCompanion.diffBehavior": "on-demand"
  });
  t.after(dispose);
  const chat = provider.chat;
  let sessions = [session];
  const { connect, events, createdSessions } = stubConnection(t, chat, async () => ({ data: sessions, cursor: {} }));
  assert.match(provider.view.webview.html, /data-review-behavior="on-demand"/);
  await chat.handle({ type: "ready" });
  assert.equal(posted.findLast(message => message.type === "settings").reviewBehavior, "on-demand");
  assert.equal(posted.findLast(message => message.type === "agentSelection").name, "build");
  posted.length = 0;

  settings.set("opencodeCompanion.diffBehavior", "automatic");
  settings.set("opencodeCompanion.defaultAgent", "plan");
  settings.set("opencodeCompanion.defaultModel", "fixture/chat");
  settings.fire(["opencodeCompanion.diffBehavior", "opencodeCompanion.defaultAgent", "opencodeCompanion.defaultModel"]);
  await settle();
  assert.equal(posted.findLast(message => message.type === "settings").reviewBehavior, "automatic");
  assert.equal(posted.findLast(message => message.type === "agentSelection").name, "plan");
  assert.equal(posted.findLast(message => message.type === "modelSelection").key, '["fixture","chat"]');
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(events.mock.callCount(), 1);

  sessions = [...sessions, { id: "created", title: "Created", agent: "plan" }];
  await chat.handle({ type: "new" });
  assert.equal(createdSessions.length, 1);
  assert.deepEqual(createdSessions[0].agent, "plan");
  assert.deepEqual(createdSessions[0].model, model);

  settings.set("opencodeCompanion.endpoint", "http://127.0.0.1:4999");
  settings.fire("opencodeCompanion.endpoint");
  await settle();
  await settle();
  assert.equal(connect.mock.callCount(), 2);
  assert.equal(events.mock.callCount(), 2);

  assert.match(provider.view.webview.html, /data-review-behavior="on-demand"/);
  await provider.render(provider.view);
  assert.match(provider.view.webview.html, /data-review-behavior="automatic"/);
});

test("service diagnostic and setup commands report details, copy the report, and open guides", async t => {
  const { provider, commands, outputLogs, clipboard, openedUris, dialogs, setChoice, dispose } = setup();
  t.after(dispose);
  const serviceManager = provider.chat.serviceManager;
  serviceManager.diagnose = async () => ({
    cliVersion: "2.3.2",
    sdkVersion: "2.3.2",
    endpoint: "http://127.0.0.1:4096",
    serviceVersion: "2.3.2",
    connection: "connected",
    eventStream: "connected",
    capabilities: { Forms: "available", Diffs: "available", "Message queue": "unavailable" }
  });
  setChoice("Copy diagnostics");
  await commands.get("opencodeCompanion.showDiagnostics")();
  assert.match(outputLogs.join("\n"), /^Extension version: unknown\nOpenCode CLI: 2\.3\.2/m);
  assert.match(outputLogs.join("\n"), /^Service: connected$/m);
  assert.match(outputLogs.join("\n"), /^ {2}Message queue: unavailable$/m);
  assert.equal(clipboard.length, 1);
  assert.equal(clipboard[0], outputLogs.join("\n"));

  setChoice("Open provider guide");
  await commands.get("opencodeCompanion.providerLogin")();
  assert.equal(openedUris.at(-1).toString(), "https://opencode.ai/docs/providers/");

  setChoice("Open installation guide");
  await commands.get("opencodeCompanion.installCli")();
  assert.equal(openedUris.at(-1).toString(), "https://opencode.ai/docs/#cli");

  setChoice("Show diagnostics");
  await commands.get("opencodeCompanion.manageService")();
  assert.ok(dialogs.some(args => Array.isArray(args[0]) &&
    /Connected to OpenCode 2\.3\.2 at http:\/\/127\.0\.0\.1:4096/.test(args[1]?.placeHolder ?? "")));
});

test("service start and stop commands handle failures, guidance, confirmation, and success", async t => {
  const { provider, commands, dialogs, openedUris, setChoice, dispose } = setup();
  t.after(dispose);
  const serviceManager = provider.chat.serviceManager;
  let startError = new Error("CLI not found");
  let started = 0;
  let stopped = 0;
  let details = {
    cliVersion: "CLI not found", sdkVersion: "2.3.2", connection: "not found",
    eventStream: "not started", capabilities: {}
  };
  serviceManager.canManageLocalService = () => true;
  serviceManager.diagnose = async () => details;
  serviceManager.start = async () => {
    started++;
    if (startError) throw startError;
    details = { ...details, endpoint: "http://127.0.0.1:4096", serviceVersion: "2.3.2", connection: "connected" };
    return { url: "http://127.0.0.1:4096" };
  };
  serviceManager.stop = async () => { stopped++; return true; };

  setChoice("Install OpenCode CLI");
  await commands.get("opencodeCompanion.startService")();
  assert.equal(started, 1);
  assert.ok(dialogs.some(args => args[0] === "Could not start the OpenCode service: CLI not found"));
  assert.equal(openedUris.at(-1).toString(), "https://opencode.ai/docs/#cli");

  startError = undefined;
  setChoice(undefined);
  await commands.get("opencodeCompanion.startService")();
  assert.equal(started, 2);
  assert.ok(dialogs.some(args => args[0] === "OpenCode service is ready at http://127.0.0.1:4096 (version 2.3.2)."));

  dialogs.length = 0;
  setChoice(undefined);
  await commands.get("opencodeCompanion.stopService")();
  assert.equal(stopped, 0);
  assert.ok(dialogs.some(args => args[0] === "Stop the OpenCode service at http://127.0.0.1:4096? This will interrupt active conversations."));

  setChoice("Stop service");
  await commands.get("opencodeCompanion.stopService")();
  assert.equal(stopped, 1);
  assert.ok(dialogs.some(args => args[0] === "OpenCode service stopped."));
});

test("palette and panel service actions share state and degrade cleanly without a CLI", async t => {
  const { provider, posted, commands, dialogs, setChoice, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const serviceManager = chat.serviceManager;
  const { connect } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  serviceManager.canManageLocalService = () => true;
  serviceManager.phase = "stopped";
  serviceManager.serviceVersion = undefined;
  serviceManager.stateError = undefined;
  const details = () => ({
    cliVersion: serviceManager.phase === "error" ? "CLI not found" : "2.3.2",
    sdkVersion: "2.3.2",
    endpoint: serviceManager.phase === "connected" ? "http://127.0.0.1:4096" : undefined,
    serviceVersion: serviceManager.phase === "connected" ? "2.3.2" : undefined,
    connection: serviceManager.phase === "connected" ? "connected" : "not found",
    eventStream: "not started",
    capabilities: {}
  });
  serviceManager.diagnose = async () => details();
  const start = async () => {
    if (serviceManager.phase === "error" && serviceManager.stateError === "CLI not found") {
      throw new Error("CLI not found");
    }
    serviceManager.phase = "connected";
    serviceManager.serviceVersion = "2.3.2";
    serviceManager.stateError = undefined;
    return { url: "http://127.0.0.1:4096" };
  };
  const stop = async () => {
    serviceManager.phase = "stopped";
    serviceManager.serviceVersion = undefined;
    serviceManager.stateError = undefined;
    return true;
  };
  serviceManager.start = start;
  serviceManager.stop = stop;

  await chat.handle({ type: "ready" });
  serviceManager.phase = "error";
  serviceManager.stateError = "CLI not found";
  setChoice(undefined);
  dialogs.length = 0;
  await commands.get("opencodeCompanion.startService")();
  assert.ok(dialogs.some(args => args[0] === "Could not start the OpenCode service: CLI not found"));
  await chat.handle({ type: "service", action: "start" });
  const failed = posted.findLast(message => message.type === "serviceState");
  assert.equal(failed.state, "error");
  assert.equal(failed.error, "CLI not found");
  assert.deepEqual(failed.help, ["install", "diagnostics"]);

  serviceManager.phase = "stopped";
  serviceManager.stateError = undefined;
  const connections = connect.mock.callCount();
  dialogs.length = 0;
  await commands.get("opencodeCompanion.startService")();
  await waitUntil(() => connect.mock.callCount() === connections + 1 && !chat.refreshing);
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceState") },
    { type: "serviceState", state: "connected", action: "stop" });
  assert.equal(posted.findLast(message => message.type === "serviceNotice").message, undefined);

  setChoice("Stop service");
  dialogs.length = 0;
  await commands.get("opencodeCompanion.stopService")();
  assert.equal(chat.client, undefined);
  assert.ok(posted.some(message => message.type === "status" && message.message === "OpenCode service stopped."));
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceState") },
    { type: "serviceState", state: "stopped", action: "start" });
  assert.ok(dialogs.some(args => args[0] === "OpenCode service stopped."));

  posted.length = 0;
  await chat.handle({ type: "service", action: "start" });
  await waitUntil(() => connect.mock.callCount() === connections + 2 && !chat.refreshing);
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceState") },
    { type: "serviceState", state: "connected", action: "stop" });
});

async function gitReviewWorkspace(t, ignoreLines = ["*.log", "*.bin"]) {
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  await writeFile(path.join(dir, ".gitignore"), `${ignoreLines.join("\n")}\n`);
  return dir;
}

function assistantMessage(id, completed = 3) {
  return { id, type: "assistant", content: [{ type: "text", text: "Done" }], time: { created: 1, completed } };
}

async function waitUntil(check, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for an asynchronous update.");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("review, per-response changes and undo include files ignored by Git", async t => {
  const dir = await gitReviewWorkspace(t);
  const { provider, posted, invoked, setChoice, dispose } = setup(dir);
  t.after(dispose);
  const chat = provider.chat;
  let messages = [{ id: "u0", type: "user", text: "Start" }];
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  listMessages.mock.mockImplementation(async () => ({ data: messages, cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  let nextID = 1;
  chat.client.sdk.session.prompt = async input => {
    const id = `u${nextID++}`;
    messages = [...messages, { id, type: "user", text: input.text }];
    return { id, sessionID: session.id, time: { created: 1 }, type: "user", payload: { text: input.text }, delivery: "queue" };
  };
  chat.client.sdk.session.diff = async () => {
    throw new Error("OpenCode diff API must not be used for ignored-only turns");
  };
  posted.length = 0;
  await chat.handle({ type: "send", text: "Change ignored files", attachmentIDs: [] });
  await writeFile(path.join(dir, "debug.log"), "line one\n");
  await writeFile(path.join(dir, "image.bin"), Buffer.from([0, 1, 2]));
  messages = [...messages, assistantMessage("a1")];
  await chat.endIgnoredTurn(session.id);
  await chat.refreshMessages(session.id);
  const messagesPost = posted.findLast(message => message.type === "messages");
  assert.deepEqual(messagesPost.changeIDs, ["a1"]);
  assert.equal(messagesPost.retryID, "u1");

  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const review = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(review.files.length, 2);
  const byPath = new Map(review.files.map(file => [file.path, file]));
  const log = byPath.get("debug.log");
  assert.equal(log.ignored, true);
  assert.equal(log.status, "added");
  assert.equal(log.additions, 1);
  assert.equal(log.textDiff, true);
  assert.equal(log.complete, true);
  assert.equal(log.undoable, undefined);
  assert.deepEqual(log.blocks.map(block => ({
    line: block.line, additions: block.additions, deletions: block.deletions
  })), [{ line: 1, additions: 1, deletions: 0 }]);
  const image = byPath.get("image.bin");
  assert.equal(image.ignored, true);
  assert.equal(image.textDiff, false);
  assert.equal(image.complete, false);
  assert.equal(image.undoable, false);
  assert.deepEqual(image.blocks, []);

  posted.length = 0;
  await chat.handle({ type: "responseChanges", sessionID: session.id, messageID: "a1" });
  const response = posted.find(message => message.type === "responseChanges");
  assert.deepEqual(response.files.map(file => ({
    path: file.path, additions: file.additions, deletions: file.deletions,
    textDiff: file.textDiff, ignored: file.ignored
  })), [
    { path: "debug.log", additions: 1, deletions: 0, textDiff: true, ignored: true },
    { path: "image.bin", additions: 0, deletions: 0, textDiff: false, ignored: true }
  ]);

  invoked.length = 0;
  await chat.handle({ type: "openChange", sessionID: session.id, messageID: "a1", path: "debug.log" });
  assert.ok(invoked.includes("vscode.diff"));
  await assert.rejects(chat.handle({ type: "openChange", sessionID: session.id, messageID: "a1", path: "image.bin" }),
    /does not have a text diff/);
  invoked.length = 0;
  await chat.handle({ type: "openReviewFile", sessionID: session.id, path: "debug.log" });
  assert.ok(invoked.includes("vscode.diff"));

  setChoice("Undo changes");
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "debug.log" });
  await assert.rejects(readFile(path.join(dir, "debug.log")));
  const afterUndo = posted.findLast(message => message.type === "conversationChanges").files
    .find(file => file.path === "debug.log");
  assert.equal(afterUndo.restoreAvailable, true);
  assert.equal(afterUndo.ignored, true);

  setChoice("Restore changes");
  await chat.handle({ type: "restoreReviewFile", sessionID: session.id, path: "debug.log" });
  assert.equal(await readFile(path.join(dir, "debug.log"), "utf8"), "line one\n");

  await writeFile(path.join(dir, "debug.log"), "user edit\n");
  setChoice("Undo changes");
  await assert.rejects(chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "debug.log" }),
    /changed after the agent's response/);
  assert.equal(await readFile(path.join(dir, "debug.log"), "utf8"), "user edit\n");
});

test("ignored changes edited between turns stay listed but cannot be undone", async t => {
  const dir = await gitReviewWorkspace(t, ["*.log"]);
  const { provider, posted, dispose } = setup(dir);
  t.after(dispose);
  const chat = provider.chat;
  const { listMessages } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  let messages = [{ id: "u0", type: "user", text: "Start" }];
  listMessages.mock.mockImplementation(async () => ({ data: messages, cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  await writeFile(path.join(dir, "notes.log"), "one\n");
  let nextID = 0;
  chat.client.sdk.session.prompt = async input => {
    const id = `u${++nextID}`;
    messages = [...messages, { id, type: "user", text: input.text }];
    return { id, sessionID: session.id, time: { created: 1 }, type: "user", payload: { text: input.text }, delivery: "queue" };
  };
  const diff = t.mock.fn(async () => []);
  chat.client.sdk.session.diff = diff;

  await chat.handle({ type: "send", text: "First", attachmentIDs: [] });
  await writeFile(path.join(dir, "notes.log"), "two\n");
  messages = [...messages, assistantMessage("a1")];
  await chat.endIgnoredTurn(session.id);
  await chat.refreshMessages(session.id);
  await writeFile(path.join(dir, "notes.log"), "external\n");
  await chat.handle({ type: "send", text: "Second", attachmentIDs: [] });
  await writeFile(path.join(dir, "notes.log"), "three\n");
  messages = [...messages, assistantMessage("a2", 4)];
  await chat.endIgnoredTurn(session.id);
  await chat.refreshMessages(session.id);

  posted.length = 0;
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const review = posted.findLast(message => message.type === "conversationChanges");
  const file = review.files.find(candidate => candidate.path === "notes.log");
  assert.equal(file.ignored, true);
  assert.equal(file.status, "modified");
  assert.equal(file.complete, true);
  assert.equal(file.undoable, false);
  assert.equal(diff.mock.callCount(), 0, "Ignored-only reviews do not need the OpenCode diff API.");
  await assert.rejects(chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "notes.log" }),
    /cannot be undone safely/);
  assert.equal(await readFile(path.join(dir, "notes.log"), "utf8"), "three\n");
});

test("terminal events finalize ignored changes and delivered inbox prompts start a new baseline", async t => {
  const dir = await gitReviewWorkspace(t, ["*.log"]);
  const { provider, posted, dispose } = setup(dir);
  t.after(dispose);
  const chat = provider.chat;
  const { events, listMessages } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  let messages = [{ id: "u0", type: "user", text: "Start" }];
  listMessages.mock.mockImplementation(async () => ({ data: messages, cursor: {} }));
  await chat.handle({ type: "ready", sessionID: session.id });
  events.mock.restore();
  const queue = [];
  let notify;
  chat.client.sdk.event = { subscribe: async function* ({ signal }) {
    while (!signal.aborted) {
      if (!queue.length) {
        await new Promise(resolve => {
          notify = resolve;
          signal.addEventListener("abort", resolve, { once: true });
        });
      }
      while (queue.length) yield { created: 1, ...queue.shift() };
    }
  } };
  const emit = event => {
    queue.push(event);
    notify?.();
    notify = undefined;
  };
  void chat.events();
  await settle();
  let nextID = 0;
  chat.client.sdk.session.prompt = async input => {
    const id = `u${++nextID}`;
    messages = [...messages, { id, type: "user", text: input.text }];
    return { id, sessionID: session.id, time: { created: 1 }, type: "user", payload: { text: input.text }, delivery: "queue" };
  };
  chat.client.sdk.session.diff = async () => [];

  await chat.handle({ type: "send", text: "Direct", attachmentIDs: [] });
  await writeFile(path.join(dir, "debug.log"), "direct\n");
  messages = [...messages, assistantMessage("a1")];
  emit({ type: "session.execution.started", data: { sessionID: session.id } });
  emit({ type: "session.execution.succeeded", data: { sessionID: session.id } });
  await waitUntil(() => posted.some(message => message.type === "messages" &&
    message.sessionID === session.id && message.changeIDs?.includes("a1")));

  emit({ type: "session.inbox.delivered", data: { sessionID: session.id, inboxID: "q1" } });
  await waitUntil(() => chat.ignoredPending.has(session.id));
  await writeFile(path.join(dir, "queued.log"), "queued\n");
  messages = [...messages, { id: "q1", type: "user", text: "Queued" }, assistantMessage("a2", 5)];
  emit({ type: "session.execution.started", data: { sessionID: session.id } });
  emit({ type: "session.execution.succeeded", data: { sessionID: session.id } });
  await waitUntil(() => posted.some(message => message.type === "messages" &&
    message.sessionID === session.id && message.changeIDs?.includes("a2")));

  posted.length = 0;
  await chat.handle({ type: "responseChanges", sessionID: session.id, messageID: "a2" });
  const response = posted.find(message => message.type === "responseChanges");
  assert.deepEqual(response.files.map(file => file.path), ["queued.log"]);
  assert.equal(response.files[0].ignored, true);
  await chat.handle({ type: "loadReview", sessionID: session.id });
  const review = posted.findLast(message => message.type === "conversationChanges");
  assert.deepEqual(review.files.map(file => file.path), ["debug.log", "queued.log"]);
});

function virtualFolderUri(scheme, authority, folderPath, fsPath = folderPath) {
  return {
    scheme, authority, path: folderPath, fsPath,
    toString: () => `${scheme}://${authority}${folderPath}`
  };
}

test("remote and virtual workspace folders are accepted and persist storage by folder URI", async t => {
  for (const [scheme, authority, folderPath, text] of [
    ["vscode-remote", "ssh-remote+host", "/home/user/project", "remote draft"],
    ["memfs", "", "/project", "virtual draft"]
  ]) {
    const { provider, vscode, workspaceStorageValues, dispose } = setup();
    t.after(dispose);
    const folder = virtualFolderUri(scheme, authority, folderPath);
    vscode.workspace.workspaceFolders = [{ uri: folder }];
    await provider.render(provider.view);
    const chat = provider.chat;
    assert.equal(chat.workspaceUri.scheme, scheme);
    assert.equal(chat.workspaceUri.path, folderPath);
    assert.equal(chat.directory, folderPath);
    await chat.handle({ type: "saveDraft", sessionID: "", text });
    await chat.flushDrafts();
    const key = `conversation-drafts:${encodeURIComponent(folder.toString())}`;
    assert.equal(workspaceStorageValues.get(key)?.drafts[""], text);
  }
});

test("virtual workspaces support review undo, restore, dirty documents, and workspace storage", async t => {
  const { provider, posted, vscode, workspaceStorageValues, setChoice, providers, dispose } = setup();
  t.after(dispose);
  assert.equal(typeof providers.get("opencode-diff")?.provideTextDocumentContent, "function");
  const folder = virtualFolderUri("memfs", "", "/project");
  vscode.workspace.workspaceFolders = [{ uri: folder }];
  const memUri = pathValue => virtualFolderUri("memfs", "", pathValue);
  const disk = new Map([
    ["/project/src/mod.ts", "head\nnew\nkeep\n"],
    ["/project/src/added.ts", "new file\n"]
  ]);
  const writes = [];
  const deletes = [];
  const missing = () => Object.assign(new Error("File not found"), { code: "FileNotFound" });
  const offsetOf = (text, position) => {
    let offset = 0;
    for (let line = 0; line < position.line; line++) {
      const newline = text.indexOf("\n", offset);
      if (newline < 0) return text.length;
      offset = newline + 1;
    }
    return Math.min(offset + position.character, text.length);
  };
  vscode.workspace.fs = {
    stat: async uri => {
      const content = disk.get(uri.path);
      if (content === undefined) throw missing();
      return { type: 1, size: Buffer.byteLength(content) };
    },
    readFile: async uri => {
      const content = disk.get(uri.path);
      if (content === undefined) throw missing();
      return Buffer.from(content);
    },
    writeFile: async (uri, data) => {
      const content = Buffer.from(data).toString("utf8");
      writes.push({ path: uri.path, content });
      disk.set(uri.path, content);
    },
    delete: async (uri, options) => {
      deletes.push({ path: uri.path, options });
      if (!disk.delete(uri.path)) throw missing();
    }
  };
  const openDocuments = new Map();
  vscode.workspace.openTextDocument = async uri => {
    if (openDocuments.has(uri.path)) return openDocuments.get(uri.path);
    const content = disk.get(uri.path);
    if (content === undefined) throw missing();
    const document = {
      uri, content, isDirty: false,
      getText() { return this.content; },
      get lineCount() { return this.content.split(/\r\n|\r|\n/).length; },
      get eol() { return vscode.EndOfLine.LF; },
      positionAt(offset) {
        const prefix = this.content.slice(0, offset);
        const line = (prefix.match(/\n/g) || []).length;
        const last = prefix.slice(prefix.lastIndexOf("\n") + 1).replace(/\r$/, "");
        return { line, character: last.length };
      }
    };
    openDocuments.set(uri.path, document);
    vscode.workspace.textDocuments.push(document);
    return document;
  };
  vscode.window.showTextDocument = async document => ({
    document,
    edit: async callback => {
      const replacements = [];
      const accepted = callback({ replace: (range, text) => replacements.push({ range, text }) });
      if (accepted === false) return false;
      let updated = document.getText();
      for (const replacement of replacements.reverse()) {
        const start = offsetOf(updated, replacement.range.start);
        const end = offsetOf(updated, replacement.range.end);
        updated = updated.slice(0, start) + replacement.text + updated.slice(end);
      }
      document.content = updated;
      disk.set(document.uri.path, updated);
      return true;
    }
  });
  await provider.render(provider.view);
  const chat = provider.chat;
  assert.equal(chat.workspaceUri.scheme, "memfs");
  assert.equal(chat.workspaceUri.path, "/project");
  const files = [
    { file: "src/mod.ts", status: "modified", additions: 1, deletions: 1,
      patch: "@@ -1,3 +1,3 @@\n head\n-old\n+new\n keep\n" },
    { file: "src/added.ts", status: "added", additions: 1, deletions: 0,
      patch: "@@ -0,0 +1 @@\n+new file\n" },
    { file: "src/deleted.ts", status: "deleted", additions: 0, deletions: 1,
      patch: "@@ -1 +0,0 @@\n-old file\n" }
  ];
  stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  await chat.handle({ type: "ready" });
  await chat.handle({ type: "saveDraft", sessionID: "", text: "virtual draft" });
  await chat.flushDrafts();
  assert.equal(workspaceStorageValues.get(`conversation-drafts:${encodeURIComponent(folder.toString())}`).drafts[""], "virtual draft");
  assert.equal(await chat.snapshotIgnored(), undefined);
  chat.client.sdk.session.get = async () => ({});
  chat.client.sdk.message.list = async () => reviewMessages(files.map(file => file.file));
  chat.client.sdk.session.diff = async () => files;
  await chat.select(session.id);

  const modDocument = await vscode.workspace.openTextDocument(memUri("/project/src/mod.ts"));
  modDocument.isDirty = true;
  await assert.rejects(chat.handle({ type: "changeTurn", sessionID: session.id, messageID: "answer", action: "restore" }),
    /Save your open files before undoing or restoring changes/);
  modDocument.isDirty = false;

  setChoice("Undo changes");
  await chat.handle({ type: "loadReview", sessionID: session.id });
  assert.deepEqual(posted.findLast(message => message.type === "conversationChanges").files.map(file => file.path),
    ["src/added.ts", "src/deleted.ts", "src/mod.ts"]);
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/mod.ts" });
  assert.equal(disk.get("/project/src/mod.ts"), "head\nold\nkeep\n");
  assert.equal(modDocument.getText(), "head\nold\nkeep\n");

  const addedDocument = await vscode.workspace.openTextDocument(memUri("/project/src/added.ts"));
  addedDocument.isDirty = true;
  await assert.rejects(chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/added.ts" }),
    /This file changed after the agent's response; no changes were undone/);
  assert.equal(disk.get("/project/src/added.ts"), "new file\n");
  addedDocument.isDirty = false;
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/added.ts" });
  assert.equal(disk.has("/project/src/added.ts"), false);
  assert.ok(deletes.some(entry => entry.path === "/project/src/added.ts"));
  let latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/added.ts").restoreAvailable, true);
  setChoice("Restore changes");
  await chat.handle({ type: "restoreReviewFile", sessionID: session.id, path: "src/added.ts" });
  assert.equal(disk.get("/project/src/added.ts"), "new file\n");
  assert.ok(writes.some(entry => entry.path === "/project/src/added.ts" && entry.content === "new file\n"));
  latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/added.ts").restoreAvailable, false);

  setChoice("Undo changes");
  await chat.handle({ type: "undoReviewFile", sessionID: session.id, path: "src/deleted.ts" });
  assert.equal(disk.get("/project/src/deleted.ts"), "old file\n");
  latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/deleted.ts").restoreAvailable, true);
  setChoice("Restore changes");
  await chat.handle({ type: "restoreReviewFile", sessionID: session.id, path: "src/deleted.ts" });
  assert.equal(disk.has("/project/src/deleted.ts"), false);
  latest = posted.findLast(message => message.type === "conversationChanges");
  assert.equal(latest.files.find(file => file.path === "src/deleted.ts").restoreAvailable, false);
});

test("connecting probes optional capabilities and reports availability to the service manager", async t => {
  const { provider, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const serviceManager = chat.serviceManager;
  const notes = [];
  serviceManager.noteCapability = (name, state) => { notes.push([name, state]); };
  serviceManager.endpointForChat = async () => ({ url: "http://127.0.0.1:4096" });
  const originalFromEndpoint = OpenCodeGateway.fromEndpoint;
  t.after(() => { OpenCodeGateway.fromEndpoint = originalFromEndpoint; });
  OpenCodeGateway.fromEndpoint = async () => new OpenCodeGateway({
    session: { form: { list: async () => [] }, diff: async () => [], inbox: { list: async () => [] } }
  }, "/workspace");
  await chat.connect();
  assert.ok(chat.client instanceof OpenCodeGateway);
  assert.deepEqual(notes, [["Forms", "available"], ["Diffs", "available"], ["Message queue", "available"]]);

  notes.length = 0;
  OpenCodeGateway.fromEndpoint = async () => new OpenCodeGateway({ session: {} }, "/workspace");
  await chat.connect();
  assert.deepEqual(notes, [["Forms", "unavailable"], ["Diffs", "unavailable"], ["Message queue", "unavailable"]]);
});

test("panel service controls reflect state, confirm stop, clear chat, and serialize transitions", async t => {
  const { provider, posted, dialogs, outputLogs, clipboard, openedUris, setChoice, dispose } = setup();
  t.after(dispose);
  const chat = provider.chat;
  const serviceManager = chat.serviceManager;
  const { connect } = stubConnection(t, chat, async () => ({ data: [session], cursor: {} }));
  let startCalls = 0;
  let stopCalls = 0;
  let stopError;
  const details = {
    cliVersion: "2.3.2", sdkVersion: "2.3.2", connection: "connected",
    endpoint: "http://127.0.0.1:4096", serviceVersion: "2.3.2",
    eventStream: "not started", capabilities: {}
  };
  serviceManager.canManageLocalService = () => true;
  serviceManager.phase = "stopped";
  serviceManager.serviceVersion = undefined;
  serviceManager.stateError = undefined;
  serviceManager.diagnose = async () => details;
  serviceManager.start = async () => {
    startCalls++;
    serviceManager.phase = "connected";
    serviceManager.serviceVersion = "2.6.3";
    serviceManager.stateError = undefined;
    return { url: details.endpoint };
  };
  serviceManager.stop = async () => {
    stopCalls++;
    if (stopError) {
      serviceManager.stateError = stopError.message;
      throw stopError;
    }
    serviceManager.phase = "stopped";
    serviceManager.serviceVersion = undefined;
    serviceManager.stateError = undefined;
    return true;
  };

  await chat.handle({ type: "ready" });
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceState") },
    { type: "serviceState", state: "stopped", action: "start" });
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceNotice") }, { type: "serviceNotice" });
  assert.equal(connect.mock.callCount(), 1);

  setChoice(undefined);
  await chat.handle({ type: "serviceHelp", action: "install" });
  assert.ok(dialogs.some(args => args[0] === "Install the stable OpenCode CLI, then run 'opencode service start' or enable automatic startup in the extension settings."));
  setChoice("Open installation guide");
  await chat.handle({ type: "serviceHelp", action: "install" });
  assert.equal(openedUris.at(-1).toString(), "https://opencode.ai/docs/#cli");
  setChoice("Copy diagnostics");
  await chat.handle({ type: "serviceHelp", action: "diagnostics" });
  assert.match(outputLogs.join("\n"), /^OpenCode CLI: 2\.3\.2$/m);
  assert.equal(clipboard.length, 1);

  await chat.handle({ type: "service", action: "start" });
  await waitUntil(() => connect.mock.callCount() === 2 && !chat.refreshing);
  assert.equal(startCalls, 1);
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceState") },
    { type: "serviceState", state: "connected", action: "stop" });
  assert.match(posted.findLast(message => message.type === "serviceNotice").message, /2\.6\.3 has not been tested/);

  let releaseStart;
  const gate = new Promise(resolve => { releaseStart = resolve; });
  let gatedStarts = 0;
  const normalStart = serviceManager.start;
  serviceManager.start = async () => {
    gatedStarts++;
    await gate;
    serviceManager.phase = "connected";
    serviceManager.serviceVersion = "2.6.3";
    return { url: details.endpoint };
  };
  const firstStart = chat.handle({ type: "service", action: "start" });
  await settle();
  await chat.handle({ type: "service", action: "start" });
  assert.equal(gatedStarts, 1);
  releaseStart();
  await firstStart;
  await waitUntil(() => connect.mock.callCount() === 3 && !chat.refreshing);
  serviceManager.start = normalStart;

  const manageable = serviceManager.canManageLocalService;
  serviceManager.canManageLocalService = () => false;
  await chat.handle({ type: "service", action: "start" });
  const unmanaged = posted.findLast(message => message.type === "serviceState");
  assert.equal(unmanaged.state, "unmanaged");
  assert.match(unmanaged.reason, /A custom endpoint is configured/);
  assert.equal(startCalls, 1);
  serviceManager.canManageLocalService = manageable;

  chat.client.sdk.session.active = async () => ({ [session.id]: { type: "running" } });
  await chat.select(session.id);
  assert.equal(posted.findLast(message => message.type === "execution").execution?.state, "running");

  posted.length = 0;
  dialogs.length = 0;
  setChoice(undefined);
  await chat.handle({ type: "service", action: "stop" });
  assert.equal(stopCalls, 0);
  assert.ok(dialogs.some(args => args[0] === "Stop the OpenCode service at http://127.0.0.1:4096? This will interrupt active conversations." &&
    args[1]?.modal === true && args[2] === "Stop service"));
  assert.ok(chat.client);

  stopError = new Error("Could not stop the OpenCode service: Stop refused");
  setChoice("Stop service");
  await chat.handle({ type: "service", action: "stop" });
  assert.equal(stopCalls, 1);
  const failedState = posted.findLast(message => message.type === "serviceState");
  assert.equal(failedState.state, "connected");
  assert.equal(failedState.error, stopError.message);
  assert.deepEqual(failedState.help, ["diagnostics"]);
  assert.ok(chat.client);
  assert.equal(posted.some(message => message.type === "status" && message.message === "OpenCode service stopped."), false);

  stopError = undefined;
  posted.length = 0;
  setChoice("Stop service");
  await chat.handle({ type: "service", action: "stop" });
  assert.equal(stopCalls, 2);
  assert.equal(chat.client, undefined);
  assert.ok(posted.some(message => message.type === "status" && message.message === "OpenCode service stopped."));
  assert.equal(posted.findLast(message => message.type === "execution").execution, undefined);
  assert.deepEqual({ ...posted.findLast(message => message.type === "serviceState") },
    { type: "serviceState", state: "stopped", action: "start" });

  const connections = connect.mock.callCount();
  setChoice(undefined);
  provider.refreshChat();
  await settle();
  await settle();
  assert.equal(connect.mock.callCount(), connections);

  await chat.handle({ type: "service", action: "start" });
  await waitUntil(() => connect.mock.callCount() === connections + 1 && !chat.refreshing);
  assert.equal(posted.findLast(message => message.type === "serviceState").state, "connected");
});

test("model variants are listed, selected, sent to sessions, and preserved by events", async t => {
  const { provider, posted, settings, dispose } = setup("/workspace", new Map(), {
    "opencodeCompanion.defaultModel": "fixture/chat"
  });
  t.after(dispose);
  const chat = provider.chat;
  const models = [
    { id: "chat", providerID: "fixture", name: "Chat", enabled: true, limit: { context: 100000 },
      variants: ["low", { id: "high" }, { id: "max" }, "low", "", 42] },
    { id: "plain", providerID: "fixture", name: "Plain", enabled: true, variants: [] },
    { id: "disabled", providerID: "fixture", name: "Disabled", enabled: false, variants: ["low"] }
  ];
  let sdkSessions = [session];
  const created = [];
  const switched = [];
  t.mock.method(chat, "connect", async () => {
    chat.client = new OpenCodeGateway({
      session: {
        list: async () => ({ data: sdkSessions, cursor: {} }),
        active: async () => ({}),
        get: async () => ({}),
        inbox: { list: async () => [] },
        form: { list: async () => [], reply: async () => {}, cancel: async () => {} },
        create: async input => {
          created.push(input);
          const createdSession = { id: "created", title: "Created", model: input.model, agent: input.agent };
          sdkSessions = [session, createdSession];
          return createdSession;
        },
        switchModel: async input => { switched.push(input); }
      },
      model: {
        list: async () => ({ data: models }),
        default: async () => ({ data: { id: "chat", providerID: "fixture", variant: "high" } })
      },
      message: { list: async () => ({ data: [], cursor: {} }) },
      permission: { list: async () => [] },
      agent: { list: async () => ({ data: [] }) }
    }, chat.directory);
  });
  const events = t.mock.method(chat, "events", async () => {});

  await chat.handle({ type: "ready" });
  const listed = posted.find(message => message.type === "models").models;
  assert.deepEqual(listed.map(entry => entry.key), [
    '["fixture","chat"]',
    '["fixture","chat","high"]',
    '["fixture","chat","low"]',
    '["fixture","chat","max"]',
    '["fixture","plain"]'
  ]);
  assert.equal(listed.find(entry => entry.key === '["fixture","chat","high"]').variant, "high");
  assert.equal(listed.some(entry => entry.variant === "disabled" || entry.id === "disabled"), false);
  assert.deepEqual(chat.fallbackModel, { id: "chat", providerID: "fixture", variant: "high" });
  assert.equal(posted.findLast(message => message.type === "modelSelection").key, '["fixture","chat"]');
  assert.equal(posted.findLast(message => message.type === "modelSelection").label, "fixture / chat");
  assert.equal(chat.modelLimits.get('["fixture","chat"]'), 100000);
  assert.equal(chat.modelLimits.get('["fixture","chat","low"]'), 100000);
  assert.equal(chat.modelLimits.get('["fixture","chat","max"]'), 100000);
  assert.equal(chat.modelLimits.has('["fixture","plain"]'), false);

  settings.set("opencodeCompanion.defaultModel", "");
  chat.applySettings();
  assert.equal(posted.findLast(message => message.type === "modelSelection").key, '["fixture","chat","high"]');
  assert.equal(posted.findLast(message => message.type === "modelSelection").label, "fixture / chat (high)");

  await chat.select(session.id);
  assert.equal(posted.findLast(message => message.type === "usage").contextLimit, 100000);
  await chat.handle({ type: "model", sessionID: session.id, modelKey: '["fixture","chat","low"]' });
  assert.deepEqual(switched[0], {
    sessionID: session.id, model: { id: "chat", providerID: "fixture", variant: "low" }
  });
  assert.equal(posted.findLast(message => message.type === "modelSelection").label, "fixture / chat (low)");

  await chat.handle({ type: "new" });
  assert.deepEqual(created[0].model, { id: "chat", providerID: "fixture", variant: "low" });
  assert.equal(chat.sessionID, "created");

  events.mock.restore();
  const queue = [];
  let notify;
  chat.client.sdk.event = { subscribe: async function* ({ signal }) {
    while (!signal.aborted) {
      if (!queue.length) {
        await new Promise(resolve => {
          notify = resolve;
          signal.addEventListener("abort", resolve, { once: true });
        });
      }
      while (queue.length) yield { created: 1, ...queue.shift() };
    }
  } };
  void chat.events();
  await settle();
  queue.push({ type: "session.model.selected", data: {
    sessionID: "created", model: { id: "chat", providerID: "fixture", variant: "high" }
  } });
  notify?.();
  notify = undefined;
  await waitUntil(() => posted.filter(message => message.type === "modelSelection").at(-1).key === '["fixture","chat","high"]');
  assert.equal(posted.filter(message => message.type === "modelSelection").at(-1).label, "fixture / chat (high)");
});
