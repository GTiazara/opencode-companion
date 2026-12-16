(function () {
  const vscode = acquireVsCodeApi();
  const text = globalThis.chatL10n;
  const sessions = document.getElementById("sessions");
  const models = document.getElementById("models");
  const messages = document.getElementById("messages");
  const permissions = document.getElementById("permissions");
  const status = document.getElementById("status");
  const historyNote = document.getElementById("history-note");
  const error = document.getElementById("error");
  const input = document.getElementById("input");
  const submit = document.getElementById("submit");
  const form = document.getElementById("form");
  const welcome = document.getElementById("welcome");
  const newButton = document.getElementById("new");
  const refreshButton = document.getElementById("refresh");
  const deleteButton = document.getElementById("delete");
  const live = new Map();
  let selected = "";
  let sessionList = [];
  let modelList = [];
  let selectedModel = "";
  let selectedModelLabel = "";
  let modelsReady = false;
  let sending = false;
  let changingModel = false;
  let deleting = false;

  function syncControls() {
    const busy = sending || changingModel || deleting;
    submit.disabled = busy;
    sessions.disabled = busy;
    newButton.disabled = busy;
    refreshButton.disabled = busy;
    deleteButton.disabled = busy || !selected;
    models.disabled = busy || !modelsReady || modelList.length === 0;
  }

  function renderSessions() {
    sessions.replaceChildren(new Option(text.newConversation, ""));
    for (const session of sessionList) sessions.add(new Option(session.title, session.id));
    sessions.value = selected;
  }

  function renderModels() {
    models.replaceChildren(new Option(modelList.length ? text.noModelSelected : text.noModels, ""));
    if (selectedModel && !modelList.some(model => model.key === selectedModel)) {
      models.add(new Option(text.unavailableModel.replace("{0}", () => selectedModelLabel), selectedModel));
    }
    for (const model of modelList) {
      models.add(new Option(`${model.providerID} / ${model.name}`, model.key));
    }
    models.value = selectedModel;
    syncControls();
  }

  function updateEmptyState() {
    const empty = messages.children.length === 0;
    messages.hidden = empty;
    welcome.hidden = !empty;
  }

  function send(message) {
    error.textContent = "";
    vscode.postMessage(message);
  }

  function bubble(role, content) {
    const article = document.createElement("article");
    article.className = `message message-${role}`;
    const label = document.createElement("strong");
    label.textContent = role === "user" ? text.you : "OpenCode Prompt GUI";
    const body = document.createElement("pre");
    body.textContent = content;
    article.append(label, body);
    return article;
  }

  newButton.addEventListener("click", () => send({ type: "new" }));
  refreshButton.addEventListener("click", () => send({ type: "refresh" }));
  deleteButton.addEventListener("click", () => {
    if (!selected || deleteButton.disabled) return;
    deleting = true;
    syncControls();
    send({ type: "delete", sessionID: selected });
  });
  sessions.addEventListener("change", () => {
    if (sessions.value) send({ type: "select", sessionID: sessions.value });
  });
  models.addEventListener("change", () => {
    if (!models.value || models.value === selectedModel) {
      models.value = selectedModel;
      return;
    }
    changingModel = true;
    syncControls();
    send({ type: "model", modelKey: models.value, sessionID: selected });
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (input.value.trim() && !submit.disabled) {
      sending = true;
      syncControls();
      send({ type: "send", text: input.value });
    }
  });
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  window.addEventListener("message", event => {
    const message = event.data;
    if (message.type === "sessions") {
      sessionList = message.sessions;
      renderSessions();
      historyNote.hidden = !message.truncated;
    } else if (message.type === "models") {
      modelList = message.models;
      modelsReady = true;
      renderModels();
    } else if (message.type === "modelSelection") {
      selectedModel = message.key;
      selectedModelLabel = message.label;
      renderModels();
    } else if (message.type === "modelChanged" || message.type === "modelChangeFailed") {
      changingModel = false;
      syncControls();
    } else if (message.type === "selected") {
      selected = message.sessionID;
      sessions.value = selected;
      live.clear();
      messages.replaceChildren();
      permissions.replaceChildren();
      updateEmptyState();
      syncControls();
    } else if (message.type === "deleted") {
      sessionList = sessionList.filter(session => session.id !== message.sessionID);
      if (selected === message.sessionID) {
        selected = "";
        live.clear();
        messages.replaceChildren();
        permissions.replaceChildren();
        updateEmptyState();
      }
      renderSessions();
      syncControls();
    } else if (message.type === "deleteFinished") {
      deleting = false;
      syncControls();
    } else if (message.type === "messages") {
      const fragment = document.createDocumentFragment();
      for (const item of message.messages) {
        fragment.append(bubble(item.role, item.text));
        if (item.role === "assistant") {
          for (const [key, node] of live) {
            if (key.startsWith(`${item.id}:`) && item.text.includes(node.querySelector("pre").textContent)) {
              live.delete(key);
            }
          }
        }
      }
      for (const node of live.values()) fragment.append(node);
      messages.replaceChildren(fragment);
      updateEmptyState();
    } else if (message.type === "delta") {
      const key = `${message.id}:${message.ordinal}`;
      let node = live.get(key);
      if (!node) {
        node = bubble("assistant", "");
        live.set(key, node);
        messages.append(node);
      }
      node.querySelector("pre").textContent += message.delta;
      updateEmptyState();
      messages.scrollTop = messages.scrollHeight;
    } else if (message.type === "permissions") {
      permissions.replaceChildren();
      for (const permission of message.permissions) {
        const section = document.createElement("section");
        const title = document.createElement("strong");
        title.textContent = text.permissionRequested.replace("{0}", () => permission.action);
        const details = document.createElement("pre");
        details.textContent = [permission.message, ...permission.resources].filter(Boolean).join("\n");
        section.append(title, details);
        for (const [decision, label] of [["once", text.allowOnce], ["reject", text.reject]]) {
          const button = document.createElement("button");
          button.textContent = label;
          button.addEventListener("click", () => send({ type: "permission", requestID: permission.id, decision }));
          section.append(button);
        }
        permissions.append(section);
      }
    } else if (message.type === "sent") {
      sending = false;
      syncControls();
      if (selected === message.sessionID && input.value.trim() === message.text) input.value = "";
    } else if (message.type === "sendFailed") {
      sending = false;
      syncControls();
    } else if (message.type === "status") {
      status.textContent = message.message;
    } else if (message.type === "error") {
      error.textContent = message.message;
    }
  });
  updateEmptyState();
  syncControls();
  vscode.postMessage({ type: "ready" });
}());
