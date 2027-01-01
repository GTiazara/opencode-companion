(function () {
  const vscode = acquireVsCodeApi();
  const text = globalThis.chatL10n;
  const models = document.getElementById("models");
  const historyMenu = document.getElementById("history-menu");
  const historyButton = document.getElementById("history-button");
  const historyList = document.getElementById("history-list");
  const historyDeleteIcon = document.getElementById("history-delete-icon");
  const historyDeleteButtons = [];
  const historyRestoreButtons = [];
  const historyArchivedToggle = document.getElementById("history-archived-toggle");
  const historyMore = document.getElementById("history-more");
  const agentMenu = document.getElementById("agent-menu");
  const agentPicker = document.getElementById("agent-picker");
  const agentName = document.getElementById("agent-name");
  const agentList = document.getElementById("agent-list");
  const agentModes = new Map(["build", "plan"].map(mode => [mode, document.getElementById(`mode-${mode}`)]));
  const conversationTitle = document.getElementById("conversation-title");
  const messages = document.getElementById("messages");
  const permissions = document.getElementById("permissions");
  const forms = document.getElementById("forms");
  const pendingFormIDs = new Set();
  let formRenderID = 0;
  const status = document.getElementById("status");
  const serviceToggle = document.getElementById("service-toggle");
  const serviceNotice = document.getElementById("service-notice");
  const serviceError = document.getElementById("service-error");
  const serviceErrorText = document.getElementById("service-error-text");
  const serviceInstall = document.getElementById("service-install");
  const serviceDiagnostics = document.getElementById("service-diagnostics");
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
  const quickReview = document.getElementById("quick-review");
  const quickReviewToggleButton = document.getElementById("quick-review-toggle");
  const quickReviewSummary = document.getElementById("quick-review-summary");
  const quickReviewTotals = document.getElementById("quick-review-totals");
  const quickReviewList = document.getElementById("quick-review-files");
  const quickReviewKeepButton = document.getElementById("quick-review-keep");
  const quickReviewOpenButton = document.getElementById("quick-review-open");
  const reviewButtons = new Set();
  const reviewEditButtons = new Set();
  const quickReviewButtons = new Set();
  const quickReviewEditButtons = new Set();
  const expandedReviewFolders = new Set();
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
  let serviceState = "stopped";
  let serviceAction = "start";
  let serviceReason = "";
  let serviceFailure = "";
  let serviceHelp = [];
  let serviceNoticeText = "";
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
  let historyArchived = false;
  let selectedArchived = false;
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
  let reviewError = "";
  let reviewActionPending = false;
  let quickReviewExpanded = true;
  const loadedChanges = new Set();
  let followLatest = true;

  function updateScroll(top) {
    jump.hidden = followLatest || messages.hidden;
    messages.scrollTop = followLatest ? messages.scrollHeight : top;
  }
  reviewButton.addEventListener("click", event => {
    if (!selected || isBusy()) event.preventDefault();
  });
  function requestReview(background) {
    if (!selected || reviewLoading || reviewLoaded) return;
    reviewLoading = true;
    reviewError = "";
    renderReviewFiles();
    renderQuickReview();
    syncControls();
    send({ type: "loadReview", sessionID: selected, ...(background ? { background: true } : {}) });
  }
  let automaticReview = document.body?.dataset?.reviewBehavior !== "on-demand";
  reviewMenu.addEventListener("toggle", () => {
    if (!reviewMenu.open || !selected || reviewLoading || reviewLoaded) return;
    requestReview(false);
  });
  openReviewAllButton.addEventListener("click", () => {
    if (!selected || openReviewAllButton.disabled) return;
    reviewMenu.open = false;
    send({ type: "openReview", sessionID: selected });
  });
  quickReviewToggleButton.addEventListener("click", () => {
    quickReviewExpanded = !quickReviewExpanded;
    renderQuickReview();
  });
  quickReviewKeepButton.addEventListener("click", () => {
    if (!selected || quickReviewKeepButton.disabled || reviewActionPending) return;
    reviewActionPending = true;
    syncControls();
    send({ type: "reviewAll", sessionID: selected, reviewed: true });
  });
  quickReviewOpenButton.addEventListener("click", () => {
    if (!selected || quickReviewOpenButton.disabled || reviewActionPending) return;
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

  function syncHistoryMode() {
    historyArchivedToggle.textContent = historyArchived ? text.showRecent : text.showArchived;
    historyArchivedToggle.setAttribute("aria-pressed", String(historyArchived));
  }

  function updateArchiveLabel() {
    archiveButton.textContent = selectedArchived ? text.unarchive : text.archive;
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
    for (const button of historyRestoreButtons) button.disabled = busy;
    historyArchivedToggle.disabled = busy;
    historyMore.disabled = busy;
    renameButton.disabled = busy || !selected;
    const changeLocked = busy || !selected || running() || stopping || compacting;
    forkButton.disabled = changeLocked;
    compactButton.disabled = changeLocked;
    archiveButton.disabled = changeLocked;
    exportButton.disabled = busy || !selected;
    reviewButton.setAttribute("aria-disabled", String(busy || !selected));
    reviewButton.tabIndex = busy || !selected ? -1 : 0;
    openReviewAllButton.disabled = busy || reviewActionPending || !reviewFiles.some(file => file.textDiff && file.complete);
    quickReviewKeepButton.disabled = busy || reviewActionPending || !selected || !reviewFiles.length ||
      reviewFiles.every(file => file.reviewed && file.blocks.every(block => block.reviewed));
    quickReviewOpenButton.disabled = busy || reviewActionPending || !reviewFiles.some(file => file.textDiff && file.complete);
    for (const button of reviewButtons) button.disabled = busy || reviewActionPending;
    for (const button of quickReviewButtons) button.disabled = busy || reviewActionPending;
    for (const button of quickReviewEditButtons) button.disabled = changeLocked || reviewActionPending;
    for (const button of reviewEditButtons) button.disabled = changeLocked || reviewActionPending;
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
    historyRestoreButtons.length = 0;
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
      row.append(option);
      if (historyArchived) {
        const archivedBadge = document.createElement("span");
        archivedBadge.className = "history-archived";
        archivedBadge.textContent = text.archived;
        archivedBadge.setAttribute("title", text.archived);
        archivedBadge.setAttribute("aria-label", text.archived);
        row.append(archivedBadge);
      }
      if (session.attention) {
        const badge = document.createElement("span");
        badge.className = "history-attention";
        badge.textContent = text.attentionRequired;
        badge.setAttribute("title", text.attentionRequired);
        badge.setAttribute("aria-label", text.attentionRequired);
        row.append(badge);
      }
      if (historyArchived) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "icon-button history-restore";
        restore.textContent = "↺";
        restore.disabled = isBusy();
        restore.title = text.unarchiveFromHistory.replace("{0}", () => session.title);
        restore.setAttribute("aria-label", restore.title);
        restore.addEventListener("click", () => {
          if (isBusy()) return;
          sessionAction = true;
          syncControls();
          send({ type: "unarchive", sessionID: session.id });
        });
        historyRestoreButtons.push(restore);
        row.append(restore);
      }
      row.append(remove);
      historyList.append(row);
    }
    historyList.append(historyNote);
    const current = sessionList.find(session => session.id === selected);
    if (current || !selected) conversationTitle.textContent = current?.title ?? text.newConversation;
  }

  function reviewAction(label, description, message) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "transcript-button";
    button.textContent = label;
    button.title = description.replace("{0}", () => message.path);
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => {
      if (!selected || button.disabled || reviewActionPending) return;
      reviewActionPending = true;
      syncControls();
      send({ ...message, sessionID: selected });
    });
    if (message.type === "reviewDecision") reviewButtons.add(button);
    else reviewEditButtons.add(button);
    return button;
  }

  function ignoredBadge() {
    const badge = document.createElement("span");
    badge.className = "ignored-badge";
    badge.textContent = text.ignoredByGit;
    return badge;
  }

  function renderReviewFiles(failure) {
    reviewFilesContainer.replaceChildren();
    reviewButtons.clear();
    reviewEditButtons.clear();
    if (failure || reviewLoading || !reviewFiles.length) {
      const empty = document.createElement("div");
      empty.className = "menu-empty";
      empty.textContent = failure || (reviewLoading ? text.loadingChanges : text.noConversationChanges);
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
    const appendTree = (folder, container, prefix) => {
      for (const [name, child] of [...folder.folders].sort(([left], [right]) => left.localeCompare(right))) {
        const details = document.createElement("details");
        details.className = "review-folder";
        const path = `${prefix}${name}/`;
        details.open = expandedReviewFolders.has(path);
        details.addEventListener("toggle", () => {
          if (!details.isConnected) return;
          if (details.open) expandedReviewFolders.add(path);
          else expandedReviewFolders.delete(path);
        });
        const summary = document.createElement("summary");
        summary.textContent = name;
        const nested = document.createElement("div");
        nested.className = "review-children";
        details.append(summary, nested);
        appendTree(child, nested, path);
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
        if (file.ignored) open.append(ignoredBadge());
        open.title = file.path;
        open.setAttribute("aria-label", `${file.path}: ${text.openFileDiff}`);
        open.disabled = !file.textDiff || !file.complete;
        open.addEventListener("click", () => {
          if (!selected || open.disabled) return;
          reviewMenu.open = false;
          send({ type: "openReviewFile", sessionID: selected, path: file.path });
        });
        if (!open.disabled) reviewButtons.add(open);
        const info = document.createElement("small");
        info.textContent = `${text[file.status]} · ${!file.textDiff ? text.noTextDiff
          : file.complete ? text.openFileDiff : text.incompleteDiff}`;
        row.append(open, info, reviewAction(file.reviewed ? text.reviewed : text.keep,
          file.reviewed ? text.markFileUnreviewed : text.markFileReviewed,
          { type: "reviewDecision", path: file.path, target: "file", id: file.path, reviewed: !file.reviewed }));
        if (file.restoreAvailable) {
          row.append(reviewAction(text.restoreFileChanges, text.restoreFileChangesFor,
            { type: "restoreReviewFile", path: file.path }));
        } else if (!open.disabled && file.undoable !== false) {
          row.append(reviewAction(text.undoFileChanges, text.undoFileChangesFor,
            { type: "undoReviewFile", path: file.path }));
        }
        for (const block of file.blocks) {
          const blockRow = document.createElement("div");
          blockRow.className = "review-block";
          const blockSummary = document.createElement("small");
          blockSummary.textContent = text.blockSummary.replace("{0}", integers.format(block.line))
            .replace("{1}", integers.format(block.additions)).replace("{2}", integers.format(block.deletions));
          blockRow.append(blockSummary, reviewAction(block.reviewed ? text.reviewed : text.keep,
            (block.reviewed ? text.markBlockUnreviewed : text.markBlockReviewed).replace("{1}", blockSummary.textContent),
            { type: "reviewDecision", path: file.path, target: "block", id: block.id, reviewed: !block.reviewed }));
          if (!file.restoreAvailable && file.undoable !== false) {
            blockRow.append(reviewAction(text.undoBlockChanges, text.undoBlockChangesFor.replace("{1}", blockSummary.textContent),
              { type: "undoReviewBlock", path: file.path, blockID: block.id }));
          }
          row.append(blockRow);
        }
        container.append(row);
      }
    };
    appendTree(root, reviewFilesContainer, "");
    syncControls();
  }

  function renderQuickReview() {
    quickReviewList.replaceChildren();
    quickReviewButtons.clear();
    quickReviewEditButtons.clear();
    const visible = Boolean(selected && reviewLoaded && !reviewError && reviewFiles.length);
    quickReview.hidden = !visible;
    if (!visible) {
      syncControls();
      return;
    }
    quickReviewToggleButton.setAttribute("aria-expanded", String(quickReviewExpanded));
    const toggleLabel = quickReviewExpanded ? text.quickReviewCollapse : text.quickReviewExpand;
    quickReviewToggleButton.title = toggleLabel;
    quickReviewToggleButton.setAttribute("aria-label", toggleLabel);
    quickReviewList.hidden = !quickReviewExpanded;
    let additions = 0;
    let deletions = 0;
    for (const file of reviewFiles) {
      additions += file.additions;
      deletions += file.deletions;
    }
    quickReviewSummary.textContent = reviewFiles.length === 1 ? text.quickReviewOne
      : text.quickReviewMany.replace("{0}", () => integers.format(reviewFiles.length));
    quickReviewTotals.replaceChildren();
    const totalAdditions = document.createElement("span");
    totalAdditions.className = "quick-review-additions";
    totalAdditions.textContent = `+${integers.format(additions)}`;
    const totalDeletions = document.createElement("span");
    totalDeletions.className = "quick-review-deletions";
    totalDeletions.textContent = `−${integers.format(deletions)}`;
    quickReviewTotals.append(totalAdditions, totalDeletions);
    const allReviewed = reviewFiles.every(file => file.reviewed && file.blocks.every(block => block.reviewed));
    quickReviewKeepButton.textContent = allReviewed ? text.quickReviewAllReviewed : text.quickReviewKeepAll;
    quickReviewOpenButton.textContent = text.quickReviewOpen;
    if (quickReviewExpanded) {
      for (const file of reviewFiles) {
        const row = document.createElement("div");
        row.className = "quick-review-file";
        row.setAttribute("role", "listitem");
        const canOpen = Boolean(file.textDiff && file.complete);
        const open = document.createElement(canOpen ? "button" : "div");
        if (canOpen) open.type = "button";
        open.className = "quick-review-file-main";
        const unavailableDetail = !file.textDiff ? text.noTextDiff : text.incompleteDiff;
        open.title = canOpen ? file.path : `${file.path} — ${unavailableDetail}`;
        open.setAttribute("aria-label",
          `${file.path}: ${canOpen ? text.openFileDiff : unavailableDetail} (+${integers.format(file.additions)} / −${integers.format(file.deletions)})`);
        const badge = document.createElement("span");
        badge.className = `quick-review-status quick-review-${file.status}`;
        badge.textContent = text[file.status].slice(0, 1);
        badge.title = text[file.status];
        badge.setAttribute("aria-hidden", "true");
        const normalized = file.path.replace(/\\/g, "/");
        const segments = normalized.split("/").filter(Boolean);
        const name = document.createElement("span");
        name.className = "quick-review-name";
        name.textContent = segments.at(-1) || file.path;
        open.append(badge, name);
        if (file.ignored) open.append(ignoredBadge());
        if (segments.length > 1) {
          const directory = document.createElement("span");
          directory.className = "quick-review-dir";
          directory.textContent = segments.slice(0, -1).join("/");
          open.append(directory);
        }
        const counts = document.createElement("span");
        counts.className = "quick-review-counts";
        const added = document.createElement("span");
        added.className = "quick-review-additions";
        added.textContent = `+${integers.format(file.additions)}`;
        const removed = document.createElement("span");
        removed.className = "quick-review-deletions";
        removed.textContent = `−${integers.format(file.deletions)}`;
        counts.append(added, removed);
        open.append(counts);
        if (canOpen) {
          open.addEventListener("click", () => {
            if (!selected || open.disabled) return;
            send({ type: "openReviewFile", sessionID: selected, path: file.path });
          });
          quickReviewButtons.add(open);
        }
        const reviewedButton = document.createElement("button");
        reviewedButton.type = "button";
        reviewedButton.className = "quick-review-check";
        reviewedButton.setAttribute("aria-pressed", String(file.reviewed));
        if (file.reviewed) reviewedButton.classList.add("reviewed");
        const reviewedLabel = (file.reviewed ? text.markFileUnreviewed : text.markFileReviewed)
          .replace("{0}", () => file.path);
        reviewedButton.title = reviewedLabel;
        reviewedButton.setAttribute("aria-label", reviewedLabel);
        reviewedButton.textContent = file.reviewed ? "✓" : "○";
        reviewedButton.addEventListener("click", () => {
          if (!selected || reviewedButton.disabled || reviewActionPending) return;
          reviewActionPending = true;
          syncControls();
          send({ type: "reviewDecision", sessionID: selected, path: file.path, target: "file",
            id: file.path, reviewed: !file.reviewed });
        });
        quickReviewButtons.add(reviewedButton);
        row.append(open);
        if (file.restoreAvailable || (canOpen && file.undoable !== false)) {
          const editMessage = file.restoreAvailable
            ? { type: "restoreReviewFile", path: file.path }
            : { type: "undoReviewFile", path: file.path };
          const editLabel = file.restoreAvailable
            ? text.restoreFileChangesFor.replace("{0}", () => file.path)
            : text.undoFileChangesFor.replace("{0}", () => file.path);
          const editButton = document.createElement("button");
          editButton.type = "button";
          editButton.className = "quick-review-edit";
          editButton.textContent = file.restoreAvailable ? "↺" : "↶";
          editButton.title = editLabel;
          editButton.setAttribute("aria-label", editLabel);
          editButton.addEventListener("click", () => {
            if (!selected || editButton.disabled || reviewActionPending) return;
            reviewActionPending = true;
            syncControls();
            send({ ...editMessage, sessionID: selected });
          });
          quickReviewEditButtons.add(editButton);
          row.append(editButton);
        }
        row.append(reviewedButton);
        quickReviewList.append(row);
      }
    }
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
      models.add(new Option(`${model.providerID} / ${model.name}${model.variant ? ` (${model.variant})` : ""}`, model.key));
    }
    models.value = selectedModel;
    syncControls();
  }

  function renderService() {
    const busy = serviceState === "starting" || serviceState === "stopping";
    const disabled = busy || serviceState === "unmanaged";
    const label = serviceState === "starting" ? text.serviceStarting
      : serviceState === "stopping" ? text.serviceStopping
        : serviceState === "unmanaged" ? text.serviceUnmanaged
          : serviceState === "connected" || serviceAction === "stop" ? text.serviceStop : text.serviceStart;
    serviceToggle.setAttribute("data-state", serviceState);
    serviceToggle.setAttribute("aria-label", label);
    serviceToggle.setAttribute("title", label);
    serviceToggle.setAttribute("aria-disabled", String(disabled));
    serviceToggle.setAttribute("aria-busy", String(busy));
    serviceToggle.disabled = disabled;
    const notices = [serviceReason, serviceNoticeText].filter(Boolean);
    serviceNotice.textContent = notices.join(" ");
    serviceNotice.hidden = notices.length === 0;
    serviceErrorText.textContent = serviceFailure;
    serviceError.hidden = !serviceFailure;
    serviceInstall.hidden = !serviceHelp.includes("install");
    serviceDiagnostics.hidden = !serviceHelp.includes("diagnostics");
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

  function snapshotForms() {
    const snapshots = new Map();
    for (const card of forms.querySelectorAll(".agent-question")) {
      const formID = card.dataset.formId;
      if (!formID) continue;
      const values = new Map();
      for (const group of card.querySelectorAll(".agent-question-field")) {
        const key = group.dataset.key;
        const type = group.dataset.type;
        if (!key || !type) continue;
        const checkboxes = [...group.querySelectorAll('input[type="checkbox"][data-key]')];
        const select = group.querySelector("select[data-key]");
        const input = group.querySelector('input[data-key]:not([type="checkbox"])');
        const custom = group.querySelector("[data-custom-for]");
        if (type === "multiselect") {
          values.set(key, {
            selected: checkboxes.filter(item => item.checked).map(item => item.value),
            custom: custom?.value ?? ""
          });
        } else if (type === "boolean") {
          values.set(key, checkboxes[0]?.checked ?? false);
        } else if (type === "string" && select) {
          values.set(key, { value: select.value, custom: custom?.value ?? "" });
        } else if (input) {
          values.set(key, input.value);
        }
      }
      snapshots.set(formID, values);
    }
    return snapshots;
  }

  function setCardPending(card, pending) {
    if (pending) {
      card.classList.add("agent-question-pending");
      card.setAttribute("aria-busy", "true");
    } else {
      card.classList.remove("agent-question-pending");
      card.removeAttribute("aria-busy");
    }
    for (const button of card.querySelectorAll(".agent-question-actions button")) button.disabled = pending;
  }

  function clearPendingForms() {
    pendingFormIDs.clear();
    for (const card of forms.querySelectorAll(".agent-question")) setCardPending(card, false);
  }

  function renderForms(message) {
    if (message.sessionID !== selected) return;
    const snapshots = snapshotForms();
    forms.replaceChildren();
    for (const formID of [...pendingFormIDs]) {
      if (!message.forms.some(item => item.id === formID)) pendingFormIDs.delete(formID);
    }
    for (const item of message.forms) {
      const snapshot = snapshots.get(item.id);
      const card = document.createElement("form");
      card.className = "agent-question";
      card.dataset.formId = item.id;
      card.noValidate = false;
      const heading = document.createElement("strong");
      heading.textContent = item.title;
      card.append(heading);
      const prefix = `agent-question-${++formRenderID}`;
      const groups = new Map();
      item.fields.forEach((field, index) => {
        if (field.hidden) return;
        const group = document.createElement("div");
        group.className = "agent-question-field";
        group.dataset.key = field.key;
        group.dataset.type = field.type;
        group._conditions = field.when ?? [];
        const controlID = `${prefix}-${index}`;
        const labelID = `${controlID}-label`;
        const descriptionID = `${controlID}-description`;
        const previous = snapshot?.get(field.key);
        if (field.type === "multiselect") {
          group.setAttribute("role", "group");
          group.setAttribute("aria-labelledby", labelID);
          if (field.description) group.setAttribute("aria-describedby", descriptionID);
        }
        if (field.type === "external") {
          const description = document.createElement("p");
          description.textContent = [field.title, field.description].filter(Boolean).join(" — ");
          group.append(description);
          const link = document.createElement("button");
          link.type = "button";
          link.className = "agent-question-link";
          link.textContent = field.url;
          link.addEventListener("click", () => send({ type: "openLink", url: field.url }));
          group.append(link);
        } else {
          const label = document.createElement(field.type === "multiselect" ? "div" : "label");
          label.className = "agent-question-label";
          if (field.type === "multiselect") label.setAttribute("id", labelID);
          else label.setAttribute("for", controlID);
          label.textContent = field.title || field.key;
          if (field.required) {
            const required = document.createElement("span");
            required.className = "required-mark";
            required.textContent = ` (${text.required})`;
            label.append(required);
          }
          group.append(label);
          if (field.description) {
            const description = document.createElement("div");
            description.className = "agent-question-description";
            description.setAttribute("id", descriptionID);
            description.textContent = field.description;
            group.append(description);
          }
          if (field.type === "multiselect") {
            const selected = Array.isArray(previous?.selected) ? previous.selected
              : Array.isArray(field.default) ? field.default : [];
            for (const option of field.options ?? []) {
              const choice = document.createElement("label");
              choice.className = "agent-question-choice";
              const input = document.createElement("input");
              input.type = "checkbox";
              input.value = option.value;
              input.dataset.key = field.key;
              if (selected.includes(option.value)) input.checked = true;
              choice.append(input, document.createTextNode(option.label));
              group.append(choice);
            }
            if (field.custom) {
              const customInput = document.createElement("input");
              customInput.type = "text";
              customInput.dataset.customFor = field.key;
              customInput.placeholder = text.customAnswer;
              customInput.setAttribute("aria-label", `${field.title || field.key} — ${text.customAnswer}`);
              customInput.value = typeof previous?.custom === "string" ? previous.custom : "";
              group.append(customInput);
            }
          } else if (field.type === "boolean") {
            const input = document.createElement("input");
            input.type = "checkbox";
            input.id = controlID;
            input.dataset.key = field.key;
            input.checked = typeof previous === "boolean" ? previous : field.default === true;
            if (field.description) input.setAttribute("aria-describedby", descriptionID);
            group.append(input);
          } else if (field.type === "string" && field.options?.length) {
            const select = document.createElement("select");
            select.id = controlID;
            select.dataset.key = field.key;
            select.required = Boolean(field.required);
            if (field.description) select.setAttribute("aria-describedby", descriptionID);
            const blank = document.createElement("option");
            blank.value = "";
            blank.textContent = "";
            select.append(blank);
            for (const option of field.options) {
              const choice = document.createElement("option");
              choice.value = option.value;
              choice.textContent = option.label;
              choice.title = option.description ?? "";
              select.append(choice);
            }
            if (field.custom) {
              const custom = document.createElement("option");
              custom.value = "__custom__";
              custom.textContent = text.customAnswer;
              select.append(custom);
              const customInput = document.createElement("input");
              customInput.type = "text";
              customInput.id = `${controlID}-custom`;
              customInput.dataset.customFor = field.key;
              customInput.placeholder = field.placeholder ?? "";
              customInput.setAttribute("aria-label", `${field.title || field.key} — ${text.customAnswer}`);
              customInput.value = typeof previous?.custom === "string" ? previous.custom : "";
              group.append(select, customInput);
              const syncCustom = () => {
                const isCustom = select.value === "__custom__";
                customInput.hidden = !isCustom;
                customInput.required = isCustom && Boolean(field.required);
              };
              select.addEventListener("change", syncCustom);
              if (previous?.value !== undefined) {
                select.value = String(previous.value);
                if (select.value !== String(previous.value)) select.value = "";
              } else if (field.default !== undefined) select.value = String(field.default);
              syncCustom();
            } else {
              group.append(select);
              if (previous?.value !== undefined) {
                select.value = String(previous.value);
                if (select.value !== String(previous.value)) select.value = "";
              } else if (field.default !== undefined) select.value = String(field.default);
            }
          } else {
            const input = document.createElement("input");
            input.type = field.type === "number" || field.type === "integer" ? "number"
              : field.format === "email" ? "email" : field.format === "uri" ? "url"
                : field.format === "date" ? "date" : field.format === "date-time" ? "datetime-local" : "text";
            input.id = controlID;
            input.dataset.key = field.key;
            input.required = Boolean(field.required);
            input.placeholder = field.placeholder ?? "";
            if (field.description) input.setAttribute("aria-describedby", descriptionID);
            input.value = previous !== undefined ? String(previous)
              : field.default !== undefined ? String(field.default) : "";
            if (field.minimum !== undefined) input.min = String(field.minimum);
            if (field.maximum !== undefined) input.max = String(field.maximum);
            if (field.type === "integer") input.step = "1";
            if (field.minLength !== undefined) input.minLength = field.minLength;
            if (field.maxLength !== undefined) input.maxLength = field.maxLength;
            if (field.pattern) input.pattern = field.pattern;
            group.append(input);
          }
        }
        groups.set(field.key, group);
        card.append(group);
      });
      const updateConditions = () => {
        const values = {};
        for (const field of item.fields) {
          if (field.type === "external") continue;
          const group = groups.get(field.key);
          if (field.hidden || !group) {
            if (field.default !== undefined) values[field.key] = field.default;
            else if (field.type === "boolean") values[field.key] = false;
            else if (field.type === "multiselect") values[field.key] = [];
            continue;
          }
          if (field.type === "multiselect") {
            const selected = [...group.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
            const custom = group.querySelector("[data-custom-for]");
            const customValue = custom?.value.trim();
            if (customValue && !selected.includes(customValue)) selected.push(customValue);
            values[field.key] = selected;
          } else if (field.type === "boolean") {
            values[field.key] = group.querySelector('input[type="checkbox"]')?.checked ?? false;
          } else if (field.type === "string" && field.options?.length) {
            const select = group.querySelector("select");
            const custom = group.querySelector("[data-custom-for]");
            values[field.key] = select?.value === "__custom__" ? (custom?.value ?? "") : (select?.value ?? "");
          } else {
            const control = group.querySelector("input, select");
            if (!control) continue;
            if (field.type === "number" || field.type === "integer") {
              values[field.key] = control.value === "" ? undefined : Number(control.value);
            } else values[field.key] = control.value;
          }
        }
        for (const group of groups.values()) {
          const hidden = !group._conditions.every(condition => {
            const actual = values[condition.key];
            const matches = Array.isArray(actual) ? actual.includes(condition.value) : actual === condition.value;
            return condition.op === "eq" ? matches : !matches;
          });
          group.hidden = hidden;
          for (const control of group.querySelectorAll("input, select")) {
            control.disabled = hidden;
            if (hidden || group.dataset.type === "multiselect") control.setCustomValidity?.("");
          }
        }
      };
      card.addEventListener("input", updateConditions);
      card.addEventListener("change", updateConditions);
      updateConditions();
      const actions = document.createElement("div");
      actions.className = "agent-question-actions";
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.textContent = text.submitAnswers;
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "agent-question-cancel";
      cancel.textContent = text.cancelQuestion;
      cancel.addEventListener("click", () => {
        if (pendingFormIDs.has(item.id)) return;
        pendingFormIDs.add(item.id);
        setCardPending(card, true);
        send({ type: "formCancel", sessionID: message.sessionID, formID: item.id });
      });
      actions.append(submit, cancel);
      card.append(actions);
      card.addEventListener("submit", event => {
        event.preventDefault();
        if (pendingFormIDs.has(item.id)) return;
        for (const field of item.fields.filter(candidate => candidate.type === "multiselect")) {
          const group = groups.get(field.key);
          if (!group || group.hidden) continue;
          for (const control of group.querySelectorAll("input")) control.setCustomValidity("");
          const selected = [...group.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
          const customInput = group.querySelector("[data-custom-for]");
          const customValue = customInput?.value.trim() ?? "";
          const count = selected.length + (customValue && !selected.includes(customValue) ? 1 : 0);
          const minimum = field.required ? Math.max(field.minItems ?? 0, 1) : (field.minItems ?? 0);
          let message = "";
          if (count < minimum) message = minimum > 1
            ? text.selectAtLeast.replace("{0}", () => String(minimum)) : text.required;
          else if (field.maxItems !== undefined && count > field.maxItems) message =
            text.selectAtMost.replace("{0}", () => String(field.maxItems));
          if (message) {
            const target = group.querySelector('input[type="checkbox"]') ?? customInput;
            target?.setCustomValidity(message);
          }
        }
        for (const field of item.fields.filter(candidate => candidate.type === "string" && candidate.options?.length && candidate.custom)) {
          const group = groups.get(field.key);
          if (!group || group.hidden) continue;
          const select = group.querySelector("select");
          const customInput = group.querySelector("[data-custom-for]");
          if (!select || !customInput) continue;
          const isCustom = select.value === "__custom__";
          customInput.hidden = !isCustom;
          customInput.required = isCustom && Boolean(field.required);
          if (isCustom && field.required && !customInput.value.trim()) customInput.setCustomValidity(text.required);
          else customInput.setCustomValidity("");
        }
        if (!card.reportValidity()) return;
        const answer = {};
        for (const field of item.fields) {
          if (field.hidden || field.type === "external") continue;
          const group = groups.get(field.key);
          if (!group || group.hidden) continue;
          let value;
          if (field.type === "multiselect") {
            const values = [...group.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
            const customValue = group.querySelector("[data-custom-for]")?.value.trim() ?? "";
            if (customValue && !values.includes(customValue)) values.push(customValue);
            value = values;
          } else if (field.type === "boolean") {
            value = group.querySelector('input[type="checkbox"]').checked;
          } else if (field.type === "string" && field.options?.length) {
            const select = group.querySelector("select");
            value = select.value === "__custom__"
              ? (group.querySelector("[data-custom-for]")?.value.trim() ?? "") : select.value;
            if (value === "" && !field.required) continue;
          } else {
            const control = group.querySelector("input, select");
            if (!control || (control.value.trim() === "" && !field.required)) continue;
            value = field.type === "number" || field.type === "integer" ? Number(control.value) : control.value;
          }
          answer[field.key] = value;
        }
        pendingFormIDs.add(item.id);
        setCardPending(card, true);
        send({ type: "formReply", sessionID: message.sessionID, formID: item.id, answer });
      });
      if (pendingFormIDs.has(item.id)) setCardPending(card, true);
      forms.append(card);
    }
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

  function saveDraft() {
    send({ type: "saveDraft", text: input.value, sessionID: selected });
  }

  function chooseWorkspaceFile(path) {
    if (!fileMention) return;
    const { start, end } = fileMention;
    input.setRangeText(`@${path} `, start, end, "end");
    input.focus();
    dismissFileSuggestions();
    saveDraft();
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
    expandedReviewFolders.clear();
    reviewFiles = [];
    reviewLoaded = false;
    reviewLoading = false;
    reviewError = "";
    reviewActionPending = false;
    quickReviewExpanded = true;
    reviewMenu.open = false;
    renderReviewFiles();
    renderQuickReview();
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
  for (const [button, type] of [[forkButton, "fork"], [compactButton, "compact"], [exportButton, "exportMarkdown"]]) {
    button.addEventListener("click", () => {
      if (!selected || button.disabled) return;
      sessionAction = true;
      moreMenu.open = false;
      syncControls();
      send({ type, sessionID: selected });
    });
  }
  archiveButton.addEventListener("click", () => {
    if (!selected || archiveButton.disabled) return;
    sessionAction = true;
    moreMenu.open = false;
    syncControls();
    send({ type: selectedArchived ? "unarchive" : "archive", sessionID: selected });
  });
  historyArchivedToggle.addEventListener("click", () => {
    if (historyArchivedToggle.disabled) return;
    send({ type: "archivedSessions", archived: !historyArchived });
    if (historyTimer !== undefined) {
      clearTimeout(historyTimer);
      historyTimer = undefined;
      send({ type: "searchSessions", query: historyQuery });
    }
  });
  historyMore.addEventListener("click", () => {
    if (historyMore.disabled) return;
    send({ type: "loadMoreSessions" });
  });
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
  input.addEventListener("input", () => {
    saveDraft();
    updateFileSuggestions();
  });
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
  serviceToggle.addEventListener("click", () => {
    if (serviceToggle.disabled) return;
    const action = serviceState === "connected" || serviceAction === "stop" ? "stop" : "start";
    serviceState = action === "stop" ? "stopping" : "starting";
    serviceAction = undefined;
    renderService();
    send({ type: "service", action });
  });
  serviceInstall.addEventListener("click", () => send({ type: "serviceHelp", action: "install" }));
  serviceDiagnostics.addEventListener("click", () => send({ type: "serviceHelp", action: "diagnostics" }));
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
    if (message.type === "settings") {
      automaticReview = message.reviewBehavior !== "on-demand";
      if (automaticReview && selected && changeIDs.size && !reviewLoaded && !reviewLoading) requestReview(false);
    } else if (message.type === "serviceState") {
      serviceState = message.state;
      serviceAction = message.action;
      serviceReason = message.reason ?? "";
      serviceFailure = message.error ?? "";
      serviceHelp = message.help ?? [];
      renderService();
    } else if (message.type === "serviceNotice") {
      serviceNoticeText = message.message ?? "";
      renderService();
    } else if (message.type === "sessions") {
      if ((message.query ?? "") !== historyQuery) {
        // A plain refresh while filtering: rerun the active search instead of showing unfiltered results.
        if (message.query === undefined && historyTimer === undefined) searchHistory();
        return;
      }
      historyArchived = message.archived === true;
      syncHistoryMode();
      sessionList = message.sessions;
      renderHistory();
      historyNote.hidden = !message.truncated;
      historyMore.hidden = !message.truncated;
    } else if (message.type === "archivedChanged") {
      if (message.sessionID === selected) {
        selectedArchived = message.archived;
        updateArchiveLabel();
      }
      if (message.archived !== historyArchived) {
        sessionList = sessionList.filter(session => session.id !== message.sessionID);
      }
      renderHistory();
      syncControls();
    } else if (message.type === "sessionAttention") {
      let changed = false;
      sessionList = sessionList.map(session => {
        if (session.id !== message.sessionID) return session;
        if (Boolean(session.attention) === message.attention) return session;
        changed = true;
        if (message.attention) return { ...session, attention: true };
        const { attention, ...rest } = session;
        return rest;
      });
      if (changed) renderHistory();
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
      if (message.attachments !== undefined) {
        attachments.clear();
        for (const attachment of message.attachments) attachments.set(attachment.id, attachment.label);
        pendingAttachments = 0;
        attachmentStatus.hidden = true;
        renderAttachments();
        syncControls();
      }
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
      selectedArchived = message.archived === true;
      updateArchiveLabel();
      pendingFormIDs.clear();
      forms.replaceChildren();
      vscode.setState({ sessionID: selected });
      conversationTitle.textContent = message.title;
      if (!message.preserveAttachments) {
        input.value = "";
        input.selectionStart = input.selectionEnd = 0;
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
        selectedArchived = false;
        updateArchiveLabel();
        vscode.setState({ sessionID: selected });
        conversationTitle.textContent = text.newConversation;
        input.value = "";
        input.selectionStart = input.selectionEnd = 0;
        attachments.clear();
        pendingAttachments = 0;
        attachmentStatus.hidden = true;
        renderAttachments();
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
      reviewError = "";
      renderReviewFiles();
      renderQuickReview();
      updateTranscript(message.messages);
      if (reviewMenu.open || (changeIDs.size && automaticReview)) requestReview(!reviewMenu.open);
      syncControls();
    } else if (message.type === "conversationChanges" && message.sessionID === selected) {
      reviewFiles = message.files;
      reviewLoaded = true;
      reviewLoading = false;
      reviewError = "";
      renderReviewFiles();
      renderQuickReview();
      syncControls();
    } else if (message.type === "reviewLoadFailed" && message.sessionID === selected) {
      reviewLoading = false;
      reviewLoaded = false;
      reviewError = message.message;
      renderReviewFiles(message.message);
      renderQuickReview();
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
        if (file.ignored) row.append(ignoredBadge());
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
      if (message.sessionID !== undefined && message.sessionID !== selected) return;
      permissions.replaceChildren();
      for (const permission of message.permissions) {
        const section = document.createElement("section");
        const title = document.createElement("strong");
        title.textContent = text.permissionRequested.replace("{0}", () => permission.action);
        const details = document.createElement("pre");
        details.textContent = [permission.message, ...permission.resources].filter(Boolean).join("\n");
        section.append(title, details);
        for (const [decision, label, scope] of [
          ["once", text.allowOnce],
          ["always", text.alwaysAllowSession, "session"],
          ["always", text.alwaysAllowWorkspace, "workspace"],
          ["reject", text.reject]
        ]) {
          const button = document.createElement("button");
          button.textContent = label;
          button.addEventListener("click", () => send({
            type: "permission", requestID: permission.id, decision, ...(scope ? { scope } : {}), sessionID: selected
          }));
          section.append(button);
        }
        permissions.append(section);
      }
    } else if (message.type === "forms") {
      if (message.sessionID === selected) renderForms(message);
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
          saveDraft();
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
      clearPendingForms();
      if (reviewLoading) {
        reviewLoading = false;
        reviewError = message.message;
        renderReviewFiles(message.message);
        renderQuickReview();
        syncControls();
      }
      error.textContent = message.message;
    }
  });
  historyMore.textContent = text.loadMoreSessions;
  historyMore.hidden = true;
  syncHistoryMode();
  updateArchiveLabel();
  updateEmptyState();
  renderService();
  syncControls();
  vscode.postMessage({ type: "ready", sessionID: vscode.getState()?.sessionID });
}());
