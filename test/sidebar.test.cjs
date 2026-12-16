const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

test("registers a sidebar view, focuses it from the command, and disposes its chat", async () => {
  let provider;
  let command;
  let disposeView;
  let listenerDisposed = false;
  let onMessage;
  let resolveMessages;
  const messagesPosted = new Promise(resolve => { resolveMessages = resolve; });
  let resolveModel;
  const modelChanged = new Promise(resolve => { resolveModel = resolve; });
  const posted = [];
  const invoked = [];
  let choice;
  const dialogs = [];
  const translations = require("../l10n/bundle.l10n.fr.json");
  const vscode = {
    env: { language: "en" },
    l10n: { t: (message, ...args) => {
      const localized = vscode.env.language.startsWith("fr") ? translations[message] ?? message : message;
      return localized.replace(/\{(\d+)\}/g, (match, index) => args[index] ?? match);
    } },
    Uri: { joinPath: (...parts) => parts.join("/") },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { scheme: "file", fsPath: "/workspace" } }],
      onDidChangeWorkspaceFolders: () => ({ dispose() {} })
    },
    window: {
      showWarningMessage: async (...args) => { dialogs.push(args); return choice; },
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
  Module._load = function (id, ...args) {
    return id === "vscode" ? vscode : load.call(this, id, ...args);
  };
  let extension;
  try { extension = require("../dist/extension.js"); }
  finally { Module._load = load; }

  const context = { extensionUri: "/extension", subscriptions: [] };
  extension.activate(context);
  command();
  assert.deepEqual(invoked, ["opencodeCompanion.chat.focus"]);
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
        if (message.type === "messages") resolveMessages(message);
        if (message.type === "modelChanged") resolveModel();
      }
    },
    onDidDispose: callback => { disposeView = callback; }
  };
  provider.resolveWebviewView(view);
  assert.match(view.webview.html, /id="messages"/);
  assert.match(view.webview.html, /id="form"/);
  assert.match(view.webview.html, /<html lang="en">/);
  assert.match(view.webview.html, />Ready to help</);

  const requests = [];
  const switches = [];
  const removals = [];
  let removeError;
  provider.chat.client = {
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
      switchModel: async input => { switches.push(input); },
      remove: async input => {
        if (removeError) throw removeError;
        removals.push(input);
      },
      list: async () => ({ data: [], cursor: {} })
    }
  };
  await provider.chat.listModels();
  assert.deepEqual(posted.find(message => message.type === "models").models.map(model => model.id), ["first"]);
  provider.chat.sessions = new Set(["session"]);
  onMessage({ type: "select", sessionID: "session" });
  const result = await messagesPosted;
  assert.deepEqual(requests, [
    { sessionID: "session", limit: 100, order: "asc" },
    { sessionID: "session", cursor: "next-page" }
  ]);
  assert.deepEqual(result.messages.map(message => message.text), ["un", "deux"]);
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

  choice = "Delete";
  removeError = new Error("Échec du serveur");
  await assert.rejects(provider.chat.handle({ type: "delete", sessionID: "session" }), /Échec du serveur/);
  assert.equal(provider.chat.sessionID, "session");
  assert.equal(posted.some(message => message.type === "deleted"), false);

  removeError = undefined;
  vscode.env.language = "fr";
  choice = "Supprimer";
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
  disposeView();
  assert.equal(listenerDisposed, true);
});
