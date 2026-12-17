(function () {
  const vscode = acquireVsCodeApi();
  const text = globalThis.chatL10n;
  const models = document.getElementById("models");
  const historyMenu = document.getElementById("history-menu");
  const historyButton = document.getElementById("history-button");
  const historyList = document.getElementById("history-list");
  const historyDeleteIcon = document.getElementById("history-delete-icon");
  const historyDeleteButtons = [];
  const agentMenu = document.getElementById("agent-menu");
  const agentPicker = document.getElementById("agent-picker");
  const agentName = document.getElementById("agent-name");
  const agentList = document.getElementById("agent-list");
  const agentModes = new Map(["build", "plan"].map(mode => [mode, document.getElementById(`mode-${mode}`)]));
  const conversationTitle = document.getElementById("conversation-title");
  const messages = document.getElementById("messages");
  const permissions = document.getElementById("permissions");
  const status = document.getElementById("status");
  const historyNote = document.getElementById("history-note");
  const error = document.getElementById("error");
  const input = document.getElementById("input");
  const submit = document.getElementById("submit");
  const stop = document.getElementById("stop");
  const retry = document.getElementById("retry");
  const jump = document.getElementById("jump");
  const copyStatus = document.getElementById("copy-status");
  const executionLine = document.getElementById("execution");
  const executionStatus = document.getElementById("execution-status");
  const executionTime = document.getElementById("execution-time");
  const form = document.getElementById("form");
  const welcome = document.getElementById("welcome");
  const newButton = document.getElementById("new");
  const refreshButton = document.getElementById("refresh");
  const deleteButton = document.getElementById("delete");
  const renameButton = document.getElementById("rename");
  const moreMenu = document.getElementById("more-menu");
  const { mergeSnapshot, applyActivity } = globalThis.transcriptState;
  const views = new Map();
  let transcript = new Map();
  const dirty = new Set();
  const seconds = new Intl.NumberFormat(document.documentElement.lang, { style: "unit", unit: "second" });
  let frame;
  let execution;
  let canStop = false;
  let stopping = false;
  let clock;
  let selected = "";
  let sessionList = [];
  let agentListData = [];
  let modelList = [];
  let selectedModel = "";
  let selectedModelLabel = "";
  let selectedAgent = "";
  let selectedAgentLabel = "";
  let modelsReady = false;
  let agentsReady = false;
  let sending = false;
  let changingModel = false;
  let changingAgent = false;
  let deleting = false;
  let renaming = false;
  let retryID;
  let followLatest = true;

  function updateScroll(top) {
    jump.hidden = followLatest || messages.hidden;
    messages.scrollTop = followLatest ? messages.scrollHeight : top;
  }

  messages.addEventListener("scroll", () => {
    followLatest = messages.scrollHeight - messages.clientHeight - messages.scrollTop <= 24;
    jump.hidden = followLatest || messages.hidden;
  });
  jump.addEventListener("click", () => {
    followLatest = true;
    updateScroll(0);
    messages.focus();
  });

  function running() {
    return execution?.state === "running" || execution?.state === "retrying";
  }

  function isBusy() {
    return sending || changingModel || changingAgent || deleting || renaming;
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
    const busy = isBusy();
    submit.hidden = running();
    submit.disabled = busy || running() || stopping;
    stop.hidden = !running();
    stop.disabled = stopping || !canStop || deleting;
    retry.hidden = !retryID || running();
    retry.disabled = submit.disabled;
    newButton.disabled = busy;
    refreshButton.disabled = busy;
    deleteButton.disabled = busy || !selected;
    for (const button of historyDeleteButtons) button.disabled = busy;
    renameButton.disabled = busy || !selected;
    models.disabled = busy || !modelsReady || modelList.length === 0;
    const agentDisabled = busy || running() || stopping || !agentsReady || agentListData.length === 0;
    agentPicker.setAttribute("aria-disabled", String(agentDisabled));
    agentPicker.tabIndex = agentDisabled ? -1 : 0;
    for (const [mode, button] of agentModes) {
      button.hidden = !agentListData.some(agent => agent.name === mode);
      button.disabled = agentDisabled;
      button.setAttribute("aria-pressed", String(mode === selectedAgent));
    }
  }

  function renderHistory() {
    historyList.replaceChildren();
    historyDeleteButtons.length = 0;
    if (!sessionList.length) {
      const empty = document.createElement("div");
      empty.className = "menu-empty";
      empty.textContent = text.emptyHistory;
      historyList.append(empty);
    }
    for (const session of sessionList) {
      const row = document.createElement("div");
      row.className = "history-row";
      row.setAttribute("role", "group");
      const option = document.createElement("button");
      option.type = "button";
      option.className = "menu-item";
      option.setAttribute("role", "menuitem");
      option.textContent = session.title;
      option.addEventListener("click", () => {
        if (isBusy()) return;
        historyMenu.open = false;
        if (session.id !== selected) send({ type: "select", sessionID: session.id });
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-button history-delete";
      remove.disabled = isBusy();
      remove.setAttribute("role", "menuitem");
      remove.title = text.deleteFromHistory.replace("{0}", () => session.title);
      remove.setAttribute("aria-label", remove.title);
      remove.append(historyDeleteIcon.content.cloneNode(true));
      remove.addEventListener("click", () => {
        historyButton.focus();
        requestDeletion(session.id);
      });
      historyDeleteButtons.push(remove);
      row.append(option, remove);
      historyList.append(row);
    }
    historyList.append(historyNote);
    const current = sessionList.find(session => session.id === selected);
    conversationTitle.textContent = current?.title ?? text.newConversation;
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

  function chooseAgent(name) {
    if (agentPicker.getAttribute("aria-disabled") === "true" || name === selectedAgent) return;
    changingAgent = true;
    syncControls();
    send({ type: "agent", sessionID: selected, agentName: name });
  }

  function renderAgents() {
    agentName.textContent = selectedAgentLabel || text.noAgent;
    agentList.replaceChildren();
    for (const agent of agentListData) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "menu-item agent-option";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(agent.name === selectedAgent));
      const name = document.createElement("span");
      name.textContent = agent.label;
      option.append(name);
      if (agent.description) {
        const description = document.createElement("small");
        description.textContent = agent.description;
        option.append(description);
      }
      option.addEventListener("click", () => chooseAgent(agent.name));
      agentList.append(option);
    }
    if (!agentListData.length) {
      const empty = document.createElement("div");
      empty.className = "menu-empty";
      empty.textContent = text.noAgents;
      agentList.append(empty);
    }
    syncControls();
  }

  function updateEmptyState() {
    const empty = messages.children.length === 0;
    messages.hidden = empty;
    welcome.hidden = !empty;
  }

  /** @param {import("./chatProtocol.js").Incoming} message */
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

  function copyButton(content, code = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "transcript-button";
    button.textContent = code ? text.copyCode : text.copyMessage;
    button.addEventListener("click", () => {
      copyStatus.textContent = "";
      send({ type: "copy", text: content });
    });
    return button;
  }

  function renderText(part, cache, key) {
    if (!part.complete) return pre(part.text);
    const previous = cache.get(key);
    if (previous?.text === part.text) return previous.node;
    const node = globalThis.renderChatMarkdown(part.text, copyButton, url => send({ type: "openLink", url }));
    cache.set(key, { text: part.text, node });
    return node;
  }

  function detailValue(container, label, value) {
    if (!value) return;
    const heading = document.createElement("strong");
    heading.textContent = label;
    container.append(heading, pre(value.length > 4000 ? `${value.slice(0, 4000)}\n${text.truncated}` : value));
  }

  function renderItem(item) {
    let view = views.get(item.id);
    if (!view) {
      const article = bubble(item.role);
      view = { article, label: article.children[0], markdown: new Map(), details: new Map() };
      views.set(item.id, view);
    }
    if (item.role === "user") {
      view.article.replaceChildren(view.label, pre(item.text), copyButton(item.text));
      return view.article;
    }
    const nodes = [];
    const answer = [];
    for (const [key, part] of item.parts) {
      if (part.type !== "tool" && !part.text) continue;
      if (part.type === "text") {
        answer.push(part.text);
        nodes.push(renderText(part, view.markdown, key));
        continue;
      }
      const previous = view.details.get(key);
      const details = previous?.node ?? document.createElement("details");
      details.className = "activity";
      if (part.type === "reasoning" && (!previous || previous.complete !== part.complete)) details.open = !part.complete;
      view.details.set(key, { node: details, complete: part.complete });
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
    if (answer.length) nodes.push(copyButton(answer.join("\n")));
    view.article.replaceChildren(view.label, ...nodes);
    return view.article;
  }

  function updateTranscript(items) {
    const top = messages.scrollTop;
    transcript = mergeSnapshot(transcript, items);
    for (const id of views.keys()) {
      if (!transcript.has(id)) views.delete(id);
    }
    dirty.clear();
    messages.replaceChildren(...Array.from(transcript.values(), renderItem));
    updateEmptyState();
    updateScroll(top);
  }

  function updateActivity(message) {
    const previous = transcript.get(message.id);
    const item = applyActivity(previous, message);
    if (item === previous) return;
    transcript.set(message.id, item);
    dirty.add(message.id);
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const top = messages.scrollTop;
      for (const id of dirty) {
        const attached = views.get(id)?.article.parentNode === messages;
        const article = renderItem(transcript.get(id));
        if (!attached) messages.append(article);
      }
      dirty.clear();
      updateEmptyState();
      updateScroll(top);
    });
  }

  function clearConversation() {
    transcript.clear();
    views.clear();
    dirty.clear();
    messages.replaceChildren();
    permissions.replaceChildren();
    execution = undefined;
    stopping = false;
    canStop = false;
    followLatest = true;
    retryID = undefined;
    copyStatus.textContent = "";
    showExecution();
    updateEmptyState();
    updateScroll(0);
  }

  retry.addEventListener("click", () => {
    if (!retryID || retry.disabled) return;
    sending = true;
    followLatest = true;
    updateScroll(0);
    syncControls();
    send({ type: "retry", sessionID: selected, messageID: retryID });
  });

  stop.addEventListener("click", () => {
    if (stop.disabled || !running()) return;
    stopping = true;
    syncControls();
    send({ type: "stop", sessionID: selected });
  });

  newButton.addEventListener("click", () => send({ type: "new" }));
  refreshButton.addEventListener("click", () => {
    moreMenu.open = false;
    send({ type: "refresh" });
  });
  function requestDeletion(sessionID) {
    if (!sessionID || isBusy()) return;
    deleting = true;
    syncControls();
    send({ type: "delete", sessionID });
  }

  deleteButton.addEventListener("click", () => {
    if (!selected || deleteButton.disabled) return;
    moreMenu.open = false;
    requestDeletion(selected);
  });
  agentPicker.addEventListener("click", event => {
    if (agentPicker.getAttribute("aria-disabled") === "true") event.preventDefault();
  });
  for (const [mode, button] of agentModes) {
    button.addEventListener("click", () => chooseAgent(mode));
  }
  renameButton.addEventListener("click", () => {
    if (!selected || renameButton.disabled) return;
    renaming = true;
    moreMenu.open = false;
    syncControls();
    send({ type: "rename", sessionID: selected });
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
      followLatest = true;
      updateScroll(0);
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
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.repeat) return;
    const menu = [historyMenu, moreMenu, agentMenu].find(item => item.open);
    if (menu) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector("summary")?.focus();
    } else if (running() && !stop.disabled) {
      stop.click();
      event.preventDefault();
    }
  });

  window.addEventListener("message", event => {
    const message = event.data;
    if (!globalThis.chatProtocol.isOutgoing(message)) {
      error.textContent = text.invalidUpdate;
      return;
    }
    if (message.type === "sessions") {
      sessionList = message.sessions;
      renderHistory();
      historyNote.hidden = !message.truncated;
    } else if (message.type === "agents") {
      agentListData = message.agents;
      agentsReady = true;
      renderAgents();
    } else if (message.type === "models") {
      modelList = message.models;
      modelsReady = true;
      renderModels();
    } else if (message.type === "modelSelection") {
      selectedModel = message.key;
      selectedModelLabel = message.label;
      renderModels();
    } else if (message.type === "agentSelection") {
      selectedAgent = message.name;
      selectedAgentLabel = message.label;
      renderAgents();
    } else if (message.type === "modelChanged" || message.type === "modelChangeFailed") {
      changingModel = false;
      syncControls();
    } else if (message.type === "agentChanged" || message.type === "agentChangeFailed") {
      changingAgent = false;
      agentMenu.open = false;
      syncControls();
    } else if (message.type === "renameFinished") {
      renaming = false;
      syncControls();
    } else if (message.type === "selected") {
      selected = message.sessionID;
      vscode.setState({ sessionID: selected });
      conversationTitle.textContent = message.title;
      clearConversation();
      renderAgents();
    } else if (message.type === "deleted") {
      sessionList = sessionList.filter(session => session.id !== message.sessionID);
      if (selected === message.sessionID) {
        selected = "";
        vscode.setState({ sessionID: selected });
        conversationTitle.textContent = text.newConversation;
        clearConversation();
      }
      renderHistory();
      syncControls();
    } else if (message.type === "renamed") {
      sessionList = sessionList.map(session => session.id === message.sessionID
        ? { ...session, title: message.title } : session);
      conversationTitle.textContent = selected === message.sessionID ? message.title : conversationTitle.textContent;
      renaming = false;
      renderHistory();
      syncControls();
    } else if (message.type === "deleteFinished") {
      deleting = false;
      syncControls();
    } else if (message.type === "messages" && message.sessionID === selected) {
      retryID = message.retryID;
      updateTranscript(message.messages);
      syncControls();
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
      if (selected === message.sessionID) {
        retryID = undefined;
        if (!message.retry && input.value.trim() === message.text) input.value = "";
      }
      syncControls();
    } else if (message.type === "sendFailed") {
      sending = false;
      syncControls();
    } else if (message.type === "status") {
      status.textContent = message.message;
    } else if (message.type === "copied") {
      copyStatus.textContent = text.copied;
    } else if (message.type === "error") {
      error.textContent = message.message;
    }
  });
  updateEmptyState();
  syncControls();
  vscode.postMessage({ type: "ready", sessionID: vscode.getState()?.sessionID });
}());
