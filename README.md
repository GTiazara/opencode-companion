# OpenCode Prompt GUI

English | [Français](README.fr.md)

OpenCode Prompt GUI adds an OpenCode chat to the VS Code and VSCodium sidebar.
This community extension is not affiliated with OpenCode.

## Requirements

**The extension alone is not enough.** Install the OpenCode CLI (stable
version 2.0.0 or newer) and start its local service. The extension does not
start, restart or stop the service. Use VS Code or VSCodium compatible with
VS Code API 1.102 or newer.

### 1. Install the OpenCode CLI

If OpenCode is already installed, skip to step 2. Otherwise, choose **one**
method from the [official OpenCode documentation](https://opencode.ai/docs/#cli):

| Method | Command to run in a terminal |
| --- | --- |
| Official script (Bash) | `curl -fsSL https://opencode.ai/v2/install \| bash` |
| npm | `npm install -g @opencode/cli` |
| Homebrew | `brew install anomalyco/tap/opencode-v2` |
| Bun | `bun install -g --trust @opencode/cli` |

On Windows, download the standalone binary from the official documentation
and add the folder containing `opencode.exe` to your `PATH`.

### 2. Check the version and service

In VS Code or VSCodium, open **Terminal → New Terminal**, then run:

```bash
opencode --version
opencode service status
```

If `opencode` is not found, check your `PATH` and restart the editor.
If the version is 1.x, install v2. The API is experimental: only service
version 2.3.2 has been tested with the official 2.3.2 client.

If the service is stopped, start it in the same terminal and check its status:

```bash
opencode service start
opencode service status
```

The service runs in the background. Once it is running, you can close the
terminal and open or reopen the chat panel.

### 3. Configure a model

Choose an available model in OpenCode. If its provider requires an account
or API key, run `opencode auth login` in a terminal and follow the prompts.
Never share your keys in the chat.

## Usage

1. Install the extension and open a trusted local folder.
2. Click **OpenCode Prompt GUI** in the sidebar, or run **OpenCode Prompt GUI:
   Open Chat** from the Command Palette.
3. Choose an agent from the header button. The composer's **Build** and
   **Plan** shortcuts change the same selection when those modes are available.
   Select the model in the composer as well.
4. Use **History** to find conversations. Each row has a trash button that
   deletes the conversation after confirmation without opening it. The **⋯**
   menu lets you rename or delete the selected conversation. The **↻** button
   refreshes conversations and models; **+** starts a new conversation.
   Only one menu can be open at a time.
   Enter sends; Shift+Enter adds a line; Escape closes the open menu or stops
   the current response.

When OpenCode provides snapshots, expand **Changed files** beneath a response
to see added and removed line counts. Open a file from the list to compare the
reported excerpts in the editor's native diff. In a trusted workspace you
can undo the latest completed turn's changes and restore them, with
confirmation. Save open files and back up your own changes first.

The chat's title bar shows an update icon when the VS Code Marketplace or
Open VSX offers a newer stable release. It opens the Extensions panel and
does not install the update automatically.

While a response is running, **Stop** interrupts it in OpenCode and keeps the
partial response. The execution status is separate from the connection status.
Expand tool steps to inspect their activity, or expand the reasoning block
when the model provides one. Stopping does not undo file changes.

Type `/` to find OpenCode commands and send one with its arguments. During a
response, Enter queues a message; **Steer** sends it as a redirect instead.
Pending messages are shown above the composer and can be cancelled. Queue and
steering require support from the connected OpenCode service.

Completed answers render Markdown and highlight supported code blocks. Use
**Copy message** to copy the original text or **Copy code** for just a block.
Scroll up to read without being pulled back down; **Jump to latest** resumes
following. **Retry last request** sends the last text prompt again in the
same conversation without replacing the previous answer or clearing your draft.

Use **Add context** to attach the active file or editor selection, or choose
files from disk. Hold **Shift** while dragging files from your system's file
manager onto the chat: the input highlights and shows **Release to attach**.
You can also type `@` followed by a name to select a workspace file.
In the VS Code or VSCodium Explorer, expand **OpenCode Context** and drop
workspace files on its row without holding Shift. The chat opens with removable
`@file` chips and leaves your draft unchanged. Use this view instead of
dragging files from the Explorer directly onto the chat on VS Code 1.140+
(see Limitations).
Each attachment appears as a removable chip before sending. The limit is
eight items and 1 MB per dropped file.

To attach terminal output, choose **Attach terminal output**, then run a
command in the active integrated terminal. This one-shot capture requires shell
integration and includes only the next command's output (up to 20,000
characters, with a 60-second timeout). Relative source references such as
`src/app.ts:12` in responses are clickable and open the file at that line within
the selected workspace.

Deletion is permanent in OpenCode: it also deletes child conversations and
interrupts any ongoing execution. It does not undo file changes already made.

In a multi-folder workspace, use **OpenCode Prompt GUI: Choose Folder** to change
folders. The interface follows the editor language: French for French locales,
English otherwise.

## Security and privacy

The extension communicates with the local OpenCode service. Depending on your
OpenCode configuration and model provider, your messages and project content may
be sent to that provider. Review the provider's terms before use.
Attached files and terminal output are included in the prompt sent to the
selected model. Terminal capture starts only after you request it and does not
read previous commands.

OpenCode may read and modify files or execute commands according to its
configuration and granted permissions. Review each permission request before
approving it.

## Limitations

- The 100 most recent root conversations for the folder are listed.
- Attachments are limited to eight items and 1 MB per dropped file.
- Terminal capture requires shell integration and can only attach output from
  a command started after capture is requested.
- Model variants and interactive forms are not yet supported.
- Completed responses render safe Markdown with highlighting for supported
  code languages. A listed model may require provider authentication.
- Dragging files from the VS Code Explorer directly into the chat webview is
  blocked by an upstream VS Code regression in 1.140+ (Electron 43.7.3+):
  internal drags never reach cross-site webview iframes, even with Shift
  ([microsoft/vscode#339036](https://github.com/microsoft/vscode/issues/339036),
  [#339278](https://github.com/microsoft/vscode/issues/339278)). The webview
  Explorer-URI handlers in `media/chat.js` stay in place for when
  [microsoft/vscode#344153](https://github.com/microsoft/vscode/pull/344153)
  ships. Until then, drop workspace files on **OpenCode Context** in the
  Explorer, or hold **Shift** while dragging files from the system file manager.

## Development and local package

[`src/extension.ts`](src/extension.ts) owns the panel lifecycle. The
[controller](src/chatController.ts) coordinates commands and execution state,
the [OpenCode gateway](src/openCodeGateway.ts) handles SDK calls and reconnection,
and the [template](src/chatWebview.ts) owns webview assets and CSP. Both sides
validate incoming [protocol messages](media/chatProtocol.js). The
[transcript merge](media/transcriptState.js) runs independently of the DOM.
The [workspace context](src/workspaceContext.ts) and
[one-shot terminal capture](src/terminalOutput.ts) isolate IDE APIs.

With Node.js 22 or newer:

```bash
npm ci
npm test
npm run package
```

Before release, run `npm run test:vsix` on a graphical Linux desktop with
VS Code and OpenCode 2.3.2 installed. The test installs the VSIX in a temporary
profile, loads the isolated service's catalog before opening the panel, and
compares the displayed models with the enabled chat models without sending a prompt.

Install the resulting `.vsix` in VSCodium using **Extensions: Install from
VSIX...** in the Command Palette. To start a development window, open this
project in the editor and press F5.

## License

[MIT](LICENSE). Third-party notices are included in the package.
