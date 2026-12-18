const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { _electron } = require("playwright-core");

const run = promisify(execFile);

test("the packaged extension connects to a real OpenCode service", { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "opencode-companion-vsix-"));
  const workspace = join(root, "workspace");
  const user = join(root, "profile", "User");
  const vsix = join(root, "extension.vsix");
  const editorArgs = [`--user-data-dir=${join(root, "profile")}`, `--extensions-dir=${join(root, "extensions")}`];
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache")
  };
  const opencode = process.env.OPENCODE_EXECUTABLE || "opencode";
  const cli = process.env.VSCODE_CLI || "code";
  let service;
  let serviceClosed;
  let app;
  try {
    await Promise.all([mkdir(workspace), mkdir(user, { recursive: true })]);
    await writeFile(join(user, "settings.json"), JSON.stringify({
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "workbench.enableExperiments": false,
      "workbench.startupEditor": "none"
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
      args: [workspace, ...editorArgs, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--locale=en"],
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
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});
