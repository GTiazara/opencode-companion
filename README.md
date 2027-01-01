# OpenCode Prompt GUI

English | [Français](README.fr.md)

OpenCode Prompt GUI adds an OpenCode chat to the VS Code and VSCodium sidebar.
This community extension is not affiliated with OpenCode.

## Requirements

**The extension alone is not enough.** Install the OpenCode CLI (stable
version 2.0.0 or newer) and start its local service. The extension can
optionally start a supervised local service (disabled by default) and stop it
cleanly; otherwise start the service yourself. Use VS Code or VSCodium
compatible with VS Code API 1.102 or newer.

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
If the version is 1.x, install v2. The API is experimental. The earliest
verified compatible service is OpenCode 2.0.0: its basic smoke test passed on
VS Code 1.151.0 and VSCodium 1.143.7. The full optional-API test passed with
OpenCode 2.3.2 and VS Code 1.151.0; the basic test also passed with OpenCode
2.6.3 and VS Code 1.151.0. Other combinations are not verified.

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

### Service and diagnostics

Run **OpenCode Prompt GUI: Start or Check Service** from the Command Palette
to see whether a compatible service is running, its version and endpoint, and
the CLI version. The command can start a local service or open the CLI install
guide. **Show Diagnostics** writes the extension, SDK, CLI and service versions,
observed optional API support, endpoint and event-stream state to the
**OpenCode Prompt GUI** Output channel; choose **Copy diagnostics** to share it.

While connected, the power button in the chat header next to the status line
shows whether the service is running and lets you start or stop the managed local
service without leaving the panel. Stopping asks for confirmation because active
conversations are interrupted; the chat then clears its client and event stream
and stays stopped until you start the service again. The button shares its start,
stop, confirmation and troubleshooting actions with the Command Palette commands
and stays in sync after either route ran or when the panel reopens. With a custom
endpoint configured, the button is disabled and explains that the extension cannot
start or stop that service. Errors offer install guide and diagnostic actions.

When connecting, the extension probes optional OpenCode APIs. A localized notice
warns when the running service version has not been tested with this extension
(tested versions are 2.0.x to 2.3.x; newer stable versions still connect) or when
optional features such as interactive forms, diffs or the message queue are
unavailable. The notice clears when the situation resolves or the service stops,
and the diagnostic report includes the observed optional API support.

Open **Settings** and search for `opencodeCompanion` to configure the CLI path,
an optional HTTP(S) endpoint, automatic service startup, default model and
agent, notifications for completed responses and waiting conversations,
automatic or on-demand diff loading, and
whether a service started by the extension should stop when the editor closes.
Automatic startup and shutdown are off by default. A custom endpoint is connected directly
and cannot be started or stopped by the extension. The CLI path accepts an
executable or a `.cmd`/`.bat` launcher; leave it empty to use `opencode` from
your `PATH`. Managed startup uses an ephemeral local port so it can coexist
with other OpenCode instances. To fix a provider authentication error, run
`opencode auth login` in a terminal and retry the request.

## Usage

1. Install the extension and open a trusted workspace folder, locally, remotely
   (Remote-SSH, WSL or Dev Containers) or in a virtual workspace.
2. Click **OpenCode Prompt GUI** in the sidebar, or run **OpenCode Prompt GUI:
   Open Chat** from the Command Palette.
3. Choose an agent from the header button. The composer's **Build** and
   **Plan** shortcuts change the same selection when those modes are available.
   Select the model in the composer as well. When a model exposes variants,
   each variant is listed after the base model and shown as
   `provider / model (variant)`. The selected variant is kept when creating,
   switching or restoring conversations, in session model events, and as the
   fallback model; the `defaultModel` setting chooses the base model and its
   default variant.
4. Use **History** to find conversations. Rows with a pending permission request
   or question in another conversation show an **Action required** badge. Use
   **Show archived conversations** to browse archived conversations and
   **Load more conversations** when OpenCode reports another page. Each row has
   a trash button that deletes the conversation after confirmation without
   opening it; archived rows also offer an unarchive button. The **⋯** menu lets
   you rename, archive or unarchive, or delete the selected conversation. The
   **↻** button refreshes conversations and models; **+** starts a new
   conversation. Only one menu can be open at a time.
   Enter sends; Shift+Enter adds a line; Escape closes the open menu or stops
   the current response.

OpenCode, not this extension, loads project instructions and skills. Put
project guidance in `AGENTS.md` at the workspace root; OpenCode can also load
nested instruction files as it explores those areas. Project skills are
discovered from `.agents/skills/<skill-id>/SKILL.md` or
`.opencode/skills/<skill-id>/SKILL.md` and loaded by OpenCode when relevant.
The documented compatibility directory is `.agents` (plural); configure a
different directory such as `.agent/skills` in OpenCode's `skills` setting.
See the OpenCode docs for [instructions](https://opencode.ai/docs/instructions/)
and [skills](https://opencode.ai/docs/skills/).

When an agent pauses for a structured question, the extension shows its form
above the conversation. Fill in the requested fields and choose **Submit
answers** to continue, or **Cancel question** to dismiss it. Pending questions
are restored when you reopen the conversation. Services without the OpenCode
session form API continue to work without interactive forms.

When OpenCode asks for permission, choose **Allow once**, **Always allow in this
session**, **Always allow in this workspace**, or **Reject**. Session rules are
saved on the conversation and workspace rules ask OpenCode to always allow the
action. If the connected service lacks the required API, the action is refused
with a localized message. A request or question waiting in a conversation that
is not selected shows **Action required** in the history and, when notifications
are enabled, can open that conversation from the notification without
disrupting the active response.

When OpenCode provides snapshots, a compact changed-files panel stays above the
composer with the file count, total added and removed lines, and each file's
status, folder, +/− counts, reviewed state, undo/restore and open-diff actions.
Use its header to collapse or expand it, **Keep all** to mark every file and
block as reviewed, and **Open diffs** to open all complete diffs. The panel loads
in the background and stays hidden if the diff API is unavailable. Expand
**Changed files** beneath a response to see counts for that response only. Use
**Review conversation changes** to browse the cumulative file tree, open complete
diffs in VS Code's native multi-file editor, and mark files or blocks as
reviewed. Review decisions are kept separately for each conversation and
workspace.

In a trusted workspace, **Undo file changes** and **Undo block changes** restore
the selected content after confirmation. For text edits, Ctrl+Z in the editor
reverses the action. VS Code does not put file creation and deletion operations
on the same Ctrl+Z stack: after undoing one, use **Restore file changes** in the
review to reinstate the prior state. This action is temporary and will not
overwrite a file that has appeared or changed in the meantime. Before each
action, the extension checks the current content, including unsaved editor
contents, and refuses if it no longer matches the expected state. Incomplete
or non-text diffs remain listed but cannot be opened or undone. Save open
files and back up your own changes before reviewing.
The staged revert state and pending review restores are saved in VS Code's
workspace state for the folder and restored when the extension restarts.
Corrupt or obsolete entries are cleared with a localized message, and a restore
that can no longer be applied safely is refused explicitly.

For tracked files, the conversation review depends on OpenCode snapshots and complete
text diffs. The existing **Changed files** view remains scoped to a single response;
the conversation review aggregates changes across the conversation.

The review also tracks files ignored by `.gitignore` in Git repositories, without
relying on OpenCode snapshots. In a workspace inside a Git repository, the extension
takes a bounded in-memory snapshot before each turn sent from the panel and compares
it when the turn ends. Ignored files appear in the quick review, conversation review
and per-response lists with an **Ignored by Git** badge. Text files can be opened in
the diff view, reviewed and undone or restored like other changes when they were only
modified by consecutive captured turns. Binary, non-UTF-8, oversized or discontinuous
changes remain listed but cannot be undone safely. The snapshot is bounded (200 files,
100 per directory, 4,000 visited entries, 512 KiB per file and 8 MiB of stored text)
and skips `.git`, `.hg`, `.svn`, `node_modules` and symbolic links.

This ignored-file history is kept in memory and is lost when the extension reloads.
Only turns sent from the extension are captured, including queued or steered messages
once delivered. OpenCode's **Undo last turn's changes** does not restore ignored files;
use the review actions instead. Outside a Git repository or when Git is unavailable,
ignored files are not tracked.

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
eight items and 1 MB per dropped file. Each conversation keeps its own draft
and attachments, saved in workspace state, restored after closing or reopening
the panel, and cleared after a successful send or when the conversation is
deleted.

To attach terminal output, choose **Attach terminal output**, then run a
command in the active integrated terminal. This one-shot capture requires shell
integration and includes only the next command's output (up to 20,000
characters, with a 60-second timeout). Relative source references such as
`src/app.ts:12` in responses are clickable and open the file at that line within
the selected workspace.

Deletion is permanent in OpenCode: it also deletes child conversations and
interrupts any ongoing execution. It does not undo file changes already made.

Type in the **History** search field to find conversations by title. The
**⋯** menu also lets you work with the selected conversation:
- **Fork** copies the conversation into a new one.
- **Compact** asks OpenCode to summarize the conversation's context.
- **Export as Markdown** opens the conversation in a new unsaved editor,
  without reasoning or tool output.
- **Archive** removes it from recent history. The notification offers **Undo**,
  and archived conversations remain available under **Show archived
  conversations** where they can be opened or restored.

**Edit** on one of your messages creates a fork that stops just before it. It
then puts the message and its files back in the composer. The original
conversation is kept unchanged.

Below the status, the chat shows the conversation's tokens and cost. It also
shows the context size of the latest answer compared with the model's limit.
If the panel is hidden when a response ends, a notification can open the
conversation.

Remote-SSH, WSL, Dev Containers and virtual workspaces are supported. The
extension accepts every workspace folder scheme and follows the workspace in the
remote extension host. `file` and `vscode-remote` folders use filesystem paths;
virtual folders such as virtual repositories use VS Code's `workspace.fs` API and
URI-based confinement. Drafts, review decisions and pending restores are keyed by
folder URI for non-local schemes, and review diffs, undo and restore use
`workspace.fs` in virtual workspaces. Ignored-file Git snapshots apply only to
`file` and `vscode-remote` folders and are skipped in virtual workspaces.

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
approving it. **Always allow in this session** only saves the rule on the
selected conversation, while **Always allow in this workspace** replies with
OpenCode's workspace-wide always-allow decision; choose the narrower scope when
in doubt.

## Limitations

- History loads up to 100 recent or archived root conversations per page and
  offers **Load more conversations** when OpenCode reports another page.
- Attachments are limited to eight items and 1 MB per dropped file.
- Terminal capture requires shell integration and can only attach output from
  a command started after capture is requested.
- Keyboard navigation and visible focus have been checked in VS Code with the
  Dark Modern, Light Modern and High Contrast themes. This is not a screen-reader
  audit or a WCAG conformance claim.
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

[`src/extension.ts`](src/extension.ts) owns the panel lifecycle, the
[service manager](src/serviceManager.ts) owns service state and transitions, and
[shared service actions](src/serviceActions.ts) connect the Command Palette and
panel. The [controller](src/chatController.ts) coordinates commands and execution
state, the [OpenCode gateway](src/openCodeGateway.ts) handles SDK calls,
capabilities and reconnection, and the [template](src/chatWebview.ts) owns webview
assets and CSP. Both sides validate incoming
[protocol messages](media/chatProtocol.js). The
[transcript merge](media/transcriptState.js) runs independently of the DOM.
The [workspace context](src/workspaceContext.ts) and
[one-shot terminal capture](src/terminalOutput.ts) isolate IDE APIs.

With Node.js 22 or newer:

```bash
npm ci
npm test
npm run package
```

Before release, run `npm run test:vsix` on a graphical desktop with VS Code and
OpenCode installed. The `basic` profile checks service discovery, model listing
and a prompt. The default `full` profile installs the VSIX in a temporary
profile, starts an isolated OpenCode service and deterministic local model
fixture, and verifies project-specific `AGENTS.md` and `.agents/skills`
discovery and isolation across two workspaces, token usage, manual compaction,
and completion notification while the chat view is hidden. The full profile
was verified on Windows with OpenCode 2.3.2 and VS Code 1.151.0. This checks
OpenCode's discovery and delivery, not whether a real model follows the
instructions. No external model account or API key is needed.
The default `full` profile checks optional APIs. For the basic connection,
model-listing and prompt path, set `OPENCODE_TEST_PROFILE=basic` and
`OPENCODE_VERSION` to the exact server version. Set `VSCODE_CLI` and
`VSCODE_EXECUTABLE` to the editor's CLI and executable (for example, VSCodium's
`codium.cmd` and `VSCodium.exe`); `OPENCODE_EXECUTABLE` selects the OpenCode CLI.

Install the resulting `.vsix` in VSCodium using **Extensions: Install from
VSIX...** in the Command Palette. To start a development window, open this
project in the editor and press F5.

## License

[MIT](LICENSE). Third-party notices are included in the package.
