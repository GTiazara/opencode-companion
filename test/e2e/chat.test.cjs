const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdtemp, mkdir, readFile, writeFile, rm } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { fileURLToPath } = require("node:url");
const { _electron } = require("playwright-core");

const serviceInfo = { version: "2.3.2", pid: process.pid };
const model = { providerID: "fixture", id: "chat" };
const sessionID = "ses_fixture";
const sessionPath = `/api/session/${sessionID}`;
const otherSessionID = "ses_history";
const permission = { id: "req_fixture", action: "read", resources: ["fixture.txt"] };
const replyPath = `${sessionPath}/permission/${permission.id}/reply`;
const partialAnswer = "Partial answer";
const savedAnswer = `${partialAnswer} continued while disconnected`;
const codeSample = "const enabled: boolean = true;\n";
const formattedAnswer = [
  savedAnswer, "**Formatted** [documentation](https://example.com) [blocked](command:fixture) src/fixture.ts:12 [source](src/fixture.ts#L12)",
  "<img src=\"https://example.com/image.png\"> ![remote image](https://example.com/image.png)",
  `\`\`\`typescript\n${codeSample}\`\`\``,
  ...Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`)
].join("\n\n");
const started = Date.now();
const tool = {
  type: "tool", id: "read_fixture", name: "read",
  state: { status: "completed", input: { file: "fixture.txt" }, content: [{ type: "text", text: "Fixture contents" }] }
};
async function removeTestRoot(directory, attempt = 0) {
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (error) {
    if (!["EBUSY", "EPERM"].includes(error.code) || attempt >= 5) throw error;
    await new Promise(resolve => setTimeout(resolve, 200));
    await removeTestRoot(directory, attempt + 1);
  }
}
async function waitForFileContent(filePath, expected) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const content = await readFile(filePath, "utf8");
      if (content === expected) return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(await readFile(filePath, "utf8"), expected);
}
async function waitForFileAbsent(filePath) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await readFile(filePath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await assert.rejects(readFile(filePath, "utf8"), { code: "ENOENT" });
}
const fixtureBeforeLines = Array.from({ length: 14 }, (_, index) => `const line${index + 1} = ${index + 1};`);
const fixtureAfterLines = fixtureBeforeLines.map((line, index) => index === 0 ? "const line1 = 2;" : line);
const fixtureReviewPatch = [
  "--- a/src/fixture.ts", "+++ b/src/fixture.ts", "@@ -1,14 +1,14 @@",
  `-${fixtureBeforeLines[0]}`, `+${fixtureAfterLines[0]}`,
  ...fixtureBeforeLines.slice(1).map(line => ` ${line}`)
].join("\n") + "\n";

function openCodeFixture() {
  const requests = [];
  const streams = new Set();
  const sessions = [];
  const messages = [];
  const permissions = [];
  const inbox = [];
  let running = false;
  const agents = [
    { id: "build", name: "Build", description: "Implement changes", mode: "primary", hidden: false },
    { id: "plan", name: "Plan", description: "Plan the work", mode: "primary", hidden: false }
  ];
  const models = [{ ...model, name: "Local test model", enabled: true }];
  const writeEvent = (stream, type, data) => {
    stream.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const route = `${request.method} ${url.pathname}`;
    let payload;
    if (request.method === "POST" || request.method === "PATCH") {
      request.setEncoding("utf8");
      let body = "";
      for await (const chunk of request) body += chunk;
      try {
        if (body) payload = JSON.parse(body);
      } catch {
        response.writeHead(400).end("Expected a JSON request");
        return;
      }
    }
    requests.push({ route, payload });
    const json = body => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    switch (route) {
      case "GET /api/info": return json(serviceInfo);
      case "GET /api/model": return json({ data: models });
      case "GET /api/model/default": return json({ data: model });
      case "GET /api/agent": return json({ data: agents });
      case "GET /api/command": return json({ data: [{ name: "review", description: "Review changes" }] });
      case "GET /api/session": return json({ data: sessions, cursor: {} });
      case "GET /api/session/active": return json({ data: running ? { [sessionID]: { type: "running" } } : {} });
      case `GET ${sessionPath}`: return json({ data: sessions[0] });
      case `GET ${sessionPath}/diff`:
        if (url.searchParams.get("from") !== "snapshot_before" || url.searchParams.get("to") !== "snapshot_after") {
          return response.writeHead(400).end("Expected response snapshot range");
        }
        if (url.searchParams.has("context")) {
          return json({ data: [
            { file: "src/fixture.ts", additions: 1, deletions: 1, status: "modified",
              patch: fixtureReviewPatch },
            { file: "src/block.ts", additions: 1, deletions: 1, status: "modified",
              patch: "--- a/src/block.ts\n+++ b/src/block.ts\n@@ -1,3 +1,3 @@\n first\n-old\n+new\n last\n" },
            { file: "src/nested/added.js", additions: 1, deletions: 0, status: "added",
              patch: "--- /dev/null\n+++ b/src/nested/added.js\n@@ -0,0 +1 @@\n+export const added = true;\n" }
          ] });
        }
        return json({ data: [{ file: "src/fixture.ts", additions: 1, deletions: 1, status: "modified",
          patch: "--- a/src/fixture.ts\n+++ b/src/fixture.ts\n@@ -1 +1 @@\n-const line1 = 1;\n+const line1 = 2;\n" }] });
      case `POST ${sessionPath}/revert/stage`:
        sessions[0].revert = { messageID: payload.messageID, snapshot: "snapshot_after" };
        return json({ data: sessions[0].revert });
      case `DELETE ${sessionPath}/revert`:
        delete sessions[0].revert;
        return response.writeHead(204).end();
      case "POST /api/session": {
        const session = { id: sessionID, title: "Test conversation", model: payload.model, agent: payload.agent };
        sessions.push(session);
        return json({ data: session });
      }
      case `POST ${sessionPath}/agent`:
        sessions[0].agent = payload.agent;
        for (const stream of streams) writeEvent(stream, "session.agent.selected", { sessionID, agent: payload.agent });
        response.writeHead(204).end();
        return;
      case `PATCH ${sessionPath}`:
        sessions[0].title = payload.title;
        response.writeHead(204).end();
        return;
      case `DELETE /api/session/${otherSessionID}`: {
        const index = sessions.findIndex(session => session.id === otherSessionID);
        if (index < 0) return response.writeHead(404).end();
        sessions.splice(index, 1);
        response.writeHead(204).end();
        return;
      }
      case `POST ${sessionPath}/prompt`:
        if (payload.delivery) {
          const item = { id: `queue_${inbox.length}`, type: "user", delivery: payload.delivery, payload: { text: payload.text } };
          inbox.push(item);
          for (const stream of streams) writeEvent(stream, "session.inbox.enqueued", { sessionID });
          return json({ data: item });
        }
        messages.push({
          id: `msg_user_${messages.length}`, type: "user", text: payload.text,
          files: payload.files?.map(file => {
            const inline = /^data:([^;]+);base64,(.*)$/.exec(file.uri);
            return {
              data: inline?.[2] ?? "",
              mime: inline?.[1] ?? "text/plain",
              source: file.source,
              ...(file.name ? { name: file.name } : {}),
              ...(file.description ? { description: file.description } : {}),
              ...(file.mention ? { mention: file.mention } : {})
            };
          })
        });
        running = true;
        for (const stream of streams) writeEvent(stream, "session.execution.started", { sessionID });
        return json({ data: {} });
      case `POST ${sessionPath}/command`: {
        const item = { id: `queue_${inbox.length}`, type: "user", delivery: payload.delivery,
          payload: { text: `/${payload.name} ${payload.text}`.trim() } };
        inbox.push(item);
        for (const stream of streams) writeEvent(stream, "session.inbox.enqueued", { sessionID });
        return response.writeHead(204).end();
      }
      case `GET ${sessionPath}/inbox`: return json({ data: inbox });
      case `DELETE ${sessionPath}/inbox/queue_0`:
        inbox.splice(inbox.findIndex(item => item.id === "queue_0"), 1);
        for (const stream of streams) writeEvent(stream, "session.inbox.cancelled", { sessionID });
        return response.writeHead(204).end();
      case `POST ${sessionPath}/interrupt`:
        running = false;
        messages.at(-1).time.completed = Date.now();
        messages.at(-1).content.at(-1).text = formattedAnswer;
        for (const stream of streams) writeEvent(stream, "session.execution.interrupted", { sessionID, reason: "user" });
        return json({ interrupted: true });
      case `GET ${sessionPath}/message`:
        return json({ data: url.searchParams.get("order") === "desc" ? [...messages].reverse() : messages, cursor: {} });
      case `GET ${sessionPath}/permission`: return json({ data: permissions });
      case `POST ${replyPath}`:
        permissions.length = 0;
        response.writeHead(204).end();
        return;
      case "GET /api/event":
        response.writeHead(200, { "content-type": "text/event-stream" });
        streams.add(response);
        response.once("close", () => streams.delete(response));
        writeEvent(response, "server.connected", {});
        return;
      default:
        response.writeHead(404).end(`Unexpected request: ${route}`);
    }
  });
  return {
    server, requests, sessions, models, messages, permissions,
    emit(type, data) {
      for (const stream of streams) writeEvent(stream, type, data);
    },
    disconnect() {
      for (const stream of streams) stream.end();
    },
    count: route => requests.filter(request => request.route === route).length
  };
}

test("the chat accepts Explorer and system file drops, restores and stops a turn, then copies and retries", { timeout: 90000 }, async t => {
  const fixture = openCodeFixture();
  const root = await mkdtemp(join(tmpdir(), "opencode-companion-e2e-"));
  const workspace = join(root, "workspace");
  const droppedFile = join(root, "notes.txt");
  const profile = join(root, "profile");
  const state = join(root, "state");
  let app;
  try {
    fixture.server.listen(0, "127.0.0.1");
    await once(fixture.server, "listening");
    await Promise.all([mkdir(workspace), mkdir(join(state, "opencode"), { recursive: true }), mkdir(join(profile, "User"), { recursive: true })]);
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "fixture.ts"), `${fixtureAfterLines.join("\n")}\n`);
    await writeFile(join(workspace, "src", "block.ts"), "first\nnew\nlast\n");
    await mkdir(join(workspace, "src", "nested"));
    await writeFile(join(workspace, "src", "nested", "added.js"), "export const added = true;\n");
    await Promise.all([
      writeFile(droppedFile, "dropped context"),
      writeFile(join(workspace, "explorer-context.txt"), "file from the Explorer"),
      writeFile(join(state, "opencode", "service.json"), JSON.stringify({
        ...serviceInfo, id: "test", url: `http://127.0.0.1:${fixture.server.address().port}`
      })),
      writeFile(join(profile, "User", "settings.json"), JSON.stringify({
        "telemetry.telemetryLevel": "off",
        "update.mode": "none",
        "workbench.enableExperiments": false,
        "workbench.startupEditor": "none",
        "window.dialogStyle": "custom",
        "workbench.colorTheme": process.env.VSCODE_TEST_THEME || "Dark Modern"
      }))
    ]);

    app = await _electron.launch({
      executablePath: process.env.VSCODE_EXECUTABLE || "/usr/share/code/code",
      env: { ...process.env, XDG_STATE_HOME: state },
      args: [
        workspace, `--extensionDevelopmentPath=${resolve(__dirname, "../..")}`,
        `--user-data-dir=${profile}`, `--extensions-dir=${join(root, "extensions")}`,
        "--disable-extensions", "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--locale=en"
      ],
      timeout: 15000
    });
    const window = await app.firstWindow({ timeout: 15000 });
    window.setDefaultTimeout(10000);
    const activityBar = window.locator(".activitybar");
    const chatIcon = activityBar.locator('a[aria-label^="OpenCode Prompt GUI"]');
    const chat = window.locator("iframe.webview").contentFrame().locator("iframe#active-frame").contentFrame();
    const input = chat.locator("#input");
    const status = chat.locator("#status");
    const chatModels = chat.locator("#models");
    const conversationTitle = chat.locator("#conversation-title");
    const agentPicker = chat.locator("#agent-picker");

    const explorerIcon = activityBar.locator('a[aria-label^="Explorer"]');
    await explorerIcon.waitFor({ timeout: 30000 });
    if (!await explorerIcon.evaluate(icon => icon.getAttribute("aria-selected") === "true" || icon.closest(".checked") !== null)) {
      await explorerIcon.click();
    }
    const explorerFile = window.getByRole("treeitem", { name: "explorer-context.txt", exact: true });
    const dropTarget = window.getByText("Drop files here to add to OpenCode", { exact: true });
    const dropHeader = window.locator(".pane-header").filter({ hasText: "OpenCode Context" });
    await dropHeader.waitFor();
    if (await dropHeader.getAttribute("aria-expanded") !== "true") await dropHeader.click();
    await explorerFile.dragTo(dropTarget);
    await chat.locator(".attachment-chip").getByText("@explorer-context.txt", { exact: true }).waitFor();
    assert.equal(await input.inputValue(), "");
    await status.getByText("Connected", { exact: true }).waitFor();
    assert.equal(await status.getAttribute("role"), "status");
    assert.equal(await chat.locator("#execution-status").getAttribute("role"), "status");
    assert.equal(await chat.locator("#attachment-status").getAttribute("role"), "status");
    assert.equal(await chat.locator("#messages").getAttribute("aria-label"), "Conversation");
    assert.equal(await chat.locator("#attachments").getAttribute("aria-label"), "Attached files");
    assert.equal(await chat.locator("#attachments").getAttribute("role"), "group");
    assert.equal(await chat.locator('[role="menu"], [role="menuitem"], [role="listbox"], [role="option"]').count(), 0);
    await chatModels.getByText("fixture / Local test model", { exact: true }).waitFor({ state: "attached" });
    assert.ok(await chat.locator("#form #models").count());
    await chat.locator("#agent-name").getByText("Build", { exact: true }).waitFor();
    const historyButton = chat.locator("#history-button");
    await historyButton.focus();
    await window.keyboard.press("Enter");
    await chat.locator("#history-menu[open]").waitFor();
    assert.equal(await historyButton.evaluate(element => getComputedStyle(element).outlineWidth), "2px");
    await window.keyboard.press("Escape");
    await chat.locator("#history-menu:not([open])").waitFor();
    assert.equal(await historyButton.evaluate(element => element === document.activeElement), true);
    await historyButton.click();
    await chat.locator("#history-menu[open]").waitFor();
    await chat.locator("#more-button").press("Enter");
    await chat.locator("#more-menu[open]").waitFor();
    assert.equal(await chat.locator("#history-menu[open]").count(), 0);
    await agentPicker.click();
    await chat.locator("#agent-menu[open]").waitFor();
    assert.equal(await chat.locator("#more-menu[open]").count(), 0);
    await chat.locator("#agent-list").getByRole("button", { name: /Plan/ }).click();
    await chat.locator("#form #mode-plan[aria-pressed=true]").waitFor();
    assert.equal(fixture.count("GET /api/session"), 1);
    assert.equal(fixture.count("GET /api/agent"), 1);
    assert.equal(fixture.count("GET /api/model"), 1);

    await input.fill("Review @src/fixture");
    const fileSuggestion = chat.getByRole("button", { name: "src/fixture.ts", exact: true });
    await fileSuggestion.waitFor();
    const attachButton = chat.locator("#attach-button");
    const contextMenu = chat.locator("#context-menu .popover-menu");
    await attachButton.click();
    await fileSuggestion.waitFor({ state: "hidden" });
    await contextMenu.waitFor();
    assert.ok(await contextMenu.evaluate(menu => {
      const { left, right, bottom } = menu.getBoundingClientRect();
      return left >= 0 && right <= window.innerWidth && bottom <= menu.closest("form").getBoundingClientRect().top
        && [...menu.querySelectorAll("button")].every(button => {
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
    }), "all context actions are reachable above the composer");
    await input.fill("Review @src/fixtur");
    await fileSuggestion.waitFor();
    await contextMenu.waitFor({ state: "hidden" });
    await fileSuggestion.click();
    await chat.locator(".attachment-chip").getByText("src/fixture.ts", { exact: true }).waitFor();
    assert.deepEqual(await input.evaluate(node => {
      let forwarded = false;
      const listener = () => { forwarded = true; };
      window.addEventListener("dragover", listener, true);
      const transfer = new DataTransfer();
      transfer.items.add(new File(["test"], "test.txt"));
      const event = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer });
      node.dispatchEvent(event);
      window.removeEventListener("dragover", listener, true);
      node.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
      return { prevented: event.defaultPrevented, forwarded };
    }), { prevented: true, forwarded: false });
    const cdp = await window.context().newCDPSession(window);
    try {
      const { x, y, width, height } = await input.boundingBox();
      const drag = { x: x + width / 2, y: y + height / 2, data: { items: [], files: [droppedFile], dragOperationsMask: 1 } };
      const dropHint = chat.getByText("Release to attach", { exact: true });

      const textDrag = { ...drag, data: { items: [{ mimeType: "text/plain", data: "not a file" }], dragOperationsMask: 1 } };
      await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...textDrag });
      await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...textDrag });
      assert.equal(await dropHint.isVisible(), false);
      await cdp.send("Input.dispatchDragEvent", { type: "dragCancel", ...textDrag });

      await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...drag });
      await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...drag });
      await dropHint.waitFor();
      assert.equal(await input.evaluate(node => getComputedStyle(node).outlineWidth), "2px");
      assert.equal(await chat.locator(".attachment-chip").getByText("notes.txt", { exact: true }).count(), 0);
      await cdp.send("Input.dispatchDragEvent", { type: "drop", ...drag });
      await dropHint.waitFor({ state: "hidden" });
    } finally {
      await cdp.detach();
    }
    await chat.locator(".attachment-chip").getByText("notes.txt", { exact: true }).waitFor();
    await input.press("Enter");
    const transcript = chat.locator("#messages");
    const alert = chat.locator("#error");
    await transcript.getByText("Review @src/fixture.ts", { exact: false }).or(alert.filter({ hasText: /\S/ })).first().waitFor();
    assert.equal(await alert.textContent(), "");
    const promptRequest = fixture.requests.find(({ route }) => route === `POST ${sessionPath}/prompt`);
    assert.equal(promptRequest.payload.text, "Review @src/fixture.ts");
    const explorerUri = promptRequest.payload.files[0].uri;
    const comparablePath = value => process.platform === "win32" ? value.toLowerCase() : value;
    assert.equal(comparablePath(fileURLToPath(explorerUri)), comparablePath(join(workspace, "explorer-context.txt")));
    assert.deepEqual(promptRequest.payload.files[0], {
      uri: explorerUri, source: { type: "uri", uri: explorerUri }, name: "explorer-context.txt"
    });
    const fixtureUri = promptRequest.payload.files[1].uri;
    assert.equal(comparablePath(fileURLToPath(fixtureUri)), comparablePath(join(workspace, "src", "fixture.ts")));
    assert.deepEqual(promptRequest.payload.files[1], {
      uri: fixtureUri,
      source: { type: "uri", uri: fixtureUri },
      name: "src/fixture.ts",
      mention: { start: 7, end: 22, text: "@src/fixture.ts" }
    });
    assert.equal(promptRequest.payload.files[2].name, "notes.txt");
    assert.equal(promptRequest.payload.files[2].source.type, "inline");
    assert.equal(promptRequest.payload.files[2].uri, `data:text/plain;base64,${Buffer.from("dropped context").toString("base64")}`);
    const creationRequests = fixture.requests.filter(({ route }) => route === "POST /api/session");
    assert.equal(creationRequests.length, 1);
    const directory = creationRequests[0].payload.location.directory;
    assert.equal(comparablePath(directory), comparablePath(workspace));
    assert.deepEqual(creationRequests[0].payload, { location: { directory }, model, agent: "plan" });

    fixture.permissions.push(permission);
    fixture.emit("permission.asked", { sessionID });
    const request = chat.locator("#permissions section").filter({ hasText: "fixture.txt" });
    await request.getByRole("button", { name: "Reject" }).click();
    await request.waitFor({ state: "detached" });
    assert.deepEqual(fixture.requests.filter(({ route }) => route === `POST ${replyPath}`), [
      { route: `POST ${replyPath}`, payload: { decision: "reject" } }
    ]);

    const stop = chat.getByRole("button", { name: "Stop" });
    await stop.waitFor();
    await input.fill("/rev");
    const commandSuggestion = chat.getByRole("button", { name: /\/review/ });
    await commandSuggestion.click();
    await input.fill("/review src");
    await input.press("Enter");
    await chat.locator("#inbox").getByText("Queue: /review src", { exact: true }).waitFor();
    assert.deepEqual(fixture.requests.find(({ route }) => route === `POST ${sessionPath}/command`).payload,
      { name: "review", text: "src", delivery: "queue" });
    const inboxRequests = fixture.count(`GET ${sessionPath}/inbox`);
    await chat.locator("#refresh").click();
    for (let i = 0; i < 100 && fixture.count(`GET ${sessionPath}/inbox`) <= inboxRequests; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(fixture.count(`GET ${sessionPath}/inbox`) > inboxRequests);
    await chat.locator("#inbox").getByText("Queue: /review src", { exact: true }).waitFor();
    await chat.locator("#inbox").getByRole("button", { name: "Cancel queued message" }).click();
    await chat.locator("#inbox").waitFor({ state: "hidden" });
    await input.fill("Change direction");
    await chat.getByRole("button", { name: "Steer", exact: true }).click();
    await chat.locator("#inbox").getByText("Steer: Change direction", { exact: true }).waitFor();
    assert.equal(fixture.requests.findLast(({ route }) => route === `POST ${sessionPath}/prompt`).payload.delivery, "steer");
    await chat.locator("#inbox").getByRole("button", { name: "Cancel queued message" }).click();
    await chat.locator("#inbox").waitFor({ state: "hidden" });
    const message = { sessionID, assistantMessageID: "msg_answer" };
    fixture.emit("session.status", {
      sessionID, status: { type: "retry", attempt: 2, message: "Rate limited", next: Date.now() + 1000 }
    });
    await chat.locator("#execution-status").getByText("Retrying — Retry 2: Rate limited", { exact: true }).waitFor();
    fixture.emit("session.status", { sessionID, status: { type: "busy" } });
    fixture.emit("session.reasoning.delta", { ...message, ordinal: 0, delta: "Provider summary" });
    await transcript.getByText("Provider summary", { exact: true }).waitFor();
    fixture.emit("session.reasoning.ended", { ...message, ordinal: 0, text: "Provider summary" });
    fixture.emit("session.tool.input.started", { ...message, id: tool.id, name: tool.name });
    fixture.emit("session.tool.called", { ...message, id: tool.id, input: tool.state.input });
    await transcript.getByText("read — Running", { exact: true }).waitFor();
    fixture.emit("session.tool.success", { ...message, id: tool.id, content: tool.state.content });
    const toolSummary = transcript.getByText("read — Succeeded", { exact: true });
    await toolSummary.click();
    await transcript.getByText("Fixture contents", { exact: true }).waitFor();
    assert.ok(await toolSummary.evaluate(summary => {
      const reference = document.createElement("span");
      reference.style.color = "var(--vscode-descriptionForeground)";
      document.body.append(reference);
      const matches = getComputedStyle(summary).color === getComputedStyle(reference).color;
      reference.remove();
      return matches;
    }), "tool summaries use the active editor theme");
    fixture.emit("session.text.delta", { ...message, ordinal: 0, delta: partialAnswer });
    await transcript.getByText(partialAnswer, { exact: true }).waitFor();
    fixture.disconnect();
    await status.getByText("Disconnected - retrying in 3 seconds", { exact: true }).waitFor();
    fixture.messages.push({
      id: "msg_answer", type: "assistant", time: { created: started }, content: [
        { type: "reasoning", text: "Provider summary", time: { completed: started } }, tool, { type: "text", text: savedAnswer }
      ]
    });
    await status.getByText("Connected", { exact: true }).waitFor();
    await transcript.getByText(savedAnswer, { exact: true }).waitFor();
    assert.equal(await transcript.getByText(savedAnswer, { exact: true }).count(), 1);
    await transcript.getByText("read — Succeeded", { exact: true }).waitFor();
    await chat.locator("#execution-time").getByText(/^Duration:/).waitFor();
    assert.equal(await transcript.locator("article").count(), 2);
    assert.equal(fixture.count("GET /api/event"), 2);
    await input.press("Escape");
    await chat.locator("#execution-status").getByText("Interrupted", { exact: true }).waitFor();
    await chat.getByRole("button", { name: "Send", exact: true }).waitFor();
    await transcript.locator(".markdown p").getByText(savedAnswer, { exact: true }).waitFor();
    assert.equal(fixture.count(`POST ${sessionPath}/interrupt`), 1);
    await chat.locator("#form #mode-build").click();
    await chat.locator("#agent-name").getByText("Build", { exact: true }).waitFor();
    await chat.locator("#form #mode-build[aria-pressed=true]").waitFor();
    assert.equal(fixture.count(`POST ${sessionPath}/agent`), 1);
    const markdown = transcript.locator(".markdown");
    await markdown.locator("strong").getByText("Formatted", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await markdown.getByRole("link").count(), 3);
    assert.equal(await markdown.getByRole("link").first().getAttribute("href"), "https://example.com/");
    const sourceLink = markdown.locator('a[href="#"]').filter({ hasText: "src/fixture.ts:12" });
    await sourceLink.click();
    await window.locator(".tab[aria-label*='fixture.ts']").waitFor();
    assert.match(await markdown.textContent(), /<img src=/);
    assert.equal(await markdown.locator("img").count(), 0);
    const code = markdown.locator("pre code");
    assert.equal(await code.locator(".token.keyword").first().textContent(), "const");
    assert.equal(await code.textContent(), codeSample);
    const assertClipboard = async (button, expected) => {
      await button.click();
      await chat.locator("#copy-status").getByText("Copied to clipboard", { exact: true }).waitFor({ state: "attached" });
      assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), expected);
    };
    await assertClipboard(markdown.getByRole("button", { name: "Copy code" }), codeSample);
    await assertClipboard(transcript.locator(".message-assistant").getByRole("button", { name: "Copy message" }), formattedAnswer);

    fixture.messages.at(-1).snapshot = {
      start: "snapshot_before", end: "snapshot_after", files: ["src/fixture.ts", "src/block.ts", "src/nested/added.js"]
    };
    await chat.getByRole("button", { name: "Refresh", exact: true }).click();
    await transcript.getByText("Changed files", { exact: true }).click();
    await transcript.getByRole("button", { name: "src/fixture.ts (+1 / −1)" }).click();
    await window.locator(".tab[aria-label*='OpenCode diff']").waitFor();
    await chat.locator("#review-button").click();
    await chat.locator("#review-menu[open]").waitFor();
    await chat.locator("#review-files").getByText("src", { exact: true }).click();
    await chat.getByRole("button", { name: "src/fixture.ts: Open file diff", exact: true }).waitFor();
    await chat.locator("#review-files").getByText("nested", { exact: true }).click();
    await chat.getByRole("button", { name: "src/nested/added.js: Open file diff", exact: true }).waitFor();
    await chat.getByRole("button", { name: "Open all complete diffs", exact: true }).click();
    const multiDiffTab = window.locator(".tab[aria-label*='OpenCode changes']");
    await multiDiffTab.waitFor();
    assert.match(await multiDiffTab.getAttribute("aria-label"), /3 files/);
    await chat.locator("#review-button").click();
    await chat.locator("#review-menu[open]").waitFor();
    await chat.locator("#review-files details.review-folder").first().evaluate(folder => { folder.open = true; });
    const reviewDialog = window.locator(".monaco-dialog-box");
    const undoFixture = chat.locator('#review-files button[aria-label="Undo file changes: src/fixture.ts"]');
    await undoFixture.scrollIntoViewIfNeeded();
    await undoFixture.click();
    await reviewDialog.getByRole("button", { name: "Undo changes", exact: true }).click();
    await window.waitForTimeout(250);
    await window.keyboard.press("Control+s");
    await waitForFileContent(join(workspace, "src", "fixture.ts"), `${fixtureBeforeLines.join("\n")}\n`);
    await window.keyboard.press("Control+z");
    await window.keyboard.press("Control+s");
    await waitForFileContent(join(workspace, "src", "fixture.ts"), `${fixtureAfterLines.join("\n")}\n`);
    await chat.locator("#review-files details.review-folder").first().evaluate(folder => { folder.open = true; });
    const undoBlock = chat.locator('#review-files button[aria-label="Undo block changes: src/block.ts (+1 / −1)"]');
    await undoBlock.click();
    await reviewDialog.getByRole("button", { name: "Undo changes", exact: true }).click();
    await window.waitForTimeout(250);
    await window.keyboard.press("Control+s");
    await waitForFileContent(join(workspace, "src", "block.ts"), "first\nold\nlast\n");
    await window.keyboard.press("Control+z");
    await window.keyboard.press("Control+s");
    await waitForFileContent(join(workspace, "src", "block.ts"), "first\nnew\nlast\n");
    await chat.locator("#review-files details.review-folder").first().evaluate(folder => { folder.open = true; });
    await chat.locator("#review-files details.review-folder").nth(1).evaluate(folder => { folder.open = true; });
    const undoAddedBlock = chat.locator(
      '#review-files button[aria-label="Undo block changes: src/nested/added.js (+1 / −0)"]'
    );
    await undoAddedBlock.click();
    await reviewDialog.getByRole("button", { name: "Undo changes", exact: true }).click();
    try {
      await waitForFileAbsent(join(workspace, "src", "nested", "added.js"));
    } catch (error) {
      throw new Error(`${error.message}; review error: ${await chat.locator("#error").textContent()}`);
    }
    const restoreAddedFile = chat.locator(
      '#review-files button[aria-label="Restore file changes: src/nested/added.js"]'
    );
    await restoreAddedFile.waitFor({ state: "attached" });
    const srcReviewFolder = chat.locator("#review-files details.review-folder").first();
    await srcReviewFolder.evaluate(folder => { folder.open = true; });
    await srcReviewFolder.locator("details.review-folder").first().evaluate(folder => { folder.open = true; });
    const addedFilePath = join(workspace, "src", "nested", "added.js");
    await writeFile(addedFilePath, "user file\n");
    await restoreAddedFile.click();
    await reviewDialog.getByRole("button", { name: "Restore changes", exact: true }).click();
    await chat.getByText("This file changed after the review undo; it was not restored.", { exact: true }).waitFor();
    assert.equal(await readFile(addedFilePath, "utf8"), "user file\n");
    await rm(addedFilePath);
    await chat.locator("#review-files details.review-folder").first().evaluate(folder => { folder.open = true; });
    await chat.locator("#review-files details.review-folder").first()
      .locator("details.review-folder").first().evaluate(folder => { folder.open = true; });
    await restoreAddedFile.click();
    await reviewDialog.getByRole("button", { name: "Restore changes", exact: true }).click();
    await waitForFileContent(addedFilePath, "export const added = true;\n");
    await explorerIcon.click();
    await chatIcon.click();
    const undo = chat.getByRole("button", { name: "Undo last turn's changes", exact: true });
    const restore = chat.getByRole("button", { name: "Restore last turn's changes", exact: true });
    const turnDialog = window.locator(".monaco-dialog-box");
    await undo.click();
    await turnDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(fixture.count(`POST ${sessionPath}/revert/stage`), 0);
    await undo.click();
    await turnDialog.getByRole("button", { name: "Undo changes", exact: true }).click();
    await restore.click();
    await turnDialog.getByRole("button", { name: "Restore changes", exact: true }).click();
    await undo.waitFor();
    assert.deepEqual(fixture.requests.find(request => request.route === `POST ${sessionPath}/revert/stage`).payload,
      { messageID: fixture.messages[0].id, files: true });
    assert.equal(fixture.count(`DELETE ${sessionPath}/revert`), 1);

    await input.fill("Keep this draft");
    const listsBeforeHide = fixture.count("GET /api/session");
    await activityBar.locator('a[aria-label^="Explorer"]').click();
    await input.waitFor({ state: "hidden" });
    assert.equal(fixture.count("GET /api/session"), listsBeforeHide);
    fixture.sessions[0].title = "Renamed outside VS Code";
    fixture.sessions.push({ id: otherSessionID, title: "Older conversation", model });
    fixture.models[0].name = "Updated test model";
    await chatIcon.click();
    await conversationTitle.getByText("Renamed outside VS Code", { exact: true }).waitFor({ state: "attached" });
    await chatModels.getByText("fixture / Updated test model", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await conversationTitle.textContent(), "Renamed outside VS Code");
    assert.equal(await chatModels.inputValue(), JSON.stringify([model.providerID, model.id]));
    assert.equal(await input.inputValue(), "Keep this draft");
    await transcript.locator(".markdown p").getByText(savedAnswer, { exact: true }).waitFor();
    assert.equal(fixture.count("GET /api/session"), listsBeforeHide + 1);
    await chat.locator("#history-button").click();
    await chat.getByRole("button", { name: "Renamed outside VS Code", exact: true }).click();
    assert.equal(await conversationTitle.textContent(), "Renamed outside VS Code");

    fixture.models[0].name = "Manually refreshed model";
    await chat.locator("header").getByRole("button", { name: "Refresh", exact: true }).click();
    await chatModels.getByText("fixture / Manually refreshed model", { exact: true }).waitFor({ state: "attached" });
    assert.equal(fixture.count("GET /api/session"), listsBeforeHide + 2);
    assert.equal(await input.inputValue(), "Keep this draft");

    await chat.locator("#more-button").click();
    await chat.getByRole("button", { name: "Rename conversation" }).waitFor();
    await chat.getByRole("button", { name: "Delete selected conversation" }).waitFor();

    await chat.locator("#history-button").click();
    const history = chat.locator("#history-list");
    assert.equal(await history.getByRole("button", { name: /^Delete conversation: / }).count(), 2);
    const remove = history.getByRole("button", { name: "Delete conversation: Older conversation", exact: true });
    const dialog = window.locator(".monaco-dialog-box");
    const removeRoute = `DELETE /api/session/${otherSessionID}`;
    await remove.press("Enter");
    await dialog.getByText('Delete "Older conversation"?', { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(fixture.count(removeRoute), 0);
    await remove.click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await remove.waitFor({ state: "detached" });
    assert.equal(fixture.count(removeRoute), 1);
    assert.equal(fixture.count(`GET /api/session/${otherSessionID}/message`), 0);
    await history.getByRole("button", { name: "Renamed outside VS Code", exact: true }).waitFor();
    assert.equal(await conversationTitle.textContent(), "Renamed outside VS Code");
    await transcript.locator(".markdown p").getByText(savedAnswer, { exact: true }).waitFor();
    await input.press("Escape");

    await chat.getByRole("button", { name: "Retry last request" }).click();
    await stop.waitFor();
    assert.equal(await input.inputValue(), "Keep this draft");
    const normalPrompts = fixture.requests.filter(({ route, payload }) => route === `POST ${sessionPath}/prompt` && !payload.delivery);
    assert.deepEqual(normalPrompts.map(({ payload }) => payload.text),
      ["Review @src/fixture.ts", "Review @src/fixture.ts"]);
    assert.deepEqual(normalPrompts[1].payload.files, promptRequest.payload.files);
    await transcript.evaluate(node => { node.scrollTop = 0; });
    const jump = chat.getByRole("button", { name: "Jump to latest" });
    await jump.waitFor();
    fixture.emit("session.text.delta", { sessionID, assistantMessageID: "msg_retry", ordinal: 0, delta: "New response" });
    await transcript.getByText("New response", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await transcript.evaluate(node => node.scrollTop), 0);
    await jump.click();
    assert.ok(await transcript.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop <= 24));

    const benchmarkMessages = Array.from({ length: 1000 }, (_, index) => index % 2 === 0
      ? { id: `perf_user_${index}`, role: "user", text: `Review update ${index}: preserve the current behavior.` }
      : { id: `perf_assistant_${index}`, role: "assistant", parts: [{
        type: "text", ordinal: 0, text: `Update ${index}: **verified behavior** remains unchanged.`, complete: true
      }] });
    const renderSnapshot = messages => transcript.evaluate((_, items) => {
      const start = performance.now();
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "messages", sessionID: "ses_fixture", messages: items, changeIDs: [] }
      }));
      return performance.now() - start;
    }, messages);
    const renderTime = await renderSnapshot(benchmarkMessages);
    const refreshTime = await renderSnapshot(benchmarkMessages);
    t.diagnostic(`Rendered 1,000 transcript messages in ${renderTime.toFixed(2)} ms; refreshed in ${refreshTime.toFixed(2)} ms.`);
    assert.ok(await transcript.locator("article").count() >= benchmarkMessages.length);
    assert.equal(await alert.textContent(), "");
  } catch (error) {
    t.diagnostic(`OpenCode fixture requests: ${JSON.stringify(fixture.requests)}`);
    throw error;
  } finally {
    try {
      await app?.close();
    } finally {
      fixture.server.close();
      fixture.server.closeAllConnections();
      await removeTestRoot(root);
    }
  }
});
