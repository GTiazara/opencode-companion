# Changelog

## 0.14.0

- Add a power button to the chat header to start and stop the managed local OpenCode service, with visible state, confirmation before stopping, localized errors with install guide and diagnostic actions, and shared logic with the Command Palette commands; custom endpoints stay read-only.
- Probe optional OpenCode APIs on connection and warn when the running service version is untested (2.0.x to 2.3.x are tested) or optional features are unavailable, clearing the notice when resolved or stopped.
- Support Remote-SSH, WSL, Dev Containers and virtual workspaces through folder URIs, `workspace.fs` for virtual review, undo and restore, URI-keyed workspace storage, and skipped ignored-file snapshots in virtual workspaces.
- Support model variants in the model picker, session creation and switching, default and fallback models, and selected model events.

## 0.13.0

- Review changes to files ignored by Git, with bounded in-memory snapshots, an **Ignored by Git** badge, diffs, and safe undo/restore.
- Always allow permission requests for the current session or the workspace, or allow once or reject, with explicit scope and localized errors when the service lacks the required API.
- Show a localized **Action required** badge in conversation history and notify when another conversation is waiting for permission or an answer, and open that conversation from the notification.
- Persist staged turn reverts and pending review restores in workspace state across panel reopen or extension restart, validating and clearing corrupted state and refusing unrecoverable or conflicting restores.
- Keep drafts and attachments per conversation in workspace state, restore them after switching conversations or reopening the panel, and clear them after a successful send or deletion.
- Load history pages beyond the 100 most recent conversations, browse and paginate archived conversations, and restore an archived conversation from history or the conversation menu.

## 0.12.0

- Start or check the local OpenCode service, inspect CLI and service versions and endpoints, and open guided installation and provider sign-in instructions.
- Optionally start a supervised service and stop it cleanly on editor shutdown when configured.
- Add an Output-channel diagnostic report with a copy action, SDK and CLI versions, observed optional APIs, service endpoint, and event-stream state.
- Add settings for the CLI path, service endpoint, automatic startup, default model and agent, completion notifications, and automatic or on-demand diff loading.
- Detect provider authentication failures and show the `opencode auth login` recovery step.

## 0.11.0

- Ask and answer structured questions from the agent in the chat, including supported field types, conditional fields, validation, and cancellation.
- Restore pending questions when reopening or reconnecting to a conversation, and keep form replies scoped to the selected conversation.
- Keep chat usable with OpenCode services that do not provide the session form API.

## 0.10.0

- Review complete before/after diffs and a cumulative file tree for the whole conversation, with status and added/removed line counts.
- Show a compact changed-files quick view above the composer with total and per-file +/− counts, background loading, keep-all, open-diff, undo/restore and reviewed toggles.
- Open the review in the editor's native multi-file diff, with a per-file fallback.
- Keep or undo a file or block, and keep review decisions per workspace and conversation; Ctrl+Z reverses text edits, while Restore reinstates created or deleted files.
- Protect local work: refuse undo or restore when the targeted content changed since the agent wrote it, including unsaved editor contents.
- Keep the chat usable when OpenCode lacks the diff API or returns incomplete or non-text patches, and cap the diff context so large changes are not duplicated.

## 0.9.1

- Improve keyboard focus visibility and accessible names across chat controls.
- Keep project instructions, skills and conversation history isolated by workspace.
- Prevent stale transcript refreshes from replacing newer messages after reconnecting.
- Reduce unchanged 1,000-message transcript refresh time from 107.60 ms to 5.50 ms in the final measured VS Code run.
- Verify OpenCode 2.0.0 basic chat on VS Code and VSCodium, and compaction, usage, project isolation and hidden-panel notifications on OpenCode 2.3.2.

## 0.9.0

- Search the history and archive conversations, with undo.
- Fork a conversation; edit and resend a message in a fork that preserves the original.
- Export a conversation as Markdown in a new editor.
- Show tokens, cost and context size, and compact a conversation.
- Notify when a response ends while the chat panel is hidden.

## 0.8.0

- Discover and run OpenCode slash commands with arguments.
- Queue or steer messages during a response, and view or cancel pending messages.

## 0.7.1

- Document the known upstream issue blocking Explorer-to-webview drops on VS Code 1.140+ (Electron 43.7.3+), and annotate the inactive Explorer URI drop code in `media/chat.js` so it can be revisited when the upstream fix ships.
- Known upstream issue: dragging files from the VS Code Explorer directly into the chat webview does not work on VS Code 1.140+ (Electron 43.7.3+). Internal drags no longer reach cross-site webview iframes, so no `dragenter`/`dragover`/`drop` events are emitted, even with Shift ([microsoft/vscode#339036](https://github.com/microsoft/vscode/issues/339036), [#339278](https://github.com/microsoft/vscode/issues/339278)). The Explorer URI drop handling in `media/chat.js` (`droppedUris` / `resourceurls` / `text/uri-list`) is therefore inactive on affected versions; use the native **OpenCode Context** Explorer drop view. The upstream fix ([microsoft/vscode#344153](https://github.com/microsoft/vscode/pull/344153)) was still open on 2026-12-16 — revisit this note and the webview drop code when it ships.

## 0.7.0

- Fix file and Explorer/tab drag-and-drop into the chat composer across arbitrary extensions and MIME types, and clarify the Shift-drag hint.
- Inspect changed files and line counts per response, and open OpenCode diff excerpts in the editor's native diff view.
- Undo the latest turn's file changes and restore them with confirmation when OpenCode provides a snapshot.
- Show an extension update icon when the editor's gallery has a newer stable release.
- Fix file drops from the system file manager being intercepted by the editor.
- Add a native Explorer drop target that opens the chat with removable `@file` chips.
- Highlight the chat input before dropping a file and show when it is ready to attach.

## 0.6.0

- Attach the active file or selection, workspace files via `@` mentions, and dropped files to a prompt.
- Capture the next command's output from the active integrated terminal on request.
- Open workspace file and line references from assistant responses.
- Preserve attached files when retrying the last request.
- Keep the context menu above the composer and prevent it from overlapping `@` suggestions.
- Restore the one-click refresh icon in the chat header.

## 0.5.0

- Add a compact conversation header with a history picker and a conversation actions menu.
- Delete a conversation directly from its history row without opening it.
- Choose any available primary agent in the header, or switch between Build and Plan from the composer.
- Keep at most one header menu open at a time.
- Move model selection into the composer, add conversation renaming, and support Escape to stop a response.

## 0.4.0

- Render completed answers as safe Markdown, with syntax highlighting for supported code blocks.
- Copy the original message or just a code block, and jump back to the latest response after scrolling up.
- Retry the last request in the same conversation without clearing the draft.

## 0.3.0

- Stop a running OpenCode response from the chat without losing partial output.
- Show execution status and elapsed time separately from the service connection, and restore active responses after reconnecting.
- Show collapsible model-provided reasoning and tool activity in the live transcript and conversation history.

## 0.2.0

- Refresh conversations and models when the chat panel reopens, with retry after an initial failure.
- Prevent conversation deletion in untrusted workspaces.
- Run regression tests in CI and add a pre-release check of the installed VSIX against a real OpenCode service.

## 0.1.3

- Allow connections to stable OpenCode services from version 2.0.0.

## 0.1.2

- Updated the display name to OpenCode Prompt GUI.
- Refined the extension icon.

## 0.1.0

- Local chat with history, streaming responses and model selection.
- Permission handling and conversation deletion with confirmation.
- Connection to a local OpenCode 2.3.2 or newer service.
- English and French interfaces.
