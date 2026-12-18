const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { mkdir, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { _electron } = require("playwright-core");
const manifest = require("../../package.json");

const run = promisify(execFile);
const instructionToken = "AGENT_INSTRUCTION_TOKEN_7f3b";
const skillID = "verify-instructions";
const skillDescription = "Use when asked to verify automatic project instruction loading.";
const skillToken = "SKILL_BODY_TOKEN_91ac";
const secondInstructionToken = "OTHER_PROJECT_INSTRUCTION_TOKEN_43ac";
const secondSkillID = "verify-other-project";
const secondSkillDescription = "Use when asked to verify isolation from another project.";
const secondSkillToken = "OTHER_PROJECT_SKILL_TOKEN_72bd";
const skills = [
  { id: skillID, description: skillDescription },
  { id: secondSkillID, description: secondSkillDescription }
];
const largeBefore = Array.from({ length: 4000 }, (_, index) => `row ${index + 1}\n`).join("");
const largeWithLocalEdit = largeBefore.replace("row 16\n", "local edit\n");
const largeAfter = largeWithLocalEdit.replace("row 2000\n", "final edit\n");

function createModelFixture() {
  const requests = [];
  const skillCalls = [];
  const reviewTools = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url?.endsWith("/models")) {
      response.writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ object: "list", data: [{ id: "mock", object: "model", created: 0, owned_by: "fixture" }] }));
      return;
    }

    let payload = "";
    for await (const chunk of request) payload += chunk;
    let body;
    try {
      body = JSON.parse(payload);
    } catch {
      response.writeHead(400).end("Expected a JSON request");
      return;
    }
    requests.push(body);

    const requestText = JSON.stringify(body);
    const skill = (body.tools ?? []).find(tool =>
      (tool.function?.name ?? tool.name ?? "").toLowerCase().includes("skill"));
    const schema = skill?.function?.parameters ?? skill?.parameters;
    const argumentName = Object.keys(schema?.properties ?? {}).find(name =>
      ["id", "name", "skill", "skill_id"].includes(name.toLowerCase()));
    const requestedSkill = skills.find(item =>
      requestText.includes(item.id) && !skillCalls.some(call => call.id === item.id));
    const invokeSkill = requestedSkill && skill && argumentName;
    const isCompactionRequest = requestText.includes("## Objective") && requestText.includes("## Requirements");
    const turn = [2, 1].find(index => requestText.includes(`Review fixture turn ${index}.`));
    const step = turn && body.tools?.length ? reviewTools.shift() : undefined;
    const toolName = step?.[0] ?? skill?.function?.name ?? skill?.name;
    const argumentsValue = step?.[1] ?? (invokeSkill ? { [argumentName]: requestedSkill.id } : undefined);
    if (invokeSkill) skillCalls.push({ id: requestedSkill.id, name: toolName, argumentName, arguments: argumentsValue });
    const message = argumentsValue ? {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: `call_fixture_${requests.length}`,
        type: "function",
        function: { name: toolName, arguments: JSON.stringify(argumentsValue) }
      }]
    } : {
      role: "assistant",
      content: isCompactionRequest
        ? "## Objective\n- Verify project isolation and OpenCode compaction.\n\n## Requirements\n- Use the deterministic local provider."
        : turn ? `Review turn ${turn} finished.` : "Mock completion after loading the project skill."
    };
    const finishReason = message.tool_calls ? "tool_calls" : "stop";
    if (!body.stream) {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: "chatcmpl-fixture", object: "chat.completion", created: 0, model: "mock",
        choices: [{ index: 0, message, finish_reason: finishReason }],
        usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 }
      }));
      return;
    }

    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive"
    });
    const chunk = delta => response.write(`data: ${JSON.stringify({
      id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: "mock",
      choices: [{ index: 0, delta, finish_reason: null }]
    })}\n\n`);
    chunk({ role: "assistant", ...(message.content !== null ? { content: message.content } : {}),
      ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : {}) });
    response.write(`data: ${JSON.stringify({
      id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: "mock",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 }
    })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  return { server, requests, skillCalls, reviewTools };
}

async function eventually(check) {
  for (const deadline = Date.now() + 10000; ; await delay(200)) {
    const value = await check();
    if (value || Date.now() >= deadline) return value;
  }
}

async function verifyChangeReview(t, app, window, chat, workspace, provider) {
  const large = join(workspace, "large.txt");
  const note = join(workspace, "note.txt");
  const image = join(workspace, "image.bin");
  const alert = chat.locator("#error");
  const submitTurn = async (index, steps) => {
    provider.reviewTools.push(...steps);
    await chat.locator("#input").fill(`Review fixture turn ${index}.`);
    await chat.locator("#submit").click();
    await chat.locator("#messages").getByText(`Review turn ${index} finished.`, { exact: true })
      .or(alert.filter({ hasText: /\S/ })).first().waitFor({ timeout: 30000 });
    assert.equal(await alert.textContent(), "");
    assert.equal(provider.reviewTools.length, 0);
    await chat.locator("#stop").waitFor({ state: "hidden" });
    await chat.locator("#messages").getByText("Changed files", { exact: true }).nth(index - 1).waitFor();
  };
  await chat.locator("#new").click();
  await submitTurn(1, [
    ["read", { path: large, offset: 1999, limit: 3 }],
    ["edit", { path: large, oldString: "row 2000\n", newString: "intermediate edit\n" }],
    ["write", { path: note, content: "no final newline" }],
    ["write", { path: image, content: "\u0000\u0001binary" }]
  ]);
  assert.equal(await readFile(large, "utf8"), largeBefore.replace("row 2000\n", "intermediate edit\n"));
  assert.equal(await readFile(note, "utf8"), "no final newline");
  assert.deepEqual(await readFile(image), Buffer.from("\u0000\u0001binary"));
  await writeFile(large, largeWithLocalEdit.replace("row 2000\n", "intermediate edit\n"));
  await submitTurn(2, [
    ["read", { path: large, offset: 1999, limit: 3 }],
    ["edit", { path: large, oldString: "intermediate edit\n", newString: "final edit\n" }]
  ]);
  assert.equal(await readFile(large, "utf8"), largeAfter);
  assert.equal(await chat.locator("#messages").getByText("Changed files", { exact: true }).count(), 2);

  const quick = chat.locator("#quick-review");
  await quick.waitFor();
  assert.equal(await quick.locator("#quick-review-summary").textContent(), "3 files changed");
  assert.deepEqual(await quick.locator("#quick-review-totals > span").allTextContents(), ["+3", "−2"]);
  assert.equal(await quick.locator(".quick-review-file").count(), 3);
  const quickLarge = quick.getByRole("button", { name: "large.txt: Open file diff (+2 / −2)", exact: true });
  assert.deepEqual(await quickLarge.locator(".quick-review-counts > span").allTextContents(), ["+2", "−2"]);
  assert.equal(await quick.locator(".quick-review-file-main").filter({ hasText: "image.bin" }).getAttribute("title"),
    "image.bin — No text diff is available.");
  await quick.getByRole("button", { name: "Undo file changes: large.txt", exact: true }).waitFor();

  const menu = chat.locator("#review-button");
  const review = chat.locator("#review-files");
  const action = name => review.getByRole("button", { name, exact: true });
  await menu.click();
  await action("large.txt: Open file diff").or(alert.filter({ hasText: /\S/ })).first().waitFor();
  assert.equal(await alert.textContent(), "");
  assert.equal(await review.locator(".review-file").count(), 3);
  assert.equal(await action("large.txt: Open file diff").textContent(), "large.txt (+2 / −2)");
  assert.equal(await action("image.bin: Open file diff").isDisabled(), true);
  await review.getByText("Added · No text diff is available.", { exact: true }).waitFor();
  await action("Mark file as reviewed: large.txt").click();
  await action("Mark file as not reviewed: large.txt").waitFor();
  await quick.getByRole("button", { name: "Mark file as not reviewed: large.txt", exact: true }).waitFor();
  await action("Mark block as reviewed: large.txt, Line 2,000 (+1 / −1)").click();
  await action("Mark block as not reviewed: large.txt, Line 2,000 (+1 / −1)").waitFor();
  await action("large.txt: Open file diff").click();
  await window.locator('.tab.active[aria-label*="large.txt"][aria-label*="OpenCode diff"]').waitFor();
  for (const [side, expected] of [["original", largeBefore], ["modified", largeAfter]]) {
    const lines = window.locator(`.monaco-diff-editor .editor.${side} .view-lines .view-line`);
    await lines.nth(4).click({ position: { x: 15, y: 7 } });
    await window.keyboard.press("Control+a");
    await window.keyboard.press("Control+c");
    assert.ok(await eventually(() => app.evaluate(({ clipboard }, text) =>
      clipboard.readText().replace(/\r\n/g, "\n") === text, expected)), `Incomplete ${side} side of the 4,000-line diff.`);
  }

  await menu.click();
  await chat.locator("#open-review-all").click();
  const multiDiff = window.locator('.tab[aria-label*="OpenCode changes"]');
  const noteDiff = window.locator('.tab[aria-label*="note.txt"][aria-label*="OpenCode diff"]');
  await multiDiff.or(noteDiff).first().waitFor();
  if (await multiDiff.isVisible()) {
    assert.match(await multiDiff.getAttribute("aria-label"), /2 files/);
    t.diagnostic("Opened both complete text diffs in the native multi-file editor.");
  } else {
    await window.locator('.tab[aria-label*="large.txt"][aria-label*="OpenCode diff"]').first().waitFor();
    t.diagnostic("Opened both complete text diffs in individual editors.");
  }
  const confirm = async (name, label = "Undo changes") => {
    await action(name).click();
    const dialog = window.locator(".monaco-dialog-box");
    await dialog.getByRole("button", { name: label, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const focusEditor = async () => {
    await window.locator(".editor-group-container.active .monaco-editor:visible .view-lines .view-line")
      .first().click({ position: { x: 15, y: 7 } });
  };
  const saveLarge = async expected => {
    await window.locator('.tab.active.dirty[aria-label*="large.txt"]').waitFor();
    await focusEditor();
    await window.keyboard.press("Control+s");
    assert.ok(await eventually(async () => await readFile(large, "utf8") === expected), "Unexpected saved file contents.");
  };
  const undoEditor = async () => {
    await focusEditor();
    await window.keyboard.press("Control+z");
  };
  await menu.click();
  for (const name of ["Undo file changes: large.txt", "Undo block changes: large.txt, Line 16 (+1 / −1)"]) {
    await action(name).click();
    await alert.getByText("This file changed between OpenCode turns. This change cannot be undone safely.",
      { exact: true }).waitFor();
    assert.equal(await readFile(large, "utf8"), largeAfter);
  }
  await confirm("Undo block changes: large.txt, Line 2,000 (+1 / −1)");
  await saveLarge(largeWithLocalEdit);
  await undoEditor();
  await saveLarge(largeAfter);
  await confirm("Undo file changes: note.txt");
  await action("Restore file changes: note.txt").waitFor();
  await quick.getByRole("button", { name: "Restore file changes: note.txt", exact: true }).waitFor();
  await assert.rejects(readFile(note), { code: "ENOENT" });
  await confirm("Restore file changes: note.txt", "Restore changes");
  await action("Undo file changes: note.txt").waitFor();
  await quick.getByRole("button", { name: "Undo file changes: note.txt", exact: true }).waitFor();
  assert.equal(await readFile(note, "utf8"), "no final newline");
  assert.equal(await alert.textContent(), "");
  t.diagnostic("Verified two real turns, both 4,000-line diff sides, binary handling, review decisions, an intervening local edit, block undo, Ctrl+Z and file restore.");
}

test("the packaged extension connects to OpenCode and verifies the selected profile", { timeout: 180000 }, async t => {
  const profile = process.env.OPENCODE_TEST_PROFILE || "full";
  assert.ok(profile === "basic" || profile === "full", "OPENCODE_TEST_PROFILE must be 'basic' or 'full'.");
  const fullProfile = profile === "full";
  const opencodeVersion = process.env.OPENCODE_VERSION || "2.3.2";
  const root = await mkdtemp(join(tmpdir(), "opencode-companion-vsix-"));
  const normalizeDrive = value => process.platform === "win32" ? value.replace(/^[A-Z]:/, drive => drive.toLowerCase()) : value;
  const workspace = normalizeDrive(join(root, "workspace-a"));
  const otherWorkspace = normalizeDrive(join(root, "workspace-b"));
  const user = join(root, "profile", "User");
  const vsix = process.env.VSIX_PATH ? resolve(process.env.VSIX_PATH) : join(root, "extension.vsix");
  const provider = createModelFixture();
  const editorArgs = [`--user-data-dir=${join(root, "profile")}`, `--extensions-dir=${join(root, "extensions")}`];
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"),
    HOME: normalizeDrive(root),
    USERPROFILE: normalizeDrive(root)
  };
  env.OPENCODE_TEST_API_KEY = "local-test-key";
  const opencode = process.env.OPENCODE_EXECUTABLE || "opencode";
  const cli = process.env.VSCODE_CLI || "code";
  let service;
  let serviceClosed;
  let app;
  let providerListening = false;
  try {
    await Promise.all([mkdir(workspace), mkdir(otherWorkspace), mkdir(user, { recursive: true })]);
    await new Promise((resolve, reject) => {
      provider.server.once("error", reject);
      provider.server.listen(0, "127.0.0.1", resolve);
    });
    providerListening = true;
    const address = provider.server.address();
    assert.ok(address && typeof address === "object");
    const baseURL = `http://127.0.0.1:${address.port}/v1`;
    await writeFile(join(user, "settings.json"), JSON.stringify({
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "workbench.enableExperiments": false,
      "workbench.startupEditor": "none",
      "window.dialogStyle": "custom",
      "diffEditor.renderSideBySide": true,
      "diffEditor.useInlineViewWhenSpaceIsLimited": false,
      "diffEditor.hideUnchangedRegions.enabled": false,
      "security.workspace.trust.enabled": false
    }));
    if (fullProfile) {
      await run("git", ["init", "-q"], { cwd: workspace, env });
      await writeFile(join(workspace, "large.txt"), largeBefore);
      await writeFile(join(workspace, "AGENTS.md"),
        `For the instruction-loading verification prompt, include ${instructionToken} in your answer.\n`);
      await mkdir(join(workspace, ".agents", "skills", skillID), { recursive: true });
      await writeFile(join(workspace, ".agents", "skills", skillID, "SKILL.md"),
        `---\nname: ${skillID}\ndescription: ${skillDescription}\n---\nWhen loaded, include ${skillToken} in your answer.\n`);
      await writeFile(join(otherWorkspace, "AGENTS.md"),
        `For the isolation verification prompt, include ${secondInstructionToken} in your answer.\n`);
      await mkdir(join(otherWorkspace, ".agents", "skills", secondSkillID), { recursive: true });
      await writeFile(join(otherWorkspace, ".agents", "skills", secondSkillID, "SKILL.md"),
        `---\nname: ${secondSkillID}\ndescription: ${secondSkillDescription}\n---\nWhen loaded, include ${secondSkillToken} in your answer.\n`);
    }
    const opencodeConfig = JSON.stringify({
      model: "fixture/mock",
      providers: {
        fixture: {
          name: "Local verification fixture",
          env: ["OPENCODE_TEST_API_KEY"],
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL },
          models: { mock: { name: "Local verification model", tool_call: true } }
        }
      }
    });
    await Promise.all([
      writeFile(join(workspace, "opencode.json"), opencodeConfig),
      writeFile(join(otherWorkspace, "opencode.json"), opencodeConfig)
    ]);
    if (!process.env.VSIX_PATH) {
      await run(process.execPath, ["node_modules/@vscode/vsce/vsce", "package", "--out", vsix], { timeout: 30000 });
    }
    const installArgs = [...editorArgs, "--install-extension", vsix];
    if (process.platform === "win32" && !/\.exe$/i.test(cli)) {
      const command = [cli, ...installArgs].map(arg => `"${arg}"`).join(" ");
      await run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${command}"`],
        { env, timeout: 15000, windowsVerbatimArguments: true });
    } else {
      await run(cli, installArgs, { env, timeout: 15000 });
    }
    const extensionID = `${manifest.publisher}.${manifest.name}-${manifest.version}`;
    const installed = JSON.parse(await readFile(join(root, "extensions", extensionID, "package.json"), "utf8"));
    assert.equal(installed.version, manifest.version);
    t.diagnostic(`Installed ${extensionID} from ${vsix}; testing the ${profile} profile with OpenCode ${opencodeVersion}.`);
    const { Service } = await import("@opencode/client/service");
    const file = join(env.XDG_STATE_HOME, "opencode", "service.json");
    service = spawn(opencode, ["serve", "--service", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: workspace, env, stdio: "ignore"
    });
    await once(service, "spawn");
    serviceClosed = once(service, "close");
    const deadline = Date.now() + 15000;
    let endpoint;
    const discoverEndpoint = async () => {
      const compatible = await Service.discover({ file, version: version => version === opencodeVersion });
      if (compatible) return compatible;
      const registrationFile = await readFile(file, "utf8").catch(error => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!registrationFile) return undefined;
      let registration;
      try {
        registration = JSON.parse(registrationFile);
      } catch {
        return undefined;
      }
      if (!registration || typeof registration !== "object" ||
          registration.version !== opencodeVersion || typeof registration.url !== "string") return undefined;
      return {
        url: registration.url,
        auth: registration.password
          ? { type: "basic", username: "opencode", password: registration.password }
          : undefined
      };
    };
    while (!(endpoint = await discoverEndpoint())) {
      if (service.exitCode !== null || service.signalCode !== null) {
        throw new Error(`OpenCode exited before becoming ready (${service.exitCode ?? service.signalCode}).`);
      }
      if (Date.now() >= deadline) throw new Error(`OpenCode ${opencodeVersion} did not register a ready service.`);
      await delay(200);
    }
    // Service registration can precede initialization of the workspace's model catalog.
    const { OpenCode } = await import("@opencode/client");
    const sdk = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
    const directory = workspace;
    const location = { directory };
    const listModels = () => sdk.model.list({
      location, types: ["chat"]
    }, { signal: AbortSignal.timeout(15000) });
    await listModels();
    if (fullProfile) {
      const { data: agents } = await sdk.agent.list({ location }, { signal: AbortSignal.timeout(15000) });
      assert.ok(agents.some(agent => agent.id === "build" && !agent.hidden), "The service should expose the Build agent.");
    }
    app = await _electron.launch({
      executablePath: process.env.VSCODE_EXECUTABLE || "/usr/share/code/code",
      env,
      args: [workspace, ...editorArgs, "--skip-welcome", "--skip-release-notes", "--locale=en"],
      timeout: 15000
    });
    const window = await app.firstWindow({ timeout: 10000 });
    window.setDefaultTimeout(10000);
    await window.locator('.activitybar a[aria-label^="OpenCode Prompt GUI"]').click();
    const chat = window.locator("iframe.webview").contentFrame().locator("iframe#active-frame").contentFrame();
    const alert = chat.locator("#error");
    const connected = chat.locator("#status").getByText("Connected", { exact: true });
    await connected.or(alert.filter({ hasText: /\S/ })).first().waitFor();
    assert.equal(await alert.textContent(), "");
    const models = chat.locator("#models option").filter({ hasNotText: "Loading models..." }).first();
    await models.or(alert.filter({ hasText: /\S/ })).first().waitFor({ state: "attached" });
    assert.equal(await alert.textContent(), "");
    const catalog = await listModels();
    if (!fullProfile) {
      assert.ok(catalog.data.some(model => model.providerID === "fixture"), "The basic API should list the configured model provider.");
      const displayed = await chat.locator('#models option:not([value=""])').allTextContents();
      assert.ok(displayed.some(option => option.includes("Local verification model")),
        "The basic profile should display a model from the configured provider.");
      await chat.locator("#new").click();
      await chat.locator("#conversation-title").filter({ hasNotText: "New conversation" }).waitFor();
      await chat.locator("#input").fill("Complete the basic OpenCode compatibility check.");
      await chat.locator("#submit").click();
      const basicReply = chat.locator("#messages .message-assistant")
        .filter({ hasText: "Mock completion after loading the project skill." });
      try {
        await basicReply.or(alert.filter({ hasText: /\S/ })).first().waitFor({ timeout: 30000 });
      } catch (error) {
        t.diagnostic(JSON.stringify({
          status: await chat.locator("#status").textContent(),
          execution: await chat.locator("#execution-status").textContent(),
          alert: await alert.textContent(),
          providerRequests: provider.requests.length
        }));
        throw error;
      }
      assert.equal(await alert.textContent(), "");
      assert.ok(provider.requests.some(request => JSON.stringify(request).includes("basic OpenCode compatibility check")),
        "The basic profile should send a prompt through the packaged extension.");
      assert.equal(await alert.textContent(), "");
      return;
    }
    const expected = catalog.data.filter(model => model.enabled).map(model => `${model.providerID} / ${model.name}`);
    const displayed = await chat.locator('#models option:not([value=""])').allTextContents();
    assert.deepEqual(displayed.sort(), expected.sort());
    await chat.locator("#mode-build[aria-pressed=true]").waitFor();
    await chat.locator("#mode-plan").click();
    await chat.locator("#mode-plan[aria-pressed=true]").waitFor();
    await chat.locator("#new").click();
    await chat.locator("#conversation-title").filter({ hasNotText: "New conversation" }).waitFor();
    const { data: sessions } = await sdk.session.list({ limit: 2 });
    assert.equal(sessions.length, 1, "The isolated service should contain the conversation created from the editor.");
    const [session] = sessions;
    assert.equal(session.agent, "plan");
    await chat.locator("#mode-build").click();
    await chat.locator("#mode-build[aria-pressed=true]").waitFor();
    assert.equal((await sdk.session.get({ sessionID: session.id })).agent, "build");
    assert.equal(await alert.textContent(), "");

    await chat.locator("#more-button").click();
    await chat.locator("#fork").click();
    const fork = await eventually(async () => (await sdk.session.list({ limit: 5 })).data.find(item => item.id !== session.id));
    assert.ok(fork, "Forking from the editor should create a conversation in OpenCode.");
    await sdk.session.update({ sessionID: fork.id, title: "Smoke fork beta" });
    await chat.locator("#history-button").click();
    await chat.locator("#history-search").fill("beta");
    const rows = chat.locator("#history-list .history-row");
    await rows.filter({ hasText: "Smoke fork beta" }).waitFor();
    assert.equal(await rows.count(), 1, "History search should return only the matching conversation.");
    await chat.locator("#history-button").click();
    await chat.locator("#more-button").click();
    await chat.locator("#archive").click();
    const archived = await eventually(async () => (await sdk.session.get({ sessionID: fork.id })).time.archived);
    assert.ok(archived, "Archiving from the editor should archive the selected conversation.");
    assert.equal(await alert.textContent(), "");

    await chat.locator("#new").click();
    await chat.locator("#input").fill(
      "Follow the project guidance for this verification and report its required token.");
    await chat.locator("#submit").click();
    await chat.locator("#messages .message-assistant")
      .filter({ hasText: "Mock completion after loading the project skill." }).waitFor({ timeout: 30000 });
    assert.ok(provider.requests.length >= 2, "OpenCode should make a model request and a follow-up after loading the skill.");
    const instructionRequest = provider.requests.find(request => JSON.stringify(request).includes(instructionToken));
    assert.ok(instructionRequest, "OpenCode should include the discovered AGENTS.md instruction in a model request.");
    assert.ok(provider.requests.some(request => {
      const contents = JSON.stringify(request);
      return contents.includes(skillID) && contents.includes(skillDescription);
    }),
      "OpenCode should advertise the discovered skill to the model.");
    assert.ok(provider.skillCalls.some(call => call.arguments?.[call.argumentName] === skillID),
      "The model should invoke OpenCode's skill tool with the discovered skill ID.");
    const loadedSkillRequest = provider.requests.find(request => JSON.stringify(request).includes(skillToken));
    assert.ok(loadedSkillRequest, "OpenCode should load the skill body after the model invokes its skill tool.");
    const alphaRequest = provider.requests.find(request => JSON.stringify(request).includes(instructionToken));
    const alphaContents = JSON.stringify(alphaRequest);
    assert.ok(!alphaContents.includes(secondInstructionToken), "The first project must not receive the other project's instructions.");
    assert.ok(!alphaContents.includes(secondSkillID), "The first project must not discover the other project's skill.");
    assert.equal(await alert.textContent(), "");

    await verifyChangeReview(t, app, window, chat, workspace, provider);
    await sdk.session.update({ sessionID: session.id, title: "Alpha-only conversation" });
    await app.close();
    app = await _electron.launch({
      executablePath: process.env.VSCODE_EXECUTABLE || "/usr/share/code/code",
      env,
      args: [otherWorkspace, ...editorArgs, "--skip-welcome", "--skip-release-notes", "--locale=en"],
      timeout: 15000
    });
    const otherWindow = await app.firstWindow({ timeout: 10000 });
    otherWindow.setDefaultTimeout(10000);
    await otherWindow.locator('.activitybar a[aria-label^="OpenCode Prompt GUI"]').click();
    const otherChat = otherWindow.locator("iframe.webview").contentFrame().locator("iframe#active-frame").contentFrame();
    const otherAlert = otherChat.locator("#error");
    await otherChat.locator("#status").getByText("Connected", { exact: true })
      .or(otherAlert.filter({ hasText: /\S/ })).first().waitFor();
    assert.equal(await otherAlert.textContent(), "");
    await otherChat.locator("#new").click();
    await otherChat.locator("#input").fill(
      "Follow only this project's guidance and report its required token.");
    await otherChat.locator("#submit").click();
    await otherChat.locator("#messages .message-assistant")
      .filter({ hasText: "Mock completion after loading the project skill." }).waitFor({ timeout: 30000 });
    const usageLine = otherChat.locator("#usage");
    await usageLine.filter({ hasText: /\d+ tokens/ }).waitFor({ timeout: 10000 });
    assert.match(await usageLine.textContent(), /\d+ tokens/);
    const betaRequest = provider.requests.find(request => JSON.stringify(request).includes(secondInstructionToken));
    assert.ok(betaRequest, "OpenCode should send the second project's instructions to the provider.");
    const betaContents = JSON.stringify(betaRequest);
    assert.ok(!betaContents.includes(instructionToken), "The second project must not receive the first project's instructions.");
    assert.ok(betaContents.includes(secondSkillID) && betaContents.includes(secondSkillDescription),
      "OpenCode should advertise only the second project's skill.");
    assert.ok(!betaContents.includes(skillID), "The second project must not discover the first project's skill.");
    assert.ok(provider.skillCalls.some(call => call.id === secondSkillID),
      "The model should invoke the second project's skill.");
    const loadedOtherSkillRequest = provider.requests.find(request => JSON.stringify(request).includes(secondSkillToken));
    assert.ok(loadedOtherSkillRequest, "OpenCode should load the second project's skill body.");
    const otherDirectory = otherWorkspace;
    const { data: otherSessions } = await sdk.session.list({ directory: otherDirectory, limit: 10 });
    assert.ok(otherSessions.some(item => item.id !== session.id), "The second project should have its own conversation.");
    assert.ok(otherSessions.every(item => item.id !== session.id), "The first project's conversation must not appear in the second project's history.");
    const otherSession = otherSessions.find(item => item.id !== session.id);
    assert.ok(otherSession.tokens.input + otherSession.tokens.output > 0, "The service should record model token usage.");

    const compactionEvents = [];
    const compactionAbort = new AbortController();
    let finishCompaction;
    let failCompaction;
    const compactionFinished = new Promise((resolve, reject) => {
      finishCompaction = resolve;
      failCompaction = reject;
    });
    const compactionTimeout = setTimeout(() => failCompaction(new Error("OpenCode compaction did not finish.")), 15000);
    const eventReader = (async () => {
      try {
        for await (const event of sdk.event.subscribe({ signal: compactionAbort.signal })) {
          if (event.data?.sessionID !== otherSession.id || !event.type.startsWith("session.compaction.")) continue;
          compactionEvents.push(event.type);
          if (event.type === "session.compaction.ended") {
            clearTimeout(compactionTimeout);
            finishCompaction();
            return;
          }
          if (event.type === "session.compaction.failed") {
            clearTimeout(compactionTimeout);
            failCompaction(new Error(`OpenCode compaction failed: ${event.data.error.message}`));
            return;
          }
        }
      } catch (error) {
        if (!compactionAbort.signal.aborted) failCompaction(error);
      }
    })();
    try {
      await otherChat.locator("#more-button").click();
      await otherChat.locator("#compact").click();
      await compactionFinished;
    } finally {
      clearTimeout(compactionTimeout);
      compactionAbort.abort();
      await eventReader;
    }
    assert.equal(compactionEvents[0], "session.compaction.started");
    assert.equal(compactionEvents[compactionEvents.length - 1], "session.compaction.ended");
    assert.equal(compactionEvents.filter(type => type === "session.compaction.started").length, 1);
    assert.equal(compactionEvents.filter(type => type === "session.compaction.ended").length, 1);
    assert.doesNotMatch(await usageLine.textContent(), /Compacting/);
    assert.equal(await otherAlert.textContent(), "");
    await otherChat.locator("#history-button").click();
    assert.equal(await otherChat.locator("#history-list").getByText("Alpha-only conversation", { exact: true }).count(), 0);
    assert.equal(await otherAlert.textContent(), "");
    const explorerIcon = otherWindow.locator('.activitybar a[aria-label^="Explorer"]');
    await explorerIcon.click();
    const completionNotification = otherWindow.locator(".notifications-toasts .notification-toast")
      .filter({ hasText: "OpenCode finished answering in" });
    await sdk.session.prompt({ sessionID: otherSession.id, text: "Verify the hidden-chat completion notification." });
    await completionNotification.waitFor({ timeout: 10000 });
    assert.match(await completionNotification.innerText(), /OpenCode finished answering in/);
  } catch (error) {
    if (error.stdout || error.stderr) t.diagnostic(`${error.stdout ?? ""}\n${error.stderr ?? ""}`);
    throw error;
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (serviceClosed) {
          service.kill();
          const forceStop = setTimeout(() => service.kill("SIGKILL"), 3000);
          try {
            await serviceClosed;
          } finally {
            clearTimeout(forceStop);
          }
        }
      } finally {
        try {
          if (providerListening) await new Promise(resolve => provider.server.close(resolve));
        } finally {
          await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
      }
    }
  }
});
