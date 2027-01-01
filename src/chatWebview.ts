import * as vscode from "vscode";
import { randomUUID } from "node:crypto";

const chatScripts = [
  ["node_modules", "markdown-it", "dist", "markdown-it.min.js"],
  ["node_modules", "prismjs", "prism.js"],
  ...["typescript", "json", "python", "bash"].map(language => ["node_modules", "prismjs", "components", `prism-${language}.min.js`]),
  ["media", "markdown.js"],
  ["media", "chatProtocol.js"],
  ["media", "transcriptState.js"],
  ["media", "chat.js"]
];
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]!);
}

function language(): string {
  return /^fr(?:-|$)/i.test(vscode.env.language) ? "fr" : "en";
}

export function configureChatWebview(webview: vscode.Webview, extensionUri: vscode.Uri): void {
  webview.options = {
    enableScripts: true,
    localResourceRoots: [
      vscode.Uri.joinPath(extensionUri, "media"),
      vscode.Uri.joinPath(extensionUri, "node_modules", "markdown-it", "dist"),
      vscode.Uri.joinPath(extensionUri, "node_modules", "prismjs")
    ]
  };
}

export function renderChatWebview(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomUUID();
  const scripts = chatScripts.map(path => {
    const uri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...path));
    return `<script nonce="${nonce}" src="${escapeHtml(uri.toString())}"></script>`;
  }).join("\n");
  const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "chat.css"));
  const reviewBehavior = vscode.workspace.getConfiguration("opencodeCompanion").get<string>("diffBehavior", "automatic");
  const text = {
    invalidUpdate: vscode.l10n.t("Invalid chat update."),
    connecting: vscode.l10n.t("Connecting..."),
    newConversation: vscode.l10n.t("New conversation"),
    refresh: vscode.l10n.t("Refresh conversations and models"),
    refreshShort: vscode.l10n.t("Refresh"),
    serviceStart: vscode.l10n.t("Start the OpenCode service"),
    serviceStop: vscode.l10n.t("Stop the OpenCode service"),
    serviceStarting: vscode.l10n.t("Starting the OpenCode service"),
    serviceStopping: vscode.l10n.t("Stopping the OpenCode service"),
    serviceUnmanaged: vscode.l10n.t("OpenCode service is managed externally"),
    serviceInstall: vscode.l10n.t("Install OpenCode CLI"),
    serviceDiagnostics: vscode.l10n.t("Show diagnostics"),
    responseChanges: vscode.l10n.t("Changed files"),
    noResponseChanges: vscode.l10n.t("No changed files for this response."),
    reviewChanges: vscode.l10n.t("Review conversation changes"),
    openAllChanges: vscode.l10n.t("Open all complete diffs"),
    quickReviewOne: vscode.l10n.t("1 file changed"),
    quickReviewMany: vscode.l10n.t("{0} files changed", "{0}"),
    quickReviewKeepAll: vscode.l10n.t("Keep all"),
    quickReviewAllReviewed: vscode.l10n.t("All reviewed"),
    quickReviewKeepAllDetail: vscode.l10n.t("Mark all files and blocks as reviewed"),
    quickReviewOpen: vscode.l10n.t("Open diffs"),
    quickReviewExpand: vscode.l10n.t("Expand changed files"),
    quickReviewCollapse: vscode.l10n.t("Collapse changed files"),
    loadingChanges: vscode.l10n.t("Loading changes..."),
    noConversationChanges: vscode.l10n.t("No changes in this conversation."),
    added: vscode.l10n.t("Added"),
    modified: vscode.l10n.t("Modified"),
    deleted: vscode.l10n.t("Deleted"),
    openFileDiff: vscode.l10n.t("Open file diff"),
    incompleteDiff: vscode.l10n.t("The full diff is unavailable."),
    noTextDiff: vscode.l10n.t("No text diff is available."),
    ignoredByGit: vscode.l10n.t("Ignored by Git"),
    blockSummary: vscode.l10n.t("Line {0} (+{1} / −{2})", "{0}", "{1}", "{2}"),
    keep: vscode.l10n.t("Keep"),
    reviewed: vscode.l10n.t("Reviewed"),
    markFileReviewed: vscode.l10n.t("Mark file as reviewed: {0}", "{0}"),
    markFileUnreviewed: vscode.l10n.t("Mark file as not reviewed: {0}", "{0}"),
    markBlockReviewed: vscode.l10n.t("Mark block as reviewed: {0}, {1}", "{0}", "{1}"),
    markBlockUnreviewed: vscode.l10n.t("Mark block as not reviewed: {0}, {1}", "{0}", "{1}"),
    undoFileChanges: vscode.l10n.t("Undo file changes"),
    undoFileChangesFor: vscode.l10n.t("Undo file changes: {0}", "{0}"),
    restoreFileChanges: vscode.l10n.t("Restore file changes"),
    restoreFileChangesFor: vscode.l10n.t("Restore file changes: {0}", "{0}"),
    undoBlockChanges: vscode.l10n.t("Undo block changes"),
    undoBlockChangesFor: vscode.l10n.t("Undo block changes: {0}, {1}", "{0}", "{1}"),
    undoChanges: vscode.l10n.t("Undo last turn's changes"),
    restoreChanges: vscode.l10n.t("Restore last turn's changes"),
    deleteConversation: vscode.l10n.t("Delete selected conversation"),
    deleteFromHistory: vscode.l10n.t("Delete conversation: {0}", "{0}"),
    unarchiveFromHistory: vscode.l10n.t("Unarchive conversation: {0}", "{0}"),
    archived: vscode.l10n.t("Archived"),
    showArchived: vscode.l10n.t("Show archived conversations"),
    showRecent: vscode.l10n.t("Show recent conversations"),
    loadMoreSessions: vscode.l10n.t("Load more conversations"),
    history: vscode.l10n.t("Conversation history"),
    historyLimit: vscode.l10n.t("The 100 most recent conversations are shown."),
    emptyHistory: vscode.l10n.t("No conversations yet."),
    attentionRequired: vscode.l10n.t("Action required"),
    more: vscode.l10n.t("More conversation actions"),
    rename: vscode.l10n.t("Rename conversation"),
    renamePrompt: vscode.l10n.t("Enter a new conversation title."),
    renamePlaceholder: vscode.l10n.t("Conversation title"),
    searchHistory: vscode.l10n.t("Search conversations"),
    noHistoryMatches: vscode.l10n.t("No matching conversations."),
    fork: vscode.l10n.t("Fork conversation"),
    compact: vscode.l10n.t("Compact conversation"),
    exportMarkdown: vscode.l10n.t("Export as Markdown"),
    archive: vscode.l10n.t("Archive conversation"),
    unarchive: vscode.l10n.t("Unarchive conversation"),
    editMessage: vscode.l10n.t("Edit"),
    editMessageDetail: vscode.l10n.t("Edit and resend in a fork of this conversation"),
    usageTokens: vscode.l10n.t("{0} tokens", "{0}"),
    usageContext: vscode.l10n.t("Context: {0}", "{0}"),
    usageContextLimit: vscode.l10n.t("Context: {0} / {1} ({2})", "{0}", "{1}", "{2}"),
    compacting: vscode.l10n.t("Compacting..."),
    model: vscode.l10n.t("Model"),
    loadingModels: vscode.l10n.t("Loading models..."),
    agent: vscode.l10n.t("Agent"),
    noAgent: vscode.l10n.t("No agent available"),
    loadingAgents: vscode.l10n.t("Loading agents..."),
    noAgents: vscode.l10n.t("No agents available"),
    build: vscode.l10n.t("Build"),
    plan: vscode.l10n.t("Plan"),
    agentMode: vscode.l10n.t("Agent mode"),
    permissions: vscode.l10n.t("Permissions"),
    agentQuestions: vscode.l10n.t("Questions from the agent"),
    submitAnswers: vscode.l10n.t("Submit answers"),
    cancelQuestion: vscode.l10n.t("Cancel question"),
    required: vscode.l10n.t("Required"),
    customAnswer: vscode.l10n.t("Other"),
    selectAtLeast: vscode.l10n.t("Select at least {0} options.", "{0}"),
    selectAtMost: vscode.l10n.t("Select at most {0} options.", "{0}"),
    conversation: vscode.l10n.t("Conversation"),
    conversationHistory: vscode.l10n.t("Conversation history"),
    attachedFiles: vscode.l10n.t("Attached files"),
    welcome: vscode.l10n.t("Ready to help"),
    welcomeDetail: vscode.l10n.t("Ask a question, explore your code, or describe a task."),
    message: vscode.l10n.t("Message"),
    placeholder: vscode.l10n.t("Ask OpenCode Prompt GUI anything..."),
    addContext: vscode.l10n.t("Add context"),
    addActiveFile: vscode.l10n.t("Attach active file or selection"),
    addFiles: vscode.l10n.t("Attach files..."),
    addTerminal: vscode.l10n.t("Attach terminal output"),
    removeAttachment: vscode.l10n.t("Remove attachment: {0}", "{0}"),
    fileSearch: vscode.l10n.t("Search workspace files"),
    noFilesFound: vscode.l10n.t("No matching workspace files."),
    dropFiles: vscode.l10n.t("Hold Shift and drop files here"),
    releaseFiles: vscode.l10n.t("Release to attach"),
    waitingTerminal: vscode.l10n.t("Run a command in the active terminal to capture its output."),
    droppedFileTooLarge: vscode.l10n.t("Dropped files must be non-empty and no larger than 1 MB."),
    droppedFileReadFailed: vscode.l10n.t("Could not read the dropped file."),
    sendHint: vscode.l10n.t("Enter to send"),
    newlineHint: vscode.l10n.t("Shift + Enter for a new line"),
    send: vscode.l10n.t("Send"),
    stop: vscode.l10n.t("Stop"),
    queue: vscode.l10n.t("Queue"),
    steer: vscode.l10n.t("Steer"),
    queuedMessages: vscode.l10n.t("Pending messages"),
    cancelQueued: vscode.l10n.t("Cancel queued message"),
    noCommands: vscode.l10n.t("No matching commands."),
    copyMessage: vscode.l10n.t("Copy message"),
    copyCode: vscode.l10n.t("Copy code"),
    copied: vscode.l10n.t("Copied to clipboard"),
    jump: vscode.l10n.t("Jump to latest"),
    retry: vscode.l10n.t("Retry last request"),
    running: vscode.l10n.t("Running"),
    retrying: vscode.l10n.t("Retrying"),
    finished: vscode.l10n.t("Completed"),
    interrupted: vscode.l10n.t("Interrupted"),
    failed: vscode.l10n.t("Failed"),
    reasoning: vscode.l10n.t("Reasoning provided by the model"),
    tool: vscode.l10n.t("Tool"),
    preparing: vscode.l10n.t("Preparing"),
    succeeded: vscode.l10n.t("Succeeded"),
    toolInput: vscode.l10n.t("Input"),
    toolOutput: vscode.l10n.t("Output"),
    truncated: vscode.l10n.t("Truncated"),
    duration: vscode.l10n.t("Duration: {0}", "{0}"),
    noModelSelected: vscode.l10n.t("No model selected"),
    noModels: vscode.l10n.t("No models available"),
    unavailableModel: vscode.l10n.t("{0} (unavailable)", "{0}"),
    you: vscode.l10n.t("You"),
    permissionRequested: vscode.l10n.t("Permission requested: {0}", "{0}"),
    allowOnce: vscode.l10n.t("Allow once"),
    alwaysAllowSession: vscode.l10n.t("Always allow in this session"),
    alwaysAllowWorkspace: vscode.l10n.t("Always allow in this workspace"),
    reject: vscode.l10n.t("Reject")
  };
  const translations = JSON.stringify(text).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="${language()}"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${style}"></head>
    <body data-review-behavior="${reviewBehavior === "on-demand" ? "on-demand" : "automatic"}"><header><div class="heading">
    <div class="conversation-heading"><strong id="conversation-title">${escapeHtml(text.newConversation)}</strong>
    <div class="status-line"><span class="status-dot" aria-hidden="true"></span><span id="status" role="status">${escapeHtml(text.connecting)}</span>
    <button id="service-toggle" type="button" class="icon-button service-toggle" data-state="stopped" aria-label="${escapeHtml(text.serviceStart)}" title="${escapeHtml(text.serviceStart)}">
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/></svg></button></div>
    <div id="usage" class="usage-line" hidden></div></div>
    <div class="actions">
    <details id="history-menu" class="popover" name="chat-menu"><summary id="history-button" class="icon-button" title="${escapeHtml(text.history)}" aria-label="${escapeHtml(text.history)}">
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></summary>
    <div class="popover-menu history-list" role="group" aria-label="${escapeHtml(text.conversationHistory)}">
    <input id="history-search" class="history-search" type="search" aria-label="${escapeHtml(text.searchHistory)}" placeholder="${escapeHtml(text.searchHistory)}">
    <button id="history-archived-toggle" class="menu-item history-toggle" type="button" aria-pressed="false">${escapeHtml(text.showArchived)}</button>
    <div id="history-list">
    <div id="history-note" class="history-note" hidden>${escapeHtml(text.historyLimit)}</div></div>
    <button id="history-more" class="menu-item history-more" type="button" hidden>${escapeHtml(text.loadMoreSessions)}</button></div></details>
    <template id="history-delete-icon">
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/></svg></template>
    <button id="new" class="icon-button" title="${escapeHtml(text.newConversation)}" aria-label="${escapeHtml(text.newConversation)}">+</button>
    <button id="refresh" type="button" class="icon-button" title="${escapeHtml(text.refresh)}" aria-label="${escapeHtml(text.refreshShort)}">&#x21bb;</button>
    <details id="review-menu" class="popover" name="chat-menu">
    <summary id="review-button" class="icon-button" title="${escapeHtml(text.reviewChanges)}" aria-label="${escapeHtml(text.reviewChanges)}">&#x25A4;</summary>
    <div class="popover-menu review-list" role="group" aria-label="${escapeHtml(text.reviewChanges)}">
    <button id="open-review-all" class="menu-item" type="button" disabled>${escapeHtml(text.openAllChanges)}</button>
    <div id="review-files"></div></div></details>
    <details id="more-menu" class="popover" name="chat-menu"><summary id="more-button" class="icon-button" title="${escapeHtml(text.more)}" aria-label="${escapeHtml(text.more)}">&#x22ef;</summary>
    <div class="popover-menu">
    <button id="rename" class="menu-item" disabled>${escapeHtml(text.rename)}</button>
    <button id="fork" class="menu-item" disabled>${escapeHtml(text.fork)}</button>
    <button id="compact" class="menu-item" disabled>${escapeHtml(text.compact)}</button>
    <button id="export" class="menu-item" disabled>${escapeHtml(text.exportMarkdown)}</button>
    <button id="archive" class="menu-item" disabled>${escapeHtml(text.archive)}</button>
    <button id="delete" class="menu-item" disabled>${escapeHtml(text.deleteConversation)}</button>
    </div></details></div></div>
    <div id="service-notice" class="service-notice" role="status" hidden></div>
    <div id="service-error" class="service-error" role="alert" hidden><span id="service-error-text"></span>
    <div class="service-error-actions"><button id="service-install" class="transcript-button" type="button" hidden>${escapeHtml(text.serviceInstall)}</button>
    <button id="service-diagnostics" class="transcript-button" type="button" hidden>${escapeHtml(text.serviceDiagnostics)}</button></div></div>
    <div class="toolbar-row"><details id="agent-menu" class="agent-menu" name="chat-menu">
    <summary id="agent-picker" class="agent-picker" title="${escapeHtml(text.agent)}" aria-label="${escapeHtml(text.agent)}">
    <span class="agent-icon" aria-hidden="true">&#x2726;</span><span id="agent-name">${escapeHtml(text.loadingAgents)}</span><span class="agent-chevron" aria-hidden="true">&#x2304;</span></summary>
    <div id="agent-list" class="popover-menu" role="group" aria-label="${escapeHtml(text.agent)}"></div></details></div></header>
    <div id="error" role="alert"></div><section id="permissions" aria-label="${escapeHtml(text.permissions)}"></section>
    <section id="forms" aria-label="${escapeHtml(text.agentQuestions)}"></section>
    <main id="messages" aria-label="${escapeHtml(text.conversation)}" tabindex="-1"></main>
    <button id="jump" class="transcript-button" type="button" hidden>${escapeHtml(text.jump)}</button>
    <button id="turn-change" class="transcript-button" type="button" hidden></button>
    <div id="copy-status" class="screen-reader-only" role="status"></div>
    <div id="execution" class="execution-line" hidden><span id="execution-status" role="status"></span> <span id="execution-time"></span></div>
    <section id="inbox" class="inbox" aria-label="${escapeHtml(text.queuedMessages)}" hidden></section>
    <div id="welcome" class="welcome"><div class="welcome-icon" aria-hidden="true">&lt;/&gt;</div><strong>${escapeHtml(text.welcome)}</strong>
    <p>${escapeHtml(text.welcomeDetail)}</p></div>
    <section id="quick-review" class="quick-review" aria-label="${escapeHtml(text.responseChanges)}" hidden>
    <div class="quick-review-header">
    <button id="quick-review-toggle" class="quick-review-toggle" type="button" aria-expanded="true">
    <span class="quick-review-chevron" aria-hidden="true">&#x25BE;</span>
    <span id="quick-review-summary"></span>
    <span id="quick-review-totals" class="quick-review-totals"></span></button>
    <button id="quick-review-keep" class="quick-review-action quick-review-primary" type="button" title="${escapeHtml(text.quickReviewKeepAllDetail)}" aria-label="${escapeHtml(text.quickReviewKeepAllDetail)}">${escapeHtml(text.quickReviewKeepAll)}</button>
    <button id="quick-review-open" class="quick-review-action" type="button" title="${escapeHtml(text.openAllChanges)}" aria-label="${escapeHtml(text.quickReviewOpen)}">${escapeHtml(text.quickReviewOpen)}</button>
    </div>
    <div id="quick-review-files" class="quick-review-files" role="list"></div></section>
    <form id="form">
    <div class="composer-context">
    <details id="context-menu" class="popover" name="chat-menu"><summary id="attach-button" class="icon-button" title="${escapeHtml(text.addContext)}" aria-label="${escapeHtml(text.addContext)}">&#xFF0B;</summary>
    <div class="popover-menu">
    <button id="attach-active" type="button" class="menu-item">${escapeHtml(text.addActiveFile)}</button>
    <button id="attach-files" type="button" class="menu-item">${escapeHtml(text.addFiles)}</button>
    <button id="attach-terminal" type="button" class="menu-item">${escapeHtml(text.addTerminal)}</button>
    </div></details><input id="file-picker" type="file" multiple hidden>
    <span class="attachment-hint"><span class="idle-drop-hint">${escapeHtml(text.dropFiles)}</span><span class="drop-hint">${escapeHtml(text.releaseFiles)}</span></span>
    </div>
    <div id="attachments" class="attachments" role="group" aria-label="${escapeHtml(text.attachedFiles)}"></div>
    <div id="attachment-status" class="attachment-status" role="status" hidden></div>
    <div id="file-suggestions" class="file-suggestions" role="group" aria-label="${escapeHtml(text.fileSearch)}" hidden></div>
    <textarea id="input" aria-label="${escapeHtml(text.message)}" placeholder="${escapeHtml(text.placeholder)}" rows="3" required></textarea>
    <div class="composer-options"><div class="agent-modes" role="group" aria-label="${escapeHtml(text.agentMode)}">
    <button id="mode-build" class="transcript-button" type="button" aria-pressed="false" hidden>${escapeHtml(text.build)}</button>
    <button id="mode-plan" class="transcript-button" type="button" aria-pressed="false" hidden>${escapeHtml(text.plan)}</button></div>
    <select id="models" aria-label="${escapeHtml(text.model)}" disabled><option value="">${escapeHtml(text.loadingModels)}</option></select></div>
    <div class="composer-footer"><span>${escapeHtml(text.sendHint)}<br>${escapeHtml(text.newlineHint)}</span>
    <button id="retry" class="transcript-button" type="button" hidden>${escapeHtml(text.retry)}</button>
    <button id="submit" type="submit">${escapeHtml(text.send)}</button>
    <button id="steer" type="button" class="transcript-button" hidden>${escapeHtml(text.steer)}</button>
    <button id="stop" type="button" hidden>${escapeHtml(text.stop)}</button></div></form>
    <script nonce="${nonce}">globalThis.chatL10n = ${translations}; globalThis.Prism = { manual: true };</script>
    ${scripts}</body></html>`;
}

export function renderChatNotice(webview: vscode.Webview, extensionUri: vscode.Uri, text: string): string {
  return `<!doctype html><html lang="${language()}"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource};">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "chat.css"))}">
    </head><body><p class="notice">${escapeHtml(text)}</p></body></html>`;
}
