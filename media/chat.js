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
  const steer = document.getElementById("steer");
  const inbox = document.getElementById("inbox");
  const stop = document.getElementById("stop");
  const retry = document.getElementById("retry");
  const turnChangeButton = document.getElementById("turn-change");
  const reviewMenu = document.getElementById("review-menu");
  const reviewButton = document.getElementById("review-button");
  const reviewFilesContainer = document.getElementById("review-files");
  const openReviewAllButton = document.getElementById("open-review-all");
  const reviewOpenButtons = new Set();
  const reviewDecisionButtons = new Set();
  const reviewUndoButtons = new Set();
  const reviewRestoreButtons = new Set();
  const jump = document.getElementById("jump");
  const copyStatus = document.getElementById("copy-status");
  const attachmentsContainer = document.getElementById("attachments");
  const attachmentStatus = document.getElementById("attachment-status");
  const contextMenu = document.getElementById("context-menu");
  const attachActiveButton = document.getElementById("attach-active");
  const attachFilesButton = document.getElementById("attach-files");
  const attachTerminalButton = document.getElementById("attach-terminal");
  const filePicker = document.getElementById("file-picker");
  const fileSuggestions = document.getElementById("file-suggestions");
  const executionLine = document.getElementById("execution");
  const executionStatus = document.getElementById("execution-status");
  const executionTime = document.getElementById("execution-time");
  const form = document.getElementById("form");
  const welcome = document.getElementById("welcome");
  const newButton = document.getElementById("new");
  const refreshButton = document.getElementById("refresh");
  const deleteButton = document.getElementById("delete");
  const renameButton = document.getElementById("rename");
  const forkButton = document.getElementById("fork");
  const compactButton = document.getElementById("compact");
  const exportButton = document.getElementById("export");
  const archiveButton = document.getElementById("archive");
  const historySearch = document.getElementById("history-search");
  const usageLine = document.getElementById("usage");
  const editButtons = new Set();
  const moreMenu = document.getElementById("more-menu");
  const { mergeSnapshot, applyActivity } = globalThis.transcriptState;
  const views = new Map();
  let transcript = new Map();
  const dirty = new Set();
  const seconds = new Intl.NumberFormat(document.documentElement.lang, { style: "unit", unit: "second" });
  const integers = new Intl.NumberFormat(document.documentElement.lang);
  const dollars = new Intl.NumberFormat(document.documentElement.lang, { style: "currency", currency: "USD", maximumFractionDigits: 4 });
  const percents = new Intl.NumberFormat(document.documentElement.lang, { style: "percent" });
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
  let sessionAction = false;
  let historyQuery = "";
  let historyTimer;
  let compacting = false;
  const attachments = new Map();
  let pendingAttachments = 0;
  let fileMention;
  let commandQuery;
  let inboxSupported = false;
  let searchTimer;
  let retryID;
  let turnChange;
  let changingTurn = false;
  let changeIDs = new Set();
  let reviewFiles = [];
  let reviewLoaded = false;
  let reviewLoading = false;
  let reviewActionPending = false;
  const loadedChanges = new Set();
  let followLatest = true;

  function updateScroll(top) {
    jump.hidden = followLatest || messages.hidden;
    messages.scrollTop = followLatest ? messages.scrollHeight : top;
  }
  reviewButton.addEventListener("click", event => {
    if (!selected || isBusy()) event.preventDefault();
  });
  reviewMenu.addEventListener("toggle", () => {
    if (!reviewMenu.open || !selected || reviewLoading || reviewLoaded) return;
    reviewLoading = true;
    renderReviewFiles();
    send({ type: "loadReview", sessionID: selected });
  });
  openReviewAllButton.addEventListener("click", () => {
    if (!selected || openReviewAllButton.disabled) return;
    reviewMenu.open = false;
    send({ type: "openReview", sessionID: selected });
  });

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
    return sending || changingModel || changingAgent || deleting || renaming || changingTurn || sessionAction;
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
    submit.hidden = false;
    submit.textContent = running() ? text.queue : text.send;
    submit.disabled = busy || pendingAttachments > 0 || (running() && !inboxSupported) || stopping;
    steer.hidden = !running();
    steer.disabled = submit.disabled;
    stop.hidden = !running();
    stop.disabled = stopping || !canStop || deleting;
    retry.hidden = !retryID || running();
    retry.disabled = submit.disabled;
    turnChangeButton.hidden = !turnChange || running();
    turnChangeButton.disabled = busy || stopping;
    turnChangeButton.textContent = turnChange?.action === "undo" ? text.undoChanges : text.restoreChanges;
    newButton.disabled = busy;
    refreshButton.disabled = busy;
    deleteButton.disabled = busy || !selected;
    for (const button of historyDeleteButtons) button.disabled = busy;
    renameButton.disabled = busy || !selected;
    const changeLocked = busy || !selected || running() || stopping || compacting;
    forkButton.disabled = changeLocked;
    compactButton.disabled = changeLocked;
    archiveButton.disabled = changeLocked;
    exportButton.disabled = busy || !selected;
    reviewButton.setAttribute("aria-disabled", String(busy || !selected));
    reviewButton.tabIndex = busy || !selected ? -1 : 0;
    openReviewAllButton.disabled = busy || reviewActionPending || !reviewFiles.some(file => file.textDiff && file.complete);
    for (const button of reviewOpenButtons) button.disabled = busy || reviewActionPending ||
      button.getAttribute("data-complete") !== "true";
    for (const button of reviewDecisionButtons) button.disabled = busy || reviewActionPending;
    for (const button of reviewUndoButtons) button.disabled = busy || reviewActionPending ||
      button.getAttribute("data-complete") !== "true";
    for (const button of reviewRestoreButtons) button.disabled = busy || reviewActionPending;
    for (const button of editButtons) button.disabled = changeLocked;
    attachActiveButton.disabled = busy;
    attachFilesButton.disabled = busy;
    attachTerminalButton.disabled = busy;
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
      empty.textContent = historyQuery ? text.noHistoryMatches : text.emptyHistory;
      historyList.append(empty);
    }
    for (const session of sessionList) {
      const row = document.createElement("div");
      row.className = "history-row";
      row.setAttribute("role", "group");
      const option = document.createElement("button");
      option.type = "button";
      option.className = "menu-item";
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
    if (current || !selected) conversationTitle.textContent = current?.title ?? text.newConversation;
  }

  function renderReviewFiles() {
    reviewFilesContainer.replaceChildren();
    reviewOpenButtons.clear();
    reviewDecisionButtons.clear();
    reviewUndoButtons.clear();
    reviewRestoreButtons.clear();
    if (reviewLoading) {
      const loading = document.createElement("div");
      loading.className = "menu-empty";
      loading.textContent = text.loadingChanges;
      reviewFilesContainer.append(loading);
      openReviewAllButton.disabled = true;
      return;
    }
    if (!reviewFiles.length) {
      const empty = document.createElement("div");
      empty.className = "menu-empty";
      empty.textContent = text.noConversationChanges;
      reviewFilesContainer.append(empty);
      openReviewAllButton.disabled = true;
      return;
    }
    const root = { folders: new Map(), files: [] };
    for (const file of reviewFiles) {
      const segments = file.path.replace(/\\/g, "/").split("/").filter(Boolean);
      let folder = root;
      for (const segment of segments.slice(0, -1)) {
        if (!folder.folders.has(segment)) folder.folders.set(segment, { folders: new Map(), files: [] });
        folder = folder.folders.get(segment);
      }
      folder.files.push(file);
    }
    const appendTree = (folder, container) => {
      for (const [name, child] of [...folder.folders].sort(([left], [right]) => left.localeCompare(right))) {
        const details = document.createElement("details");
        details.className = "review-folder";
        const summary = document.createElement("summary");
        summary.textContent = name;
        const nested = document.createElement("div");
        nested.className = "review-children";
        details.append(summary, nested);
        appendTree(child, nested);
        container.append(details);
      }
      for (const file of folder.files.sort((left, right) => left.path.localeCompare(right.path))) {
        const row = document.createElement("div");
        row.className = "review-file";
        const open = document.createElement("button");
        open.type = "button";
        open.className = "menu-item";
        const name = file.path.split(/[\\/]/).at(-1) || file.path;
        open.textContent = `${name} (+${integers.format(file.additions)} / −${integers.format(file.deletions)})`;
        open.title = file.path;
        open.setAttribute("aria-label", `${file.path}: ${text.openFileDiff}`);
        open.setAttribute("data-complete", String(file.textDiff && file.complete));
        open.disabled = !file.textDiff || !file.complete;
        open.addEventListener("click", () => {
          if (!selected || open.disabled) return;
          reviewMenu.open = false;
          send({ type: "openReviewFile", sessionID: selected, path: file.path });
        });
        reviewOpenButtons.add(open);
        const info = document.createElement("small");
        info.textContent = `${text[file.status]} · ${file.textDiff
          ? file.complete ? text.openFileDiff : text.incompleteDiff : text.incompleteDiff}`;
        const decision = document.createElement("button");
        decision.type = "button";
        decision.className = "review-decision";
        decision.textContent = file.reviewed ? text.markUnreviewed : text.markReviewed;
        decision.setAttribute("aria-label", (file.reviewed ? text.markFileUnreviewed : text.markFileReviewed)
          .replace("{0}", () => file.path));
        decision.addEventListener("click", () => {
          if (!selected || isBusy() || reviewActionPending) return;
          reviewActionPending = true;
          syncControls();
          send({ type: "reviewDecision", sessionID: selected, path: file.path, target: "file",
            id: file.path, reviewed: !file.reviewed });
        });
        reviewDecisionButtons.add(decision);
        const undoFile = document.createElement("button");
        undoFile.type = "button";
        undoFile.className = "review-decision";
        undoFile.textContent = text.undoFileChanges;
        undoFile.setAttribute("aria-label", text.undoFileChangesFor.replace("{0}", () => file.path));
        undoFile.setAttribute("data-complete", String(file.textDiff && file.complete));
        undoFile.addEventListener("click", () => {
          if (!selected || isBusy() || reviewActionPending || undoFile.disabled) return;
          reviewActionPending = true;
          syncControls();
          send({ type: "undoReviewFile", sessionID: selected, path: file.path });
        });
        reviewUndoButtons.add(undoFile);
        row.append(open, info, decision, undoFile);
        if (file.restoreAvailable) {
          const restoreFile = document.createElement("button");
          restoreFile.type = "button";
          restoreFile.className = "review-decision";
          restoreFile.textContent = text.restoreFileChanges;
          restoreFile.setAttribute("aria-label", text.restoreFileChangesFor.replace("{0}", () => file.path));
          restoreFile.addEventListener("click", () => {
            if (!selected || isBusy() || reviewActionPending) return;
            reviewActionPending = true;
            syncControls();
            send({ type: "restoreReviewFile", sessionID: selected, path: file.path });
          });
          reviewRestoreButtons.add(restoreFile);
          row.append(restoreFile);
        }
        for (const block of file.blocks) {
          const blockRow = document.createElement("div");
          blockRow.className = "review-block";
          const blockSummary = document.createElement("small");
          blockSummary.textContent = `+${integers.format(block.additions)} / −${integers.format(block.deletions)}`;
          const blockDecision = document.createElement("button");
          blockDecision.type = "button";
          blockDecision.className = "review-decision";
          blockDecision.textContent = block.reviewed ? text.markUnreviewed : text.markReviewed;
          blockDecision.setAttribute("aria-label", (block.reviewed ? text.markBlockUnreviewed : text.markBlockReviewed)
            .replace("{0}", () => file.path)
            .replace("{1}", () => integers.format(block.additions))
            .replace("{2}", () => integers.format(block.deletions)));
          blockDecision.addEventListener("click", () => {
            if (!selected || isBusy() || reviewActionPending) return;
            reviewActionPending = true;
            syncControls();
            send({ type: "reviewDecision", sessionID: selected, path: file.path, target: "block",
              id: block.id, reviewed: !block.reviewed });
          });
          reviewDecisionButtons.add(blockDecision);
          const undoBlock = document.createElement("button");
          undoBlock.type = "button";
          undoBlock.className = "review-decision";
          undoBlock.textContent = text.undoBlockChanges;
          undoBlock.setAttribute("aria-label", text.undoBlockChangesFor
            .replace("{0}", () => file.path)
            .replace("{1}", () => integers.format(block.additions))
            .replace("{2}", () => integers.format(block.deletions)));
          undoBlock.setAttribute("data-complete", String(file.textDiff && file.complete));
          undoBlock.addEventListener("click", () => {
            if (!selected || isBusy() || reviewActionPending || undoBlock.disabled) return;
            reviewActionPending = true;
            syncControls();
            send({ type: "undoReviewBlock", sessionID: selected, path: file.path, blockID: block.id });
          });
          reviewUndoButtons.add(undoBlock);
          blockRow.append(blockSummary, blockDecision, undoBlock);
          row.append(blockRow);
        }
        container.append(row);
      }
    };
    appendTree(root, reviewFilesContainer);
    syncControls();
  }

  function searchHistory() {
    clearTimeout(historyTimer);
    historyTimer = undefined;
    send({ type: "searchSessions", query: historyQuery });
  }

  function formatUsage(message) {
    const parts = [];
    if (message.tokens) parts.push(text.usageTokens.replace("{0}", () => integers.format(message.tokens)));
    if (message.cost) parts.push(dollars.format(message.cost));
    if (message.context !== undefined) {
      parts.push(message.contextLimit
        ? text.usageContextLimit.replace("{0}", () => integers.format(message.context))
          .replace("{1}", () => integers.format(message.contextLimit))
          .replace("{2}", () => percents.format(message.context / message.contextLimit))
        : text.usageContext.replace("{0}", () => integers.format(message.context)));
    }
    if (message.compacting) parts.push(text.compacting);
    return parts.join(" · ");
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
      option.setAttribute("aria-pressed", String(agent.name === selectedAgent));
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

  function renderAttachments() {
    attachmentsContainer.replaceChildren();
    for (const [id, label] of attachments) {
      const chip = document.createElement("span");
      chip.className = "attachment-chip";
      const name = document.createElement("span");
      name.textContent = label;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.title = text.removeAttachment.replace("{0}", () => label);
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () => {
        attachments.delete(id);
        renderAttachments();
        syncControls();
        send({ type: "removeAttachment", id });
      });
      chip.append(name, remove);
      attachmentsContainer.append(chip);
    }
  }

  function requestAttachment(message) {
    pendingAttachments++;
    syncControls();
    send(message);
  }

  function activeMention() {
    const cursor = input.selectionStart;
    const match = /(?:^|\s)@([^\s@]*)$/.exec(input.value.slice(0, cursor));
    if (!match || !match[1]) return;
    return {
      query: match[1],
      start: cursor - match[1].length - 1,
      end: cursor
    };
  }

  function dismissFileSuggestions() {
    clearTimeout(searchTimer);
    fileMention = undefined;
    commandQuery = undefined;
    fileSuggestions.hidden = true;
  }

  function updateFileSuggestions() {
    dismissFileSuggestions();
    const command = /^\/([^\s/]*)$/.exec(input.value.slice(0, input.selectionStart));
    if (command) {
      for (const menu of menus) menu.open = false;
      commandQuery = command[1];
      searchTimer = setTimeout(() => send({ type: "searchCommands", query: commandQuery }), 160);
      return;
    }
    const mention = activeMention();
    if (!mention) return;
    for (const menu of menus) menu.open = false;
    fileMention = mention;
    searchTimer = setTimeout(() => send({ type: "searchFiles", query: mention.query }), 160);
  }

  function chooseWorkspaceFile(path) {
    if (!fileMention) return;
    const { start, end } = fileMention;
    input.setRangeText(`@${path} `, start, end, "end");
    input.focus();
    dismissFileSuggestions();
    requestAttachment({ type: "attachWorkspaceFile", sessionID: selected, path });
  }

  function encodeFile(file) {
    if (!file.size || file.size > 1000000) {
      error.textContent = text.droppedFileTooLarge;
      return;
    }
    const sessionID = selected;
    const mimeType = (file.type || "").split(";")[0].trim() || "application/octet-stream";
    pendingAttachments++;
    syncControls();
    void file.arrayBuffer().then(buffer => {
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      const data = btoa(binary);
      send({
        type: "attachDroppedFile",
        sessionID,
        name: file.name,
        mimeType,
        data
      });
    }).catch(() => {
      pendingAttachments = Math.max(0, pendingAttachments - 1);
      error.textContent = text.droppedFileReadFailed;
      syncControls();
    });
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
    const node = globalThis.renderChatMarkdown(part.text, copyButton,
      url => send({ type: "openLink", url }),
      (path, line) => send({ type: "openFile", path, line }));
    cache.set(key, { text: part.text, node });
    return node;
  }

  function detailValue(container, label, value) {
    if (!value) return;
    const heading = document.createElement("strong");
    heading.textContent = label;
    container.append(heading, pre(value.length > 4000 ? `${value.slice(0, 4000)}\n${text.truncated}` : value));
  }

  function samePart(left, right) {
    if (left.type !== right.type) return false;
    if (left.type === "tool") {
      return left.id === right.id && left.name === right.name && left.state === right.state &&
        left.input === right.input && left.output === right.output && left.error === right.error;
    }
    return left.ordinal === right.ordinal && left.text === right.text && left.complete === right.complete;
  }

  function sameItem(left, right) {
    if (left.role !== right.role || left.id !== right.id) return false;
    if (left.role === "user") return left.text === right.text;
    if (left.duration !== right.duration || left.parts.size !== right.parts.size) return false;
    for (const [key, part] of left.parts) {
      const current = right.parts.get(key);
      if (!current || !samePart(part, current)) return false;
    }
    return true;
  }

  function renderItem(item) {
    let view = views.get(item.id);
    if (view?.item && view.hasChanges === changeIDs.has(item.id) && sameItem(view.item, item)) {
      view.item = item;
      return view.article;
    }
    if (!view) {
      const article = bubble(item.role);
      view = { article, label: article.children[0], markdown: new Map(), details: new Map() };
      views.set(item.id, view);
    }
    view.item = item;
    view.hasChanges = changeIDs.has(item.id);
    if (item.role === "user") {
      if (view.edit) editButtons.delete(view.edit);
      view.edit = document.createElement("button");
      view.edit.type = "button";
      view.edit.className = "transcript-button edit-message";
      view.edit.textContent = text.editMessage;
      view.edit.title = text.editMessageDetail;
      view.edit.addEventListener("click", () => {
        if (view.edit.disabled || !selected) return;
        sessionAction = true;
        syncControls();
        send({ type: "editMessage", sessionID: selected, messageID: item.id });
      });
      editButtons.add(view.edit);
      view.article.replaceChildren(view.label, pre(item.text), copyButton(item.text), view.edit);
      syncControls();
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
    if (changeIDs.has(item.id)) {
      if (!view.changes) {
        const details = document.createElement("details");
        details.className = "activity";
        const label = document.createElement("summary");
        label.textContent = text.responseChanges;
        const list = document.createElement("div");
        details.append(label, list);
        details.addEventListener("toggle", () => {
          if (details.isConnected && details.open && !loadedChanges.has(item.id)) {
            send({ type: "responseChanges", sessionID: selected, messageID: item.id });
          }
        });
        view.changes = { details, list };
      }
      nodes.push(view.changes.details);
    }
    view.article.replaceChildren(view.label, ...nodes);
    return view.article;
  }

  function updateTranscript(items) {
    const top = messages.scrollTop;
    transcript = mergeSnapshot(transcript, items);
    for (const id of views.keys()) {
      if (!transcript.has(id)) {
        const article = views.get(id).article;
        if (article.parentNode === messages) messages.removeChild(article);
        views.delete(id);
        loadedChanges.delete(id);
      }
    }
    dirty.clear();
    let index = 0;
    for (const item of transcript.values()) {
      const article = renderItem(item);
      const current = messages.children[index];
      if (current !== article) messages.insertBefore(article, current ?? null);
      index++;
    }
    while (messages.children.length > index) messages.removeChild(messages.children[index]);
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
    inboxSupported = false;
    inbox.hidden = true;
    inbox.replaceChildren();
    dismissFileSuggestions();
    loadedChanges.clear();
    changeIDs.clear();
    reviewFiles = [];
    reviewLoaded = false;
    reviewLoading = false;
    reviewActionPending = false;
    reviewMenu.open = false;
    renderReviewFiles();
    turnChange = undefined;
    changingTurn = false;
    transcript.clear();
    views.clear();
    editButtons.clear();
    compacting = false;
    usageLine.hidden = true;
    usageLine.textContent = "";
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

  turnChangeButton.addEventListener("click", () => {
    if (!turnChange || turnChangeButton.disabled) return;
    changingTurn = true;
    syncControls();
    send({ type: "changeTurn", sessionID: selected, ...turnChange });
  });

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
  for (const [button, type] of [[forkButton, "fork"], [compactButton, "compact"], [exportButton, "exportMarkdown"],
    [archiveButton, "archive"]]) {
    button.addEventListener("click", () => {
      if (!selected || button.disabled) return;
      sessionAction = true;
      moreMenu.open = false;
      syncControls();
      send({ type, sessionID: selected });
    });
  }
  historySearch.addEventListener("input", () => {
    historyQuery = historySearch.value.trim().slice(0, 200);
    clearTimeout(historyTimer);
    historyTimer = setTimeout(searchHistory, 200);
  });
  const menus = [historyMenu, reviewMenu, moreMenu, agentMenu, contextMenu];
  for (const menu of menus) {
    menu.addEventListener("toggle", () => {
      if (menu.open) dismissFileSuggestions();
    });
  }
  attachActiveButton.addEventListener("click", () => {
    contextMenu.open = false;
    requestAttachment({ type: "attachActive", sessionID: selected });
  });
  attachFilesButton.addEventListener("click", () => {
    contextMenu.open = false;
    filePicker.click();
  });
  attachTerminalButton.addEventListener("click", () => {
    contextMenu.open = false;
    attachmentStatus.textContent = text.waitingTerminal;
    attachmentStatus.hidden = false;
    requestAttachment({ type: "terminalOutput", sessionID: selected });
  });
  filePicker.addEventListener("change", () => {
    for (const file of filePicker.files ?? []) encodeFile(file);
    filePicker.value = "";
  });
  input.addEventListener("input", updateFileSuggestions);
  input.addEventListener("click", updateFileSuggestions);
  function clearFileDrag() {
    form.classList.remove("drop-target");
  }

  function hasTransferType(transfer, type) {
    return Array.from(transfer?.types ?? []).includes(type);
  }

  function isFileDrag(transfer) {
    if (!transfer) return false;
    return hasTransferType(transfer, "Files") ||
      hasTransferType(transfer, "resourceurls") ||
      hasTransferType(transfer, "codefiles") ||
      hasTransferType(transfer, "text/uri-list") ||
      hasTransferType(transfer, "application/vnd.code.tree.explorer") ||
      Array.from(transfer.items ?? []).some(item => item.kind === "file");
  }

  function droppedFiles(transfer) {
    if (transfer?.files?.length) return Array.from(transfer.files);
    return Array.from(transfer?.items ?? [])
      .filter(item => item.kind === "file")
      .map(item => item.getAsFile?.())
      .filter(Boolean);
  }

  // Explorer URI drops into the webview are blocked upstream on VS Code 1.140+:
  // internal drags never reach cross-site webview iframes (microsoft/vscode#339036,
  // #339278). The fix (microsoft/vscode#344153) was still open on 2026-12-16.
  // Revisit this handler when it ships; until then the OpenCode Context tree view
  // (src/explorerDropView.ts) is the working Explorer drop path.
  function droppedUris(transfer) {
    const uris = [];
    const seen = new Set();
    const add = value => {
      if (typeof value !== "string") return;
      const trimmed = value.trim();
      if (!trimmed || !/^file:/i.test(trimmed) || seen.has(trimmed)) return;
      seen.add(trimmed);
      uris.push(trimmed);
    };
    try {
      const resources = transfer.getData?.("resourceurls");
      if (resources) {
        const parsed = JSON.parse(resources);
        if (Array.isArray(parsed)) parsed.forEach(add);
      }
    } catch {}
    try {
      const uriList = transfer.getData?.("text/uri-list");
      if (uriList) {
        for (const line of uriList.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith("#")) add(trimmed);
        }
      }
    } catch {}
    return uris;
  }

  function selectDropEffect(transfer) {
    const allowed = transfer.effectAllowed;
    if (!allowed || allowed === "all" || allowed === "uninitialized" || /copy/i.test(allowed)) {
      transfer.dropEffect = "copy";
    } else if (/move/i.test(allowed)) {
      transfer.dropEffect = "move";
    } else if (/link/i.test(allowed)) {
      transfer.dropEffect = "link";
    }
  }

  function acceptFileDrag(event) {
    const transfer = event.dataTransfer;
    if (!isFileDrag(transfer)) {
      clearFileDrag();
      return;
    }
    event.preventDefault();
    // VS Code also listens on window and may redirect the drag to the workbench.
    event.stopImmediatePropagation();
    selectDropEffect(transfer);
    form.classList.add("drop-target");
  }
  window.addEventListener("dragenter", acceptFileDrag, true);
  window.addEventListener("dragover", acceptFileDrag, true);
  window.addEventListener("dragleave", event => {
    if (!event.relatedTarget || !document.body.contains(event.relatedTarget)) clearFileDrag();
  }, true);
  window.addEventListener("dragend", clearFileDrag, true);
  window.addEventListener("drop", event => {
    clearFileDrag();
    const transfer = event.dataTransfer;
    if (!transfer) return;
    const files = droppedFiles(transfer);
    if (files.length) {
      event.preventDefault();
      event.stopPropagation();
      for (const file of files) encodeFile(file);
      return;
    }
    const uris = droppedUris(transfer);
    if (uris.length) {
      event.preventDefault();
      event.stopPropagation();
      for (const uri of uris) requestAttachment({ type: "attachDroppedUris", sessionID: selected, uris: [uri] });
    } else if (isFileDrag(transfer)) {
      event.preventDefault();
      event.stopPropagation();
      error.textContent = text.droppedFileReadFailed;
    }
  }, true);
  models.addEventListener("change", () => {
    if (!models.value || models.value === selectedModel) {
      models.value = selectedModel;
      return;
    }
    changingModel = true;
    syncControls();
    send({ type: "model", modelKey: models.value, sessionID: selected });
  });
  function submitMessage(delivery) {
    if (input.value.trim() && !submit.disabled) {
      sending = true;
      followLatest = true;
      updateScroll(0);
      syncControls();
      send({ type: "send", sessionID: selected, text: input.value, attachmentIDs: Array.from(attachments.keys()),
        ...(delivery ? { delivery } : {}) });
    }
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    submitMessage(running() ? "queue" : undefined);
  });
  steer.addEventListener("click", () => { if (running() && !steer.disabled) submitMessage("steer"); });
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.repeat) return;
    const menu = menus.find(item => item.open);
    if (menu) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector("summary")?.focus();
    } else if (!fileSuggestions.hidden) {
      event.preventDefault();
      dismissFileSuggestions();
      input.focus();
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
      if ((message.query ?? "") !== historyQuery) {
        // A plain refresh while filtering: rerun the active search instead of showing unfiltered results.
        if (message.query === undefined && historyTimer === undefined) searchHistory();
        return;
      }
      sessionList = message.sessions;
      renderHistory();
      historyNote.hidden = !message.truncated;
    } else if (message.type === "usage") {
      if (message.sessionID !== selected) return;
      compacting = message.compacting;
      usageLine.textContent = formatUsage(message);
      usageLine.hidden = !usageLine.textContent;
      syncControls();
    } else if (message.type === "draft") {
      if (message.sessionID !== selected) return;
      input.value = message.text;
      input.selectionStart = input.selectionEnd = message.text.length;
      input.focus();
    } else if (message.type === "sessionActionFinished") {
      sessionAction = false;
      syncControls();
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
      if (!message.preserveAttachments) {
        attachments.clear();
        pendingAttachments = 0;
        attachmentStatus.hidden = true;
        renderAttachments();
      }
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
      changeIDs = new Set(message.changeIDs);
      turnChange = message.turnChange;
      reviewFiles = [];
      reviewLoaded = false;
      reviewLoading = false;
      renderReviewFiles();
      updateTranscript(message.messages);
      syncControls();
      if (reviewMenu.open) {
        reviewLoading = true;
        renderReviewFiles();
        send({ type: "loadReview", sessionID: selected });
      }
    } else if (message.type === "conversationChanges" && message.sessionID === selected) {
      reviewFiles = message.files;
      reviewLoaded = true;
      reviewLoading = false;
      renderReviewFiles();
      syncControls();
    } else if (message.type === "reviewActionFinished" && message.sessionID === selected) {
      reviewActionPending = false;
      syncControls();
    } else if (message.type === "turnChangeFinished" && message.sessionID === selected) {
      changingTurn = false;
      syncControls();
    } else if (message.type === "responseChanges" && message.sessionID === selected && changeIDs.has(message.messageID)) {
      const list = views.get(message.messageID)?.changes?.list;
      if (!list) return;
      loadedChanges.add(message.messageID);
      list.replaceChildren();
      if (!message.files.length) list.textContent = text.noResponseChanges;
      for (const file of message.files) {
        const row = document.createElement(file.textDiff ? "button" : "div");
        row.textContent = `${file.path} (+${file.additions} / −${file.deletions})`;
        row.className = "menu-item";
        if (file.textDiff) {
          row.type = "button";
          row.addEventListener("click", () => send({ type: "openChange", sessionID: selected, messageID: message.messageID, path: file.path }));
        }
        list.append(row);
      }
    } else if (message.type === "activity" && message.sessionID === selected) {
      updateActivity(message);
    } else if (message.type === "execution" && message.sessionID === selected) {
      execution = message.execution;
      stopping = message.stopping;
      canStop = message.canStop;
      showExecution();
    } else if (message.type === "inbox" && message.sessionID === selected) {
      inboxSupported = message.supported;
      inbox.replaceChildren();
      inbox.hidden = message.items.length === 0;
      for (const item of message.items) {
        const row = document.createElement("div");
        row.className = "inbox-row";
        const label = document.createElement("span");
        label.textContent = `${item.delivery === "steer" ? text.steer : text.queue}: ${item.text}`;
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "transcript-button";
        cancel.textContent = text.cancelQueued;
        cancel.addEventListener("click", () => {
          send({ type: "cancelInbox", sessionID: selected, inboxID: item.id });
        });
        row.append(label, cancel);
        inbox.append(row);
      }
      syncControls();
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
        if (!message.retry && input.value.trim() === message.text) {
          input.value = "";
          dismissFileSuggestions();
        }
        if (!message.retry) {
          attachments.clear();
          renderAttachments();
        }
      }
      syncControls();
    } else if (message.type === "fileSuggestions" && fileMention?.query === message.query && !menus.some(menu => menu.open)) {
      fileSuggestions.replaceChildren();
      if (!message.paths.length) {
        const empty = document.createElement("div");
        empty.className = "menu-empty";
        empty.textContent = text.noFilesFound;
        fileSuggestions.append(empty);
      } else {
        for (const path of message.paths) {
          const option = document.createElement("button");
          option.type = "button";
          option.className = "menu-item";
          option.textContent = path;
          option.addEventListener("click", () => chooseWorkspaceFile(path));
          fileSuggestions.append(option);
        }
      }
      fileSuggestions.hidden = false;
    } else if (message.type === "commandSuggestions" && commandQuery === message.query && !menus.some(menu => menu.open)) {
      fileSuggestions.replaceChildren();
      if (!message.commands.length) {
        const empty = document.createElement("div");
        empty.className = "menu-empty";
        empty.textContent = text.noCommands;
        fileSuggestions.append(empty);
      }
      for (const command of message.commands) {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "menu-item";
        option.textContent = `/${command.name}`;
        if (command.description) {
          const description = document.createElement("small");
          description.textContent = command.description;
          option.append(description);
        }
        option.addEventListener("click", () => {
          input.setRangeText(`/${command.name} `, 0, input.selectionStart, "end");
          dismissFileSuggestions();
          input.focus();
        });
        fileSuggestions.append(option);
      }
      fileSuggestions.hidden = false;
    } else if (message.type === "attachmentAdded") {
      attachments.set(message.id, message.label);
      if (message.source !== "explorer") {
        pendingAttachments = Math.max(0, pendingAttachments - 1);
        attachmentStatus.hidden = true;
      }
      renderAttachments();
      syncControls();
    } else if (message.type === "attachmentRemoved") {
      attachments.delete(message.id);
      renderAttachments();
      syncControls();
    } else if (message.type === "attachmentsCleared") {
      attachments.clear();
      renderAttachments();
      syncControls();
    } else if (message.type === "attachmentFailed") {
      pendingAttachments = Math.max(0, pendingAttachments - 1);
      attachmentStatus.hidden = true;
      syncControls();
    } else if (message.type === "terminalCaptureStarted") {
      attachmentStatus.textContent = text.waitingTerminal;
      attachmentStatus.hidden = false;
    } else if (message.type === "sendFailed") {
      sending = false;
      syncControls();
    } else if (message.type === "status") {
      status.textContent = message.message;
    } else if (message.type === "copied") {
      copyStatus.textContent = text.copied;
    } else if (message.type === "error") {
      reviewLoading = false;
      renderReviewFiles();
      error.textContent = message.message;
    }
  });
  updateEmptyState();
  syncControls();
  vscode.postMessage({ type: "ready", sessionID: vscode.getState()?.sessionID });
}());
