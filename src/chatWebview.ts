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
  const text = {
    invalidUpdate: vscode.l10n.t("Invalid chat update."),
    connecting: vscode.l10n.t("Connecting..."),
    newConversation: vscode.l10n.t("New conversation"),
    refresh: vscode.l10n.t("Refresh conversations and models"),
    refreshShort: vscode.l10n.t("Refresh"),
    deleteConversation: vscode.l10n.t("Delete selected conversation"),
    conversation: vscode.l10n.t("Conversation"),
    history: vscode.l10n.t("Conversation history"),
    historyLimit: vscode.l10n.t("The 100 most recent conversations are shown."),
    model: vscode.l10n.t("Model"),
    loadingModels: vscode.l10n.t("Loading models..."),
    permissions: vscode.l10n.t("Permissions"),
    welcome: vscode.l10n.t("Ready to help"),
    welcomeDetail: vscode.l10n.t("Ask a question, explore your code, or describe a task."),
    message: vscode.l10n.t("Message"),
    placeholder: vscode.l10n.t("Ask OpenCode Prompt GUI anything..."),
    sendHint: vscode.l10n.t("Enter to send"),
    newlineHint: vscode.l10n.t("Shift + Enter for a new line"),
    send: vscode.l10n.t("Send"),
    stop: vscode.l10n.t("Stop"),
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
    reject: vscode.l10n.t("Reject")
  };
  const translations = JSON.stringify(text).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="${language()}"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${style}"></head>
    <body><header><div class="heading"><div class="brand"><span class="brand-mark" aria-hidden="true">&lt;/&gt;</span>
    <div><strong>OpenCode Prompt GUI</strong><div class="status-line"><span class="status-dot" aria-hidden="true"></span>
    <span id="status" role="status">${escapeHtml(text.connecting)}</span></div></div></div>
    <div class="actions"><button id="new" class="icon-button" title="${escapeHtml(text.newConversation)}" aria-label="${escapeHtml(text.newConversation)}">+</button>
    <button id="refresh" class="icon-button" title="${escapeHtml(text.refresh)}" aria-label="${escapeHtml(text.refreshShort)}">&#x21bb;</button>
    <button id="delete" class="icon-button" title="${escapeHtml(text.deleteConversation)}" aria-label="${escapeHtml(text.deleteConversation)}" disabled>
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg></button></div></div>
    <label class="model-label" for="sessions">${escapeHtml(text.conversation)}</label>
    <select id="sessions" aria-label="${escapeHtml(text.history)}"><option value="">${escapeHtml(text.newConversation)}</option></select>
    <div id="history-note" class="history-note" hidden>${escapeHtml(text.historyLimit)}</div>
    <label class="model-label" for="models">${escapeHtml(text.model)}</label>
    <select id="models" aria-label="${escapeHtml(text.model)}" disabled><option value="">${escapeHtml(text.loadingModels)}</option></select></header>
    <div id="error" role="alert"></div><section id="permissions" aria-label="${escapeHtml(text.permissions)}"></section>
    <main id="messages" aria-live="polite" tabindex="-1"></main>
    <button id="jump" class="transcript-button" type="button" hidden>${escapeHtml(text.jump)}</button>
    <div id="copy-status" class="screen-reader-only" role="status"></div>
    <div id="execution" class="execution-line" hidden><span id="execution-status" role="status"></span> <span id="execution-time"></span></div>
    <div id="welcome" class="welcome"><div class="welcome-icon" aria-hidden="true">&lt;/&gt;</div><strong>${escapeHtml(text.welcome)}</strong>
    <p>${escapeHtml(text.welcomeDetail)}</p></div>
    <form id="form"><textarea id="input" aria-label="${escapeHtml(text.message)}" placeholder="${escapeHtml(text.placeholder)}" rows="3" required></textarea>
    <div class="composer-footer"><span>${escapeHtml(text.sendHint)}<br>${escapeHtml(text.newlineHint)}</span>
    <button id="retry" class="transcript-button" type="button" hidden>${escapeHtml(text.retry)}</button>
    <button id="submit" type="submit">${escapeHtml(text.send)}</button>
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
