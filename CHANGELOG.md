# Changelog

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
