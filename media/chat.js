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
  const stop = document.getElementById("stop");
  const executionLine = document.getElementById("execution");
  const executionStatus = document.getElementById("execution-status");
  const executionTime = document.getElementById("execution-time");
  const form = document.getElementById("form");
  const welcome = document.getElementById("welcome");
  const newButton = document.getElementById("new");
  const refreshButton = document.getElementById("refresh");
  const deleteButton = document.getElementById("delete");
  const transcript = new Map();
  const dirty = new Set();
  const seconds = new Intl.NumberFormat(document.documentElement.lang, { style: "unit", unit: "second" });
  let frame;
  let execution;
  let canStop = false;
  let stopping = false;
  let clock;
  let selected = "";
  let sessionList = [];
  let modelList = [];
  let selectedModel = "";
  let selectedModelLabel = "";
  let modelsReady = false;
  let sending = false;
  let changingModel = false;
  let deleting = false;

  function running() {
    return execution?.state === "running" || execution?.state === "retrying";
  }

  function duration(ms) {
    return text.duration.replace("{0}", seconds.format(Math.floor(Math.max(0, ms) / 1000)));
  }

  function updateTime() {
    executionTime.textContent = execution?.started == null || (!running() && execution.ended == null)
      ? "" : duration((execution.ended ?? Date.now()) - execution.started);
  }

  function showExecution() {
    executionLine.hidden = !execution;
    executionStatus.textContent = execution
      ? [text[execution.state], execution.detail].filter(Boolean).join(" — ") : "";
    updateTime();
    clearInterval(clock);
    clock = running() && execution.started != null ? setInterval(updateTime, 1000) : undefined;
    syncControls();
  }

  function syncControls() {
    const busy = sending || changingModel || deleting;
    submit.hidden = running();
    submit.disabled = busy || running() || stopping;
    stop.hidden = !running();
    stop.disabled = stopping || !canStop || deleting;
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

  function bubble(role) {
    const article = document.createElement("article");
    article.className = `message message-${role}`;
    const label = document.createElement("strong");
    label.textContent = role === "user" ? text.you : "OpenCode Prompt GUI";
    article.append(label);
    return article;
  }

  function pre(content) {
    const node = document.createElement("pre");
    node.textContent = content;
    return node;
  }

  function partKey(part) {
    return part.type === "tool" ? `tool:${part.id}` : `${part.type}:${part.ordinal}`;
  }

  function detailValue(container, label, value) {
    if (!value) return;
    const heading = document.createElement("strong");
    heading.textContent = label;
    container.append(heading, pre(value.length > 4000 ? `${value.slice(0, 4000)}\n${text.truncated}` : value));
  }

  function renderItem(item) {
    if (!item.article) {
      item.article = bubble(item.role);
      item.label = item.article.children[0];
    }
    if (item.role === "user") {
      item.article.replaceChildren(item.label, pre(item.text));
      return item.article;
    }
    const nodes = [];
    for (const [key, part] of item.parts) {
      if (part.type !== "tool" && !part.text) continue;
      if (part.type === "text") {
        nodes.push(pre(part.text));
        continue;
      }
      const previous = item.details.get(key);
      const details = previous?.node ?? document.createElement("details");
      details.className = "activity";
      if (part.type === "reasoning" && (!previous || previous.complete !== part.complete)) details.open = !part.complete;
      item.details.set(key, { node: details, complete: part.complete });
      const summary = document.createElement("summary");
      summary.textContent = part.type === "reasoning" ? text.reasoning
        : [part.name || text.tool, text[part.state]].filter(Boolean).join(" — ");
      details.replaceChildren(summary);
      if (part.type === "reasoning") details.append(pre(part.text));
      else {
        detailValue(details, text.toolInput, part.input);
        detailValue(details, text.toolOutput, part.output);
        detailValue(details, text.failed, part.error);
      }
      nodes.push(details);
    }
    if (item.duration != null) {
      const time = document.createElement("small");
      time.className = "execution-line";
      time.textContent = duration(item.duration);
      nodes.push(time);
    }
    item.article.replaceChildren(item.label, ...nodes);
    return item.article;
  }

  function updateTranscript(items) {
    const previous = new Map(transcript);
    const saved = new Set(items.map(item => item.id));
    const partials = new Map();
    let anchor;
    for (const [id, item] of previous) {
      if (saved.has(id)) anchor = id;
      else if (item.role === "assistant") {
        const group = partials.get(anchor) ?? [];
        group.push([id, item]);
        partials.set(anchor, group);
      }
    }
    transcript.clear();
    for (const [id, item] of partials.get(undefined) ?? []) transcript.set(id, item);
    for (const item of items) {
      if (item.role === "user") {
        transcript.set(item.id, item);
      } else {
        const live = previous.get(item.id);
        const parts = new Map(item.parts.map(part => {
          const key = partKey(part);
          const current = live?.parts.get(key);
          if (part.type === "tool") {
            const terminal = part.state === "succeeded" || part.state === "failed";
            return [key, terminal ? part : { ...part, ...current }];
          }
          return [key, !part.complete && current?.text?.startsWith(part.text) ? current : part];
        }));
        for (const [key, part] of live?.parts ?? []) {
          if (!parts.has(key)) parts.set(key, part);
        }
        transcript.set(item.id, { ...live, ...item, parts, details: live?.details ?? new Map() });
      }
      for (const [id, partial] of partials.get(item.id) ?? []) transcript.set(id, partial);
    }
    dirty.clear();
    messages.replaceChildren(...Array.from(transcript.values(), renderItem));
    updateEmptyState();
  }

  function updateActivity(message) {
    let item = transcript.get(message.id);
    if (!item) {
      item = { role: "assistant", parts: new Map(), details: new Map() };
      transcript.set(message.id, item);
    }
    const part = message.part;
    const key = partKey(part);
    const previous = item.parts.get(key);
    if (message.append && previous?.complete) return;
    item.parts.set(key, part.type === "tool" ? { ...previous, ...part } :
      message.append ? { ...part, text: (previous?.text ?? "") + part.text } : part);
    dirty.add(item);
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      for (const entry of dirty) {
        const attached = entry.article?.parentNode === messages;
        const article = renderItem(entry);
        if (!attached) messages.append(article);
      }
      dirty.clear();
      updateEmptyState();
      messages.scrollTop = messages.scrollHeight;
    });
  }

  function clearConversation() {
    transcript.clear();
    dirty.clear();
    messages.replaceChildren();
    permissions.replaceChildren();
    execution = undefined;
    stopping = false;
    canStop = false;
    showExecution();
    updateEmptyState();
  }

  stop.addEventListener("click", () => {
    if (stop.disabled || !running()) return;
    stopping = true;
    syncControls();
    send({ type: "stop", sessionID: selected });
  });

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
      vscode.setState({ sessionID: selected });
      sessions.value = selected;
      clearConversation();
    } else if (message.type === "deleted") {
      sessionList = sessionList.filter(session => session.id !== message.sessionID);
      if (selected === message.sessionID) {
        selected = "";
        vscode.setState({ sessionID: selected });
        clearConversation();
      }
      renderSessions();
      syncControls();
    } else if (message.type === "deleteFinished") {
      deleting = false;
      syncControls();
    } else if (message.type === "messages" && message.sessionID === selected) {
      updateTranscript(message.messages);
    } else if (message.type === "activity" && message.sessionID === selected) {
      updateActivity(message);
    } else if (message.type === "execution" && message.sessionID === selected) {
      execution = message.execution;
      stopping = message.stopping;
      canStop = message.canStop;
      showExecution();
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
  vscode.postMessage({ type: "ready", sessionID: vscode.getState()?.sessionID });
}());
