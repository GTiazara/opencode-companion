# OpenCode Prompt GUI

English | [Français](README.fr.md)

OpenCode Prompt GUI adds an OpenCode chat to the VS Code and VSCodium sidebar.
This community extension is not affiliated with OpenCode.

## Requirements

- VS Code or VSCodium compatible with VS Code API 1.102 or newer.
- An open, trusted local workspace folder.
- A local OpenCode service running **stable version 2.0.0 or newer**. Start it
  before opening the chat:

  ```bash
  opencode service start
  ```

- A model and, if required, a provider account or API key configured in
  OpenCode. To connect a provider, run `opencode auth login` in a terminal.
  Never share your keys in the chat.

The extension connects to the existing OpenCode service; it does not start,
restart or stop it. It uses the official 2.3.2 client. The OpenCode API is
experimental, so other service versions are not guaranteed to be compatible;
only version 2.3.2 has been tested.

## Usage

1. Install the extension and open a trusted local folder.
2. Click **OpenCode Prompt GUI** in the sidebar, or run **OpenCode Prompt GUI:
   Open Chat** from the Command Palette.
3. Choose a model and send a message. Enter sends the message; Shift+Enter
   inserts a new line. The **+** button creates a conversation.
4. Use the list at the top to find conversations. To delete one, select it,
   click the trash button and confirm.

While a response is running, **Stop** interrupts it in OpenCode and keeps the
partial response. The execution status is separate from the connection status.
Expand tool steps to inspect their activity, or expand the reasoning block
when the model provides one. Stopping does not undo file changes.

Completed answers render Markdown and highlight supported code blocks. Use
**Copy message** to copy the original text or **Copy code** for just a block.
Scroll up to read without being pulled back down; **Jump to latest** resumes
following. **Retry last request** sends the last text prompt again in the
same conversation without replacing the previous answer or clearing your draft.

Deletion is permanent in OpenCode: it also deletes child conversations and
interrupts any ongoing execution. It does not undo file changes already made.

In a multi-folder workspace, use **OpenCode Prompt GUI: Choose Folder** to change
folders. The interface follows the editor language: French for French locales,
English otherwise.

## Security and privacy

The extension communicates with the local OpenCode service. Depending on your
OpenCode configuration and model provider, your messages and project content may
be sent to that provider. Review the provider's terms before use.

OpenCode may read and modify files or execute commands according to its
configuration and granted permissions. Review each permission request before
approving it.

## Limitations

- The 100 most recent root conversations for the folder are listed.
- Attachments, model variants, interactive forms and detailed tool displays are
  not yet supported.
- Responses are shown as plain text. A listed model may require provider
  authentication.

## Development and local package

[`src/extension.ts`](src/extension.ts) owns the panel lifecycle. The
[controller](src/chatController.ts) coordinates commands and execution state,
the [OpenCode gateway](src/openCodeGateway.ts) handles SDK calls and reconnection,
and the [template](src/chatWebview.ts) owns webview assets and CSP. Both sides
validate incoming [protocol messages](media/chatProtocol.js). The
[transcript merge](media/transcriptState.js) runs independently of the DOM.

With Node.js 22 or newer:

```bash
npm ci
npm test
npm run package
```

Install the resulting `.vsix` in VSCodium using **Extensions: Install from
VSIX...** in the Command Palette. To start a development window, open this
project in the editor and press F5.

## License

[MIT](LICENSE). Third-party notices are included in the package.
