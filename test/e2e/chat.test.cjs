const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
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
const otherSessionPath = `/api/session/${otherSessionID}`;
const extraSessionID = "ses_third";
const archivedSessionID = "ses_archived";
const archivedOlderSessionID = "ses_archived_older";
const extraSessionIDs = new Set([extraSessionID, archivedSessionID, archivedOlderSessionID]);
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
const extraMessages = [
  { type: "user", id: "msg_extra", text: "Extra conversation" },
  { type: "assistant", id: "msg_extra_answer", time: { created: started, completed: started + 1 },
    content: [{ type: "text", text: "Extra response" }] }
];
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
const blockPath = "src/block.ts";
const originalBlock = "first\nnew\nmiddle\nafter\nlast\n";
const cumulativeBlock = { file: blockPath, status: "modified", additions: 2, deletions: 2,
  patch: "@@ -1,5 +1,5 @@\n first\n-old\n+new\n middle\n-before\n+after\n last\n" };
const earlierChanges = [
  { file: blockPath, status: "modified", additions: 1, deletions: 1,
    patch: "@@ -1,5 +1,5 @@\n first\n-old\n+new\n middle\n before\n last\n" },
  { file: "src/nested/added.js", additions: 1, deletions: 0, status: "added",
    patch: "--- /dev/null\n+++ b/src/nested/added.js\n@@ -0,0 +1 @@\n+export const added = true;\n" },
  { file: "src/gone.ts", status: "deleted", additions: 0, deletions: 1,
    patch: "@@ -1 +0,0 @@\n-export const gone = true;\n\\ No newline at end of file\n" },
  { file: "src/image.bin", status: "added", additions: 0, deletions: 0, patch: "" },
  { file: "src/partial.ts", status: "modified", additions: 1, deletions: 1,
    patch: "@@ -12 +12 @@\n-old\n+new\n" }
];
const latestChanges = [
  { file: "src/fixture.ts", additions: 1, deletions: 1, status: "modified", patch: fixtureReviewPatch },
  { file: blockPath, status: "modified", additions: 1, deletions: 1,
    patch: "@@ -1,5 +1,5 @@\n first\n new\n middle\n-before\n+after\n last\n" }
];

function openCodeFixture() {
  const requests = [];
  const queries = [];
  const streams = new Set();
  const sessions = [];
  const messages = [];
  const permissions = [];
  const forms = [];
  const inbox = [];
  let running = false;
  let missingDiff = 2;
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
    if (request.method === "GET") {
      queries.push({
        route, archived: url.searchParams.get("archived"), cursor: url.searchParams.get("cursor"),
        search: url.searchParams.get("search"), order: url.searchParams.get("order"), limit: url.searchParams.get("limit")
      });
    }
    const json = body => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    switch (route) {
      case "GET /api/info": return json(serviceInfo);
      case "GET /api/model": return json({ data: models });
      case "GET /api/model/default": return json({ data: model });
      case "GET /api/agent": return json({ data: agents });
      case "GET /api/command": return json({ data: [{ name: "review", description: "Review changes" }] });
      case "GET /api/session": {
        const archived = url.searchParams.get("archived") === "true";
        const search = (url.searchParams.get("search") ?? "").toLowerCase();
        const matching = sessions.filter(session => Boolean(session.archived) === archived &&
          (!search || (session.title ?? "").toLowerCase().includes(search)));
        const offset = Number(url.searchParams.get("cursor") ?? 0);
        const page = matching.slice(offset, offset + 2);
        const next = offset + 2 < matching.length ? String(offset + 2) : undefined;
        return json({ data: page, cursor: next ? { next } : {} });
      }
      case "GET /api/session/active": return json({ data: running ? { [sessionID]: { type: "running" } } : {} });
      case `GET ${sessionPath}`: return json({ data: sessions[0] });
      case `GET ${sessionPath}/diff`: {
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        if (Number(url.searchParams.get("context")) < 4000) return response.writeHead(400).end("Expected full context");
        if (from === "msg_earlier" && to === from) return json({ data: earlierChanges });
        if (from === "msg_user_0" && to === from) return json({ data: latestChanges });
        if (from === "msg_earlier" && to === "msg_user_0") {
          return json({ data: [cumulativeBlock, { ...cumulativeBlock, file: "user-only.ts" }] });
        }
        return response.writeHead(400).end("Expected inclusive user message IDs");
      }
      case `GET ${otherSessionPath}`: return json({ data: sessions.find(item => item.id === otherSessionID) });
      case `GET ${otherSessionPath}/inbox`: return json({ data: [] });
      case `GET ${otherSessionPath}/permission`:
        return json({ data: permissions.filter(item => item.sessionID === otherSessionID) });
      case `GET ${otherSessionPath}/message`: return json({ data: [
        { type: "user", id: "msg_other", text: "Different conversation" },
        { type: "assistant", id: "msg_other_answer", time: { created: started, completed: started + 1 },
          content: [{ type: "text", text: "Other response" }],
          snapshot: { start: "other_before", end: "other_after", files: [blockPath] } }
      ], cursor: {} });
      case `GET ${otherSessionPath}/diff`:
        if (missingDiff > 0) {
          missingDiff--;
          return response.writeHead(404).end("No diff API");
        }
        if (url.searchParams.get("from") !== "msg_other" || url.searchParams.get("to") !== "msg_other") {
          return response.writeHead(400).end("Expected this conversation's user ID");
        }
        return json({ data: [cumulativeBlock] });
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
        if ("title" in payload) sessions[0].title = payload.title;
        if ("archived" in payload) sessions[0].archived = payload.archived;
        if ("permissions" in payload) sessions[0].permissions = payload.permissions;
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
      case `GET ${sessionPath}/permission`:
        return json({ data: permissions.filter(item => !item.sessionID || item.sessionID === sessionID) });
      case `GET ${sessionPath}/form`: return json({ data: forms });
      case `POST ${replyPath}`:
        permissions.length = 0;
        response.writeHead(204).end();
        return;
      case `POST ${sessionPath}/form/agent_question/reply`:
        forms.splice(0, forms.length);
        for (const stream of streams) writeEvent(stream, "form.replied", { id: "agent_question", sessionID, answer: payload.answer });
        response.writeHead(204).end();
        return;
      case `DELETE ${sessionPath}/form/reconnect_question`:
        forms.splice(0, forms.length);
        for (const stream of streams) writeEvent(stream, "form.cancelled", { id: "reconnect_question", sessionID });
        response.writeHead(204).end();
        return;
      case "GET /api/event":
        response.writeHead(200, { "content-type": "text/event-stream" });
        streams.add(response);
        response.once("close", () => streams.delete(response));
        writeEvent(response, "server.connected", {});
        return;
      default: {
        const reply = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(url.pathname);
        if (request.method === "POST" && reply) {
          permissions.length = 0;
          response.writeHead(204).end();
          return;
        }
        const extra = /^\/api\/session\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
        if (extra && extraSessionIDs.has(extra[1])) {
          const target = sessions.find(item => item.id === extra[1]);
          if (!target) return response.writeHead(404).end();
          const sub = extra[2] ?? "";
          if (request.method === "GET" && !sub) return json({ data: target });
          if (request.method === "PATCH" && !sub) {
            if ("title" in payload) target.title = payload.title;
            if ("archived" in payload) target.archived = payload.archived;
            if ("permissions" in payload) target.permissions = payload.permissions;
            response.writeHead(204).end();
            return;
          }
          if (request.method === "GET" && sub === "message") {
            return json({ data: url.searchParams.get("order") === "desc" ? [...extraMessages].reverse() : extraMessages, cursor: {} });
          }
          if (request.method === "GET" && (sub === "inbox" || sub === "permission" || sub === "form")) {
            return json({ data: [] });
          }
          if (request.method === "GET" && sub === "diff") return json({ data: [] });
        }
        response.writeHead(404).end(`Unexpected request: ${route}`);
      }
    }
  });
  return {
    server, requests, queries, sessions, models, messages, permissions, forms,
    emit(type, data) {
      if (type === "session.execution.succeeded" || type === "session.execution.interrupted" ||
          type === "session.execution.failed") running = false;
      for (const stream of streams) writeEvent(stream, type, data);
    },
    disconnect() {
      for (const stream of streams) stream.end();
    },
    count: route => requests.filter(request => request.route === route).length
  };
}

test("chat handles file drops, interruption, cumulative review across conversations and retry", { timeout: 120000 }, async t => {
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
    await writeFile(join(workspace, "src", "block.ts"), originalBlock);
    await writeFile(join(workspace, "src", "image.bin"), Buffer.from([0, 1, 2]));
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
    await dropTarget.waitFor();
    await explorerFile.dragTo(dropTarget, { steps: 12 });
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

    const agentForm = { id: "agent_question", sessionID, title: "Choose an approach", fields: [
      { key: "approach", type: "string", title: "Approach", required: true,
        options: [{ value: "safe", label: "Safe" }, { value: "fast", label: "Fast" }] },
      { key: "rounds", type: "integer", title: "Rounds", required: true, minimum: 1, maximum: 3, default: 2 },
      { key: "includeDocs", type: "boolean", title: "Include documentation", default: false },
      { key: "docs", type: "string", title: "Documentation focus", required: true,
        when: [{ key: "includeDocs", op: "eq", value: true }] },
      { key: "unused", type: "string", title: "Unused detail", required: true,
        when: [{ key: "approach", op: "eq", value: "fast" }] },
      { key: "topics", type: "multiselect", title: "Topics", required: true, minItems: 1, maxItems: 3, custom: true,
        options: [{ value: "tests", label: "Tests" }, { value: "docs", label: "Docs" }] }
    ] };
    fixture.forms.push(agentForm);
    fixture.emit("form.created", { form: agentForm });
    const question = chat.locator("#forms .agent-question").filter({ hasText: "Choose an approach" });
    await question.waitFor();
    await question.getByLabel("Approach").selectOption("safe");
    await question.getByLabel("Rounds").fill("2");
    const includeDocs = question.getByLabel("Include documentation");
    assert.equal(await question.locator('.agent-question-field[data-key="docs"]').isVisible(), false);
    assert.equal(await question.locator('.agent-question-field[data-key="unused"]').isVisible(), false);
    await includeDocs.check();
    assert.equal(await question.locator('.agent-question-field[data-key="docs"]').isVisible(), true);
    assert.equal(await question.locator('.agent-question-field[data-key="unused"]').isVisible(), false);
    await question.getByLabel("Documentation focus").fill("getting started");
    await question.getByRole("button", { name: "Submit answers" }).click();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(fixture.count(`POST ${sessionPath}/form/agent_question/reply`), 0);
    assert.equal(await question.isVisible(), true);
    await question.getByLabel(/Topics.*Other/).waitFor();
    await question.getByLabel("Docs", { exact: true }).check();
    await question.locator('input[data-custom-for="topics"]').fill("release");
    const formListCount = fixture.count(`GET ${sessionPath}/form`);
    fixture.emit("form.created", { form: agentForm });
    for (let i = 0; i < 100 && fixture.count(`GET ${sessionPath}/form`) <= formListCount; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await question.getByLabel("Approach").inputValue(), "safe");
    assert.equal(await question.getByLabel("Rounds").inputValue(), "2");
    assert.equal(await question.getByLabel("Documentation focus").inputValue(), "getting started");
    assert.equal(await question.locator('input[data-custom-for="topics"]').inputValue(), "release");
    assert.equal(await question.getByLabel("Docs", { exact: true }).isChecked(), true);
    await question.getByRole("button", { name: "Submit answers" }).click();
    await question.waitFor({ state: "detached" });
    assert.deepEqual(fixture.requests.find(({ route }) => route === `POST ${sessionPath}/form/agent_question/reply`), {
      route: `POST ${sessionPath}/form/agent_question/reply`, payload: { answer: {
        approach: "safe", rounds: 2, includeDocs: true, docs: "getting started", topics: ["docs", "release"]
      } }
    });

    const stop = chat.getByRole("button", { name: "Stop", exact: true });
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
    fixture.forms.push({ id: "reconnect_question", sessionID, title: "Resume the pending question", fields: [{
      key: "note", type: "string", title: "Note", required: true
    }] });
    fixture.disconnect();
    await status.getByText("Disconnected - retrying in 3 seconds", { exact: true }).waitFor();
    fixture.messages.push({
      id: "msg_answer", type: "assistant", time: { created: started }, content: [
        { type: "reasoning", text: "Provider summary", time: { completed: started } }, tool, { type: "text", text: savedAnswer }
      ]
    });
    await status.getByText("Connected", { exact: true }).waitFor();
    await transcript.getByText(savedAnswer, { exact: true }).waitFor();
    const restoredQuestion = chat.locator("#forms .agent-question").filter({ hasText: "Resume the pending question" });
    await restoredQuestion.waitFor();
    await restoredQuestion.getByRole("button", { name: "Cancel question" }).click();
    await restoredQuestion.waitFor({ state: "detached" });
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

    const latestPrompt = fixture.messages[0];
    fixture.messages.unshift(
      { type: "user", id: "msg_earlier", text: "Prepare the first change" },
      { type: "assistant", id: "msg_earlier_answer", time: { created: started - 2, completed: started - 1 },
        content: [{ type: "text", text: "Earlier answer" }],
        snapshot: { start: "snapshot_first", end: "snapshot_before", files: earlierChanges.map(file => file.file) } },
      { type: "idle", id: "msg_idle" }
    );
    fixture.messages.at(-1).snapshot = {
      start: "snapshot_before", end: "snapshot_after", files: latestChanges.map(file => file.file)
    };
    await chat.getByRole("button", { name: "Refresh", exact: true }).click();
    await transcript.getByText("Earlier answer", { exact: true }).waitFor({ state: "attached" });
    const quick = chat.locator("#quick-review");
    await quick.waitFor();
    assert.equal(await quick.locator("#quick-review-summary").textContent(), "6 files changed");
    assert.deepEqual(await quick.locator("#quick-review-totals > span").allTextContents(), ["+5", "−5"]);
    assert.equal(await quick.locator(".quick-review-file").count(), 6);
    const quickFixture = quick.getByRole("button", { name: "src/fixture.ts: Open file diff (+1 / −1)", exact: true });
    assert.deepEqual(await quickFixture.locator(".quick-review-counts > span").allTextContents(), ["+1", "−1"]);
    assert.equal(await quick.locator(".quick-review-file-main").filter({ hasText: "image.bin" }).getAttribute("title"),
      "src/image.bin — No text diff is available.");
    await quick.getByRole("button", { name: "Undo file changes: src/fixture.ts", exact: true }).waitFor();
    const quickToggle = quick.locator("#quick-review-toggle");
    await quickToggle.click();
    assert.equal(await quick.locator("#quick-review-files").isHidden(), true);
    assert.equal(await quickToggle.getAttribute("aria-expanded"), "false");
    await quickToggle.click();
    await quick.locator("#quick-review-files").waitFor();
    await transcript.getByText("Changed files", { exact: true }).last().click();
    await transcript.getByRole("button", { name: "src/block.ts (+1 / −1)" }).waitFor();
    await transcript.getByRole("button", { name: "src/fixture.ts (+1 / −1)" }).click();
    await window.locator(".tab[aria-label*='OpenCode diff']").waitFor();
    const reviewButton = chat.locator("#review-button");
    const review = chat.locator("#review-files");
    const reviewAction = name => review.getByRole("button", { name, exact: true });
    const blockRow = review.locator(".review-file").filter({ hasText: "block.ts" });
    const reviewDialog = window.locator(".monaco-dialog-box");
    const confirmReview = async (name, confirmation = "Undo changes") => {
      await reviewAction(name).click();
      await reviewDialog.getByRole("button", { name: confirmation, exact: true }).click();
      await reviewDialog.waitFor({ state: "hidden" });
    };
    const focusEditor = async () => {
      await window.locator(".editor-group-container.active .monaco-editor:visible .view-lines .view-line")
        .first().click({ position: { x: 15, y: 7 } });
    };
    const saveEditor = async (name, expected) => {
      await window.locator(`.tab.active.dirty[aria-label*="${name}"]`).waitFor();
      await focusEditor();
      await window.keyboard.press("Control+s");
      await waitForFileContent(join(workspace, "src", name), expected);
    };
    const undoEditor = async () => {
      await focusEditor();
      await window.keyboard.press("Control+z");
    };
    const markFile = "Mark file as reviewed: src/block.ts";
    const reviewedFile = "Mark file as not reviewed: src/block.ts";
    const markBlock = "Mark block as reviewed: src/block.ts, Line 2 (+1 / −1)";
    const reviewedBlock = "Mark block as not reviewed: src/block.ts, Line 2 (+1 / −1)";
    await reviewButton.click();
    await chat.locator("#review-menu[open]").waitFor();
    await review.getByText("src", { exact: true }).click();
    await review.getByText("nested", { exact: true }).click();
    assert.equal(await review.locator(".review-file").count(), 6);
    assert.equal(await blockRow.count(), 1);
    assert.equal(await reviewAction("src/block.ts: Open file diff").textContent(), "block.ts (+2 / −2)");
    assert.equal(await blockRow.locator(".review-block").count(), 2);
    assert.equal(await review.getByText("Modified · Open file diff", { exact: true }).count(), 2);
    await review.getByText("Deleted · Open file diff", { exact: true }).waitFor();
    await review.getByText("Added · Open file diff", { exact: true }).waitFor();
    await review.getByText("Added · No text diff is available.", { exact: true }).waitFor();
    await review.getByText("Modified · The full diff is unavailable.", { exact: true }).waitFor();
    for (const name of ["src/image.bin", "src/partial.ts"]) {
      assert.equal(await reviewAction(`${name}: Open file diff`).isDisabled(), true);
      assert.equal(await reviewAction(`Undo file changes: ${name}`).count(), 0);
    }
    await reviewAction(markFile).click();
    await reviewAction(reviewedFile).waitFor();
    await quick.getByRole("button", { name: reviewedFile, exact: true }).waitFor();
    await reviewAction(markBlock).click();
    await reviewAction(reviewedBlock).waitFor();
    await reviewAction("src/nested/added.js: Open file diff").waitFor();
    await chat.getByRole("button", { name: "Open all complete diffs", exact: true }).click();
    const multiDiffTab = window.locator(".tab[aria-label*='OpenCode changes']");
    await multiDiffTab.waitFor();
    assert.match(await multiDiffTab.getAttribute("aria-label"), /4 files/);
    await reviewButton.click();
    await chat.locator("#review-menu[open]").waitFor();
    await confirmReview("Undo file changes: src/fixture.ts");
    await saveEditor("fixture.ts", `${fixtureBeforeLines.join("\n")}\n`);
    await undoEditor();
    await saveEditor("fixture.ts", `${fixtureAfterLines.join("\n")}\n`);
    const undoFirst = "Undo block changes: src/block.ts, Line 2 (+1 / −1)";
    await confirmReview(undoFirst);
    await saveEditor("block.ts", originalBlock.replace("new", "old"));
    await undoEditor();
    await saveEditor("block.ts", originalBlock);
    await focusEditor();
    await window.keyboard.press("Control+Home");
    await window.keyboard.press("ArrowDown");
    await window.keyboard.press("Shift+End");
    await window.keyboard.insertText("user edit");
    await window.locator('.tab.active.dirty[aria-label*="block.ts"]').waitFor();
    await confirmReview(undoFirst);
    await alert.getByText("This block changed after the agent's response; no changes were undone.", { exact: true }).waitFor();
    await confirmReview("Undo file changes: src/block.ts");
    await alert.getByText("This file changed after the agent's response; no changes were undone.", { exact: true }).waitFor();
    assert.equal(await readFile(join(workspace, "src", "block.ts"), "utf8"), originalBlock);
    await confirmReview("Undo block changes: src/block.ts, Line 4 (+1 / −1)");
    const editedBlock = originalBlock.replace("new", "user edit");
    await saveEditor("block.ts", editedBlock.replace("after", "before"));
    await undoEditor();
    await saveEditor("block.ts", editedBlock);

    const addedFilePath = join(workspace, "src", "nested", "added.js");
    const restoreAdded = "Restore file changes: src/nested/added.js";
    await confirmReview("Undo block changes: src/nested/added.js, Line 1 (+1 / −0)");
    await waitForFileAbsent(addedFilePath);
    await reviewAction(restoreAdded).waitFor();
    await writeFile(addedFilePath, "user file\n");
    await confirmReview(restoreAdded, "Restore changes");
    await chat.getByText("This file changed after the review undo; it was not restored.", { exact: true }).waitFor();
    assert.equal(await readFile(addedFilePath, "utf8"), "user file\n");
    await rm(addedFilePath);
    await confirmReview(restoreAdded, "Restore changes");
    await waitForFileContent(addedFilePath, "export const added = true;\n");
    const gone = join(workspace, "src", "gone.ts");
    await confirmReview("Undo file changes: src/gone.ts");
    await waitForFileContent(gone, "export const gone = true;");
    await confirmReview("Restore file changes: src/gone.ts", "Restore changes");
    await waitForFileAbsent(gone);
    await reviewAction("Undo file changes: src/gone.ts").waitFor();
    await reviewButton.click();
    assert.equal(await alert.textContent(), "");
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
      { messageID: latestPrompt.id, files: true });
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

    await historyButton.click();
    await chat.getByRole("button", { name: "Older conversation", exact: true }).click();
    await transcript.getByText("Other response", { exact: true }).waitFor();
    await quick.waitFor({ state: "hidden" });
    assert.equal(await alert.textContent(), "");
    await reviewButton.click();
    await review.getByText("File diffs are not available from this OpenCode service.", { exact: true }).waitFor();
    assert.equal(await input.isEnabled(), true);
    await reviewButton.click();
    await reviewButton.click();
    await review.getByText("src", { exact: true }).click();
    assert.equal(await review.locator(".review-file").count(), 1);
    await quick.waitFor();
    assert.equal(await quick.locator("#quick-review-summary").textContent(), "1 file changed");
    assert.deepEqual(await quick.locator("#quick-review-totals > span").allTextContents(), ["+2", "−2"]);
    await reviewAction(markFile).waitFor();
    await reviewAction(markBlock).waitFor();
    await historyButton.click();
    await chat.getByRole("button", { name: "Renamed outside VS Code", exact: true }).click();
    await transcript.getByText("Earlier answer", { exact: true }).waitFor({ state: "attached" });
    await quick.getByRole("button", { name: reviewedFile, exact: true }).waitFor();
    await reviewButton.click();
    await review.getByText("src", { exact: true }).click();
    await reviewAction(reviewedFile).waitFor();
    await reviewAction(reviewedBlock).waitFor();
    assert.equal(await review.locator(".review-file").count(), 6);
    const otherMessageRequests = fixture.count(`GET ${otherSessionPath}/message`);
    assert.equal(otherMessageRequests, 1);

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
    assert.equal(fixture.count(`GET ${otherSessionPath}/message`), otherMessageRequests);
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

    fixture.emit("session.execution.succeeded", { sessionID });
    await chat.getByRole("button", { name: "Send", exact: true }).waitFor();
    execFileSync("git", ["init", "-q"], { cwd: workspace });
    await writeFile(join(workspace, ".gitignore"), "ignored-review/\n");
    const promptCount = fixture.requests.filter(({ route }) => route === `POST ${sessionPath}/prompt`).length;
    await input.fill("Write ignored output");
    await input.press("Enter");
    for (let i = 0; i < 100 && fixture.requests.filter(({ route }) => route === `POST ${sessionPath}/prompt`).length <= promptCount; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await mkdir(join(workspace, "ignored-review"), { recursive: true });
    await writeFile(join(workspace, "ignored-review", "debug.log"), "first line\n");
    fixture.messages.push({
      id: "msg_ignored_answer", type: "assistant", time: { created: started + 10, completed: started + 20 },
      content: [{ type: "text", text: "Ignored output written" }]
    });
    fixture.emit("session.execution.succeeded", { sessionID });
    await transcript.getByText("Ignored output written", { exact: true }).waitFor();
    const ignoredQuick = quick.locator(".quick-review-file").filter({ hasText: "debug.log" });
    await ignoredQuick.waitFor();
    assert.equal(await ignoredQuick.locator(".ignored-badge").textContent(), "Ignored by Git");
    assert.deepEqual(await ignoredQuick.locator(".quick-review-counts > span").allTextContents(), ["+1", "−0"]);
    assert.equal(await quick.locator("#quick-review-summary").textContent(), "7 files changed");
    assert.equal(await ignoredQuick.getByRole("button", { name: "Undo file changes: ignored-review/debug.log", exact: true }).count(), 1);
    await reviewButton.click();
    await chat.locator("#review-menu[open]").waitFor();
    const ignoredFolder = review.locator(".review-folder").filter({ hasText: "ignored-review" });
    if (!await ignoredFolder.locator(".review-children").isVisible()) await ignoredFolder.locator("summary").click();
    const ignoredRow = ignoredFolder.locator(".review-file").filter({ hasText: "debug.log" });
    await ignoredRow.waitFor();
    assert.equal(await ignoredRow.locator(".ignored-badge").textContent(), "Ignored by Git");
    await ignoredRow.getByText("Added · Open file diff", { exact: true }).waitFor();
    assert.equal(await reviewAction("ignored-review/debug.log: Open file diff").locator(".ignored-badge").textContent(), "Ignored by Git");
    const openDiffsBefore = await window.locator(".tab[aria-label*='OpenCode diff']").count();
    await reviewAction("ignored-review/debug.log: Open file diff").click();
    await window.locator(".tab[aria-label*='OpenCode diff']").nth(openDiffsBefore).waitFor();
    await reviewButton.click();
    await chat.locator("#review-menu[open]").waitFor();
    await confirmReview("Undo file changes: ignored-review/debug.log");
    await waitForFileAbsent(join(workspace, "ignored-review", "debug.log"));
    await reviewAction("Restore file changes: ignored-review/debug.log").waitFor();
    await reviewButton.click();
    await quick.getByRole("button", { name: "Restore file changes: ignored-review/debug.log", exact: true }).waitFor();
    await reviewButton.click();
    await chat.locator("#review-menu[open]").waitFor();
    await confirmReview("Restore file changes: ignored-review/debug.log", "Restore changes");
    await waitForFileContent(join(workspace, "ignored-review", "debug.log"), "first line\n");
    await reviewAction("Undo file changes: ignored-review/debug.log").waitFor();

    const openHistory = async () => {
      if (!await chat.locator("#history-menu").evaluate(element => element.open)) await historyButton.click();
      await chat.locator("#history-menu[open]").waitFor();
    };
    if (await chat.locator("#history-menu").evaluate(element => element.open)) await historyButton.click();
    await input.fill("Draft for fixture @src/fixtur");
    const draftSuggestion = chat.getByRole("button", { name: "src/fixture.ts", exact: true });
    await draftSuggestion.waitFor();
    await draftSuggestion.click();
    await chat.locator(".attachment-chip").getByText("src/fixture.ts", { exact: true }).waitFor();
    const fixtureDraft = await input.inputValue();
    assert.equal(fixtureDraft, "Draft for fixture @src/fixture.ts ");
    await new Promise(resolve => setTimeout(resolve, 400));

    fixture.sessions.push(
      { id: otherSessionID, title: "Second recent", model },
      { id: extraSessionID, title: "Third recent", model },
      { id: archivedSessionID, title: "Archived conversation", model, archived: true },
      { id: archivedOlderSessionID, title: "Older archived", model, archived: true }
    );
    await chat.locator("header").getByRole("button", { name: "Refresh", exact: true }).click();
    await openHistory();
    await history.getByRole("button", { name: "Second recent", exact: true }).waitFor();
    assert.equal(await history.getByRole("button", { name: "Third recent", exact: true }).count(), 0);
    const loadMore = chat.getByRole("button", { name: "Load more conversations", exact: true });
    await loadMore.waitFor();
    assert.equal(await chat.locator("#history-note").isVisible(), true);
    await loadMore.click();
    await history.getByRole("button", { name: "Third recent", exact: true }).waitFor();
    await loadMore.waitFor({ state: "hidden" });
    assert.equal(await history.getByRole("button", { name: "Renamed outside VS Code", exact: true }).count(), 1);
    assert.equal(await history.getByRole("button", { name: "Second recent", exact: true }).count(), 1);
    const sessionQueries = fixture.queries.filter(query => query.route === "GET /api/session");
    assert.ok(sessionQueries.some(query => query.archived === "false" && query.cursor === null &&
      query.order === "desc" && query.limit === "100"));
    assert.ok(sessionQueries.some(query => query.archived === "false" && query.cursor === "2"));

    await history.getByRole("button", { name: "Second recent", exact: true }).click();
    await transcript.getByText("Other response", { exact: true }).waitFor();
    assert.equal(await input.inputValue(), "");
    assert.equal(await chat.locator(".attachment-chip").count(), 0);
    await input.fill("Second draft");
    await new Promise(resolve => setTimeout(resolve, 400));
    await openHistory();
    await history.getByRole("button", { name: "Renamed outside VS Code", exact: true }).click();
    await transcript.getByText("Earlier answer", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await input.inputValue(), fixtureDraft);
    await chat.locator(".attachment-chip").getByText("src/fixture.ts", { exact: true }).waitFor();
    assert.equal(await chat.locator(".attachment-chip").count(), 1);
    await input.fill("");
    await chat.getByRole("button", { name: "Remove attachment: src/fixture.ts", exact: true }).click();
    await chat.locator(".attachment-chip").waitFor({ state: "detached" });

    fixture.permissions.push({ id: "req_session", sessionID, action: "edit",
      resources: ["src/always.ts"], save: ["src/always.ts"] });
    fixture.emit("permission.asked", { sessionID });
    const sessionPermission = chat.locator("#permissions section").filter({ hasText: "src/always.ts" });
    await sessionPermission.waitFor();
    await sessionPermission.getByRole("button", { name: "Always allow in this session", exact: true }).click();
    await sessionPermission.waitFor({ state: "detached" });
    const sessionReplyRoute = `POST ${sessionPath}/permission/req_session/reply`;
    assert.deepEqual(fixture.requests.find(request => request.route === sessionReplyRoute).payload,
      { decision: "once" });
    const permissionPatch = fixture.requests.filter(request =>
      request.route === `PATCH ${sessionPath}` && request.payload?.permissions).at(-1);
    assert.deepEqual(permissionPatch.payload.permissions,
      [{ action: "edit", resource: "src/always.ts", effect: "allow" }]);
    fixture.permissions.push({ id: "req_workspace", sessionID, action: "bash",
      resources: ["echo ok"], save: ["echo ok"] });
    fixture.emit("permission.asked", { sessionID });
    const workspacePermission = chat.locator("#permissions section").filter({ hasText: "echo ok" });
    await workspacePermission.waitFor();
    await workspacePermission.getByRole("button", { name: "Always allow in this workspace", exact: true }).click();
    await workspacePermission.waitFor({ state: "detached" });
    const workspaceReplyRoute = `POST ${sessionPath}/permission/req_workspace/reply`;
    assert.deepEqual(fixture.requests.find(request => request.route === workspaceReplyRoute).payload,
      { decision: "always" });

    fixture.permissions.push({ id: "req_other", sessionID: otherSessionID, action: "read",
      resources: ["other.txt"] });
    fixture.emit("permission.asked", { sessionID: otherSessionID });
    await openHistory();
    const otherRow = history.locator(".history-row").filter({ hasText: "Second recent" });
    await otherRow.locator(".history-attention").waitFor();
    assert.equal(await otherRow.locator(".history-attention").textContent(), "Action required");
    fixture.permissions.length = 0;
    fixture.emit("permission.replied", { sessionID: otherSessionID, requestID: "req_other" });
    await otherRow.locator(".history-attention").waitFor({ state: "detached" });

    await chat.locator("#more-button").click();
    await chat.locator("#more-menu[open]").waitFor();
    await chat.getByRole("button", { name: "Archive conversation", exact: true }).click();
    await conversationTitle.getByText("New conversation", { exact: true }).waitFor();
    const archiveRequest = fixture.requests.filter(request =>
      request.route === `PATCH ${sessionPath}` && request.payload?.archived === true).at(-1);
    assert.ok(archiveRequest);
    await openHistory();
    const archivedToggle = chat.locator("#history-archived-toggle");
    await archivedToggle.click();
    const archivedRow = history.locator(".history-row").filter({ hasText: "Renamed outside VS Code" });
    await archivedRow.waitFor();
    assert.equal(await archivedToggle.getAttribute("aria-pressed"), "true");
    assert.equal(await archivedToggle.textContent(), "Show recent conversations");
    assert.equal(await archivedRow.locator(".history-archived").textContent(), "Archived");
    assert.equal(await archivedRow.locator(".history-restore").getAttribute("aria-label"),
      "Unarchive conversation: Renamed outside VS Code");
    await history.getByRole("button", { name: "Archived conversation", exact: true }).waitFor();
    await loadMore.click();
    await history.getByRole("button", { name: "Older archived", exact: true }).waitFor();
    await archivedRow.getByRole("button", { name: "Renamed outside VS Code", exact: true }).click();
    await conversationTitle.getByText("Renamed outside VS Code", { exact: true }).waitFor();
    await chat.locator("#more-button").click();
    await chat.getByRole("button", { name: "Unarchive conversation", exact: true }).waitFor();
    await openHistory();
    await archivedRow.getByRole("button", { name: "Unarchive conversation: Renamed outside VS Code", exact: true }).click();
    await archivedRow.waitFor({ state: "detached" });
    const unarchiveRequest = fixture.requests.filter(request =>
      request.route === `PATCH ${sessionPath}` && request.payload?.archived === false).at(-1);
    assert.ok(unarchiveRequest);
    await history.getByRole("button", { name: "Archived conversation", exact: true }).waitFor();
    await history.getByRole("button", { name: "Older archived", exact: true }).waitFor();
    await archivedToggle.click();
    await history.getByRole("button", { name: "Renamed outside VS Code", exact: true }).waitFor();
    assert.equal(await archivedToggle.getAttribute("aria-pressed"), "false");
    assert.equal(await archivedToggle.textContent(), "Show archived conversations");
    const recentRow = history.locator(".history-row").filter({ hasText: "Renamed outside VS Code" });
    assert.equal(await recentRow.locator(".history-archived").count(), 0);
    assert.equal(await recentRow.locator(".history-restore").count(), 0);
    assert.equal(await chat.locator("#archive").textContent(), "Archive conversation");
  } catch (error) {
    t.diagnostic(`Last fixture requests: ${fixture.requests.slice(-12).map(item => item.route).join(", ")}`);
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
