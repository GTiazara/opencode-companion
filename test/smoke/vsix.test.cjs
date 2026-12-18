const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { _electron } = require("playwright-core");

const run = promisify(execFile);
const instructionToken = "AGENT_INSTRUCTION_TOKEN_7f3b";
const skillID = "verify-instructions";
const skillDescription = "Use when asked to verify automatic project instruction loading.";
const skillToken = "SKILL_BODY_TOKEN_91ac";

function createModelFixture() {
  const requests = [];
  const skillCalls = [];
  let skillCallSent = false;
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

    const skill = (body.tools ?? []).find(tool =>
      (tool.function?.name ?? tool.name ?? "").toLowerCase().includes("skill"));
    const schema = skill?.function?.parameters ?? skill?.parameters;
    const argumentName = Object.keys(schema?.properties ?? {}).find(name =>
      ["id", "name", "skill", "skill_id"].includes(name.toLowerCase()));
    const invokeSkill = !skillCallSent && skill && argumentName;
    if (invokeSkill) skillCallSent = true;
    const toolName = skill?.function?.name ?? skill?.name;
    const argumentsValue = invokeSkill ? { [argumentName]: skillID } : undefined;
    if (invokeSkill) skillCalls.push({ name: toolName, argumentName, arguments: argumentsValue });
    const message = invokeSkill ? {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "call_verify_skill",
        type: "function",
        function: { name: toolName, arguments: JSON.stringify(argumentsValue) }
      }]
    } : {
      role: "assistant",
      content: "Mock completion after loading the project skill."
    };
    const finishReason = invokeSkill ? "tool_calls" : "stop";
    if (!body.stream) {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: "chatcmpl-fixture", object: "chat.completion", created: 0, model: "mock",
        choices: [{ index: 0, message, finish_reason: finishReason }]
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
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
    })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  return { server, requests, skillCalls };
}

test("the packaged extension connects to OpenCode and loads project instructions and skills", { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "opencode-companion-vsix-"));
  const workspace = join(root, "workspace");
  const user = join(root, "profile", "User");
  const vsix = join(root, "extension.vsix");
  const provider = createModelFixture();
  const editorArgs = [`--user-data-dir=${join(root, "profile")}`, `--extensions-dir=${join(root, "extensions")}`];
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache")
  };
  env.OPENCODE_TEST_API_KEY = "local-test-key";
  const opencode = process.env.OPENCODE_EXECUTABLE || "opencode";
  const cli = process.env.VSCODE_CLI || "code";
  let service;
  let serviceClosed;
  let app;
  let providerListening = false;
  try {
    await Promise.all([mkdir(workspace), mkdir(user, { recursive: true })]);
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
      "security.workspace.trust.enabled": false
    }));
    await writeFile(join(workspace, "AGENTS.md"),
      `For the instruction-loading verification prompt, include ${instructionToken} in your answer.\n`);
    await mkdir(join(workspace, ".agents", "skills", skillID), { recursive: true });
    await writeFile(join(workspace, ".agents", "skills", skillID, "SKILL.md"),
      `---\nname: ${skillID}\ndescription: ${skillDescription}\n---\nWhen loaded, include ${skillToken} in your answer.\n`);
    await writeFile(join(workspace, "opencode.json"), JSON.stringify({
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
    }));
    await run(process.execPath, ["node_modules/@vscode/vsce/vsce", "package", "--out", vsix], { timeout: 30000 });
    const installArgs = [...editorArgs, "--install-extension", vsix];
    if (process.platform === "win32" && !/\.exe$/i.test(cli)) {
      const command = [cli, ...installArgs].map(arg => `"${arg}"`).join(" ");
      await run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${command}"`],
        { env, timeout: 15000, windowsVerbatimArguments: true });
    } else {
      await run(cli, installArgs, { env, timeout: 15000 });
    }
    const { Service } = await import("@opencode/client/service");
    const file = join(env.XDG_STATE_HOME, "opencode", "service.json");
    service = spawn(opencode, ["serve", "--service", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: workspace, env, stdio: "ignore"
    });
    await once(service, "spawn");
    serviceClosed = once(service, "close");
    const deadline = Date.now() + 15000;
    let endpoint;
    while (!(endpoint = await Service.discover({ file, version: "2.3.2" }))) {
      if (service.exitCode !== null || service.signalCode !== null) {
        throw new Error(`OpenCode exited before becoming ready (${service.exitCode ?? service.signalCode}).`);
      }
      if (Date.now() >= deadline) throw new Error("OpenCode 2.3.2 did not register a ready service.");
      await delay(200);
    }
    // Service registration can precede initialization of the workspace's model catalog.
    const { OpenCode } = await import("@opencode/client");
    const sdk = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
    const directory = process.platform === "win32" ? workspace.replace(/^[A-Z]:/, drive => drive.toLowerCase()) : workspace;
    const location = { directory };
    const listModels = () => sdk.model.list({
      location, types: ["chat"]
    }, { signal: AbortSignal.timeout(15000) });
    await listModels();
    const { data: agents } = await sdk.agent.list({ location }, { signal: AbortSignal.timeout(15000) });
    assert.ok(agents.some(agent => agent.id === "build" && !agent.hidden), "The service should expose the Build agent.");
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

    const eventually = async check => {
      for (const deadline = Date.now() + 10000; ; await new Promise(resolve => setTimeout(resolve, 200))) {
        const value = await check();
        if (value || Date.now() >= deadline) return value;
      }
    };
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
    assert.equal(await alert.textContent(), "");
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
          await rm(root, { recursive: true, force: true });
        }
      }
    }
  }
});
