const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const Module = require("node:module");
const path = require("node:path");
const { tmpdir } = require("node:os");
const gateway = require("../dist/openCodeGateway.js");

function load(settings = {}, language = "en") {
  const values = new Map(Object.entries(settings));
  const logs = [];
  const translations = require("../l10n/bundle.l10n.fr.json");
  const vscode = {
    env: { language },
    l10n: { t: (message, ...args) => {
      const localized = language.startsWith("fr") ? translations[message] ?? message : message;
      return localized.replace(/\{(\d+)\}/g, (match, index) => args[index] ?? match);
    } },
    workspace: {
      getConfiguration: section => ({
        get: (key, defaultValue = undefined) => {
          const qualified = `${section}.${key}`;
          return values.has(qualified) ? values.get(qualified) : values.has(key) ? values.get(key) : defaultValue;
        }
      })
    }
  };
  const output = {
    appendLine: line => logs.push(line),
    clear: () => { logs.length = 0; },
    show: () => {},
    dispose: () => {}
  };
  const loadModule = Module._load;
  Module._load = function (id, ...args) {
    return id === "vscode" ? vscode : loadModule.call(this, id, ...args);
  };
  delete require.cache[require.resolve("../dist/serviceManager.js")];
  let module;
  try {
    module = require("../dist/serviceManager.js");
  } finally {
    Module._load = loadModule;
  }
  return { ...module, vscode, output, logs, settings: values };
}

function fakeModules({
  discover = async () => undefined,
  ensure = undefined,
  info = { version: "2.3.2", pid: 42, urls: [], paths: { tmp: "/tmp" } },
  stop = undefined
} = {}) {
  const calls = { discover: [], ensure: [], stop: [], make: [], headers: [], info: [] };
  const OpenCode = {
    make: options => {
      calls.make.push(options);
      return {
        server: {
          info: async () => {
            calls.info.push(options);
            return typeof info === "function" ? info(options) : info;
          }
        }
      };
    }
  };
  const Service = {
    discover: async options => {
      calls.discover.push(options);
      return discover(options);
    },
    ensure: async options => {
      calls.ensure.push(options);
      options.onStart?.("missing");
      return typeof ensure === "function" ? ensure(options) : ensure;
    },
    stop: async options => {
      calls.stop.push(options);
      await stop?.(options);
    },
    headers: endpoint => {
      calls.headers.push(endpoint);
      return endpoint.auth
        ? { authorization: "Basic " + Buffer.from(`${endpoint.auth.username}:${endpoint.auth.password}`).toString("base64") }
        : undefined;
    },
    fallback: () => "/tmp/service.json"
  };
  gateway.openCodeModules = async () => ({ OpenCode, Service, fallback: Service.fallback });
  return calls;
}

function missingCli() {
  return path.join(tmpdir(), "missing-opencode-cli.exe");
}

test("recognizes provider authentication failures across error shapes", () => {
  const { isProviderAuthenticationError } = load();
  for (const error of [
    "Provider authentication failed",
    new Error("Unauthorized: invalid API key"),
    { message: "login required" },
    { data: { error: { type: "auth_error", message: "no credentials" } } },
    { cause: { detail: "API key missing" } },
    { reason: "Unauthorised request" }
  ]) {
    assert.equal(isProviderAuthenticationError(error), true, JSON.stringify(error));
  }
  for (const error of [
    undefined, null, 42, new Error("Connection refused"), { message: "The model is not available" },
    { cause: { status: 404 } }
  ]) {
    assert.equal(isProviderAuthenticationError(error), false, JSON.stringify(error));
  }
});

test("diagnostics without a service report missing CLI and optional APIs", async () => {
  const { ServiceManager, logs, output } = load({ cliPath: missingCli() });
  fakeModules({ discover: async () => undefined });
  const manager = new ServiceManager("2.3.2", output);
  const result = await manager.diagnose();
  assert.equal(result.connection, "not found");
  assert.equal(result.endpoint, undefined);
  assert.equal(result.sdkVersion, "2.3.2");
  assert.equal(result.cliVersion, "CLI not found");
  assert.equal(result.eventStream, "not started");
  assert.deepEqual(result.capabilities, { Forms: "unknown", Diffs: "unknown", "Message queue": "unknown" });
  manager.noteCapability("Forms", "available");
  manager.setEventStream("connected");
  assert.match(logs[0], /^Forms: available$/);
  assert.match(logs[1], /^Event stream: connected$/);
  await manager.disposeAsync();
});

test("custom endpoint extracts basic credentials, sanitizes diagnostics, and connects", async () => {
  const username = "fixture-user";
  const passphrase = `fixture value@${randomUUID()}`;
  const queryMarker = `query-${randomUUID()}`;
  const configured = new URL("https://example.com:8443/base/");
  configured.username = username;
  configured.password = encodeURIComponent(passphrase);
  configured.searchParams.set("fixture", queryMarker);
  configured.hash = "fragment";
  const { ServiceManager, output } = load({
    cliPath: missingCli(),
    endpoint: configured.href
  });
  const calls = fakeModules({
    info: { version: "2.3.2", pid: 42, urls: [], paths: { tmp: "/tmp" }, capabilities: { persistentPty: true } }
  });
  const manager = new ServiceManager("2.3.2", output);
  const endpoint = await manager.endpointForChat();
  assert.deepEqual(endpoint, {
    url: "https://example.com:8443/base",
    auth: { type: "basic", username, password: passphrase }
  });
  assert.equal(calls.discover.length, 0);
  assert.equal(calls.make[0].baseUrl, "https://example.com:8443/base");
  assert.equal(calls.make[0].headers.authorization, "Basic " + Buffer.from(`${username}:${passphrase}`).toString("base64"));
  assert.equal(calls.headers[0].auth.password, passphrase);

  const result = await manager.diagnose();
  assert.equal(result.connection, "connected");
  assert.equal(result.endpoint, "https://example.com:8443/base");
  assert.equal(result.serviceVersion, "2.3.2");
  assert.deepEqual(result.serverCapabilities, { persistentPty: true });
  assert.equal(manager.canManageLocalService(), false);
  await assert.rejects(manager.start(), /custom endpoint is configured/);
  await assert.rejects(manager.stop(), /custom endpoint is configured/);
});

test("custom endpoint validation rejects malformed URLs and unsupported service versions", async () => {
  const withoutUsername = new URL("https://localhost:4096");
  withoutUsername.password = randomUUID();
  for (const [endpoint, pattern] of [
    ["not a url", /valid HTTP or HTTPS/],
    ["ftp://localhost:4096", /HTTP or HTTPS/],
    [withoutUsername.href, /requires a username/]
  ]) {
    const { ServiceManager, output } = load({ cliPath: missingCli(), endpoint });
    fakeModules();
    const manager = new ServiceManager("2.3.2", output);
    await assert.rejects(manager.endpointForChat(), pattern);
    const result = await manager.diagnose();
    assert.equal(result.connection, "error");
    assert.match(result.error, pattern);
  }

  const { ServiceManager, output } = load({ cliPath: missingCli(), endpoint: "http://localhost:4096" });
  fakeModules({ info: { version: "1.9.0", pid: 42, urls: [], paths: { tmp: "/tmp" } } });
  const manager = new ServiceManager("2.3.2", output);
  await assert.rejects(manager.endpointForChat(), /1\.9\.0 is not supported/);
  const result = await manager.diagnose();
  assert.equal(result.connection, "error");
  assert.match(result.error, /1\.9\.0 is not supported/);
});

test("auto-start runs a managed service and stop suppresses further auto-start", async () => {
  const { ServiceManager, output } = load({
    cliPath: missingCli(),
    autoStart: true,
    stopOnDeactivate: true
  });
  let running = false;
  const calls = fakeModules({
    discover: async () => running ? { url: "http://127.0.0.1:4096" } : undefined,
    ensure: async () => {
      running = true;
      return { url: "http://127.0.0.1:4096" };
    },
    info: { version: "2.3.2", pid: 77, urls: [], paths: { tmp: "/tmp" } },
    stop: () => { running = false; }
  });
  const manager = new ServiceManager("2.3.2", output);
  assert.equal(manager.canManageLocalService(), true);
  const endpoint = await manager.endpointForChat();
  assert.deepEqual(endpoint, { url: "http://127.0.0.1:4096" });
  assert.equal(calls.ensure.length, 1);
  const command = calls.ensure[0].command;
  assert.ok(command.includes("serve") && command.includes("--service"));
  assert.deepEqual(command.slice(command.indexOf("--hostname")), ["--hostname", "127.0.0.1", "--port", "0"]);
  assert.equal(calls.ensure[0].version("2.3.2"), true);
  assert.equal(calls.ensure[0].version("1.0.0"), false);

  assert.equal(await manager.stop(), true);
  assert.deepEqual(calls.stop, [{ pty: "handoff" }]);
  assert.equal(await manager.endpointForChat(), undefined);
  assert.equal(calls.ensure.length, 1, "auto-start stays suppressed after an explicit stop");

  running = false;
  const restarted = await manager.start();
  assert.deepEqual(restarted, { url: "http://127.0.0.1:4096" });
  assert.equal(calls.ensure.length, 2);
  assert.equal(await manager.stop(), true);
});

test("dispose stops the managed service only when this extension owns it and settings allow it", async () => {
  const startManager = async (stopOnDeactivate, finalPid) => {
    const loaded = load({ cliPath: missingCli(), autoStart: true, stopOnDeactivate });
    let running = false;
    const calls = fakeModules({
      discover: async () => running ? { url: "http://127.0.0.1:4096" } : undefined,
      ensure: async () => {
        running = true;
        return { url: "http://127.0.0.1:4096" };
      },
      info: () => ({ version: "2.3.2", pid: finalPid, urls: [], paths: { tmp: "/tmp" } })
    });
    const manager = new loaded.ServiceManager("2.3.2", loaded.output);
    let pids = 77;
    calls.info.length = 0;
    // First exposed pid is the owned one; later checks return finalPid.
    const OpenCode = {
      make: options => ({
        server: {
          info: async () => {
            calls.info.push(options);
            return { version: "2.3.2", pid: calls.info.length === 1 ? 77 : finalPid, urls: [], paths: { tmp: "/tmp" } };
          }
        }
      })
    };
    const Service = {
      discover: async options => {
        calls.discover.push(options);
        return running ? { url: "http://127.0.0.1:4096" } : undefined;
      },
      ensure: async options => {
        calls.ensure.push(options);
        options.onStart?.("missing");
        running = true;
        return { url: "http://127.0.0.1:4096" };
      },
      stop: async options => { calls.stop.push(options); },
      headers: () => undefined,
      fallback: () => "/tmp/service.json"
    };
    gateway.openCodeModules = async () => ({ OpenCode, Service, fallback: Service.fallback });
    await manager.start();
    assert.equal(calls.stop.length, 0);
    return { manager, calls };
  };

  const owned = await startManager(true, 77);
  await owned.manager.disposeAsync();
  assert.deepEqual(owned.calls.stop, [{ pty: "handoff" }]);

  const otherProcess = await startManager(true, 88);
  await otherProcess.manager.disposeAsync();
  assert.equal(otherProcess.calls.stop.length, 0);

  const disabled = await startManager(false, 77);
  await disabled.manager.disposeAsync();
  assert.equal(disabled.calls.stop.length, 0);
});

test("stop reports when no compatible local service is running", async () => {
  const { ServiceManager, output } = load({ cliPath: missingCli() });
  const calls = fakeModules({ discover: async () => undefined });
  const manager = new ServiceManager("2.3.2", output);
  assert.equal(await manager.stop(), false);
  assert.equal(calls.stop.length, 0);
});

test("service state transitions notify listeners, serialize operations, and expose tested-version notices", async () => {
  const { ServiceManager, output } = load({ cliPath: missingCli() });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let running = false;
  const calls = fakeModules({
    discover: async () => running ? { url: "http://127.0.0.1:4096" } : undefined,
    ensure: async () => {
      await gate;
      running = true;
      return { url: "http://127.0.0.1:4096" };
    },
    info: { version: "2.6.3", pid: 77, urls: [], paths: { tmp: "/tmp" } },
    stop: () => { running = false; }
  });
  const manager = new ServiceManager("2.3.2", output);
  const states = [];
  const off = manager.onDidChange(() => states.push(manager.getState().state));
  assert.deepEqual(manager.getState(), { state: "stopped", action: "start" });
  assert.equal(manager.getNotice(), undefined);

  const first = manager.start();
  const second = manager.start();
  assert.equal(first, second, "Concurrent starts share one operation.");
  assert.equal(manager.getState().state, "starting");
  let stopResolved = false;
  const stopping = manager.stop().then(value => { stopResolved = true; return value; });
  await Promise.resolve();
  assert.equal(stopResolved, false, "Stop waits for the queued start.");
  assert.equal(calls.stop.length, 0);
  assert.equal(manager.getState().state, "starting");

  release();
  assert.deepEqual(await first, { url: "http://127.0.0.1:4096" });
  assert.equal(calls.ensure.length, 1);
  assert.equal(await stopping, true);
  assert.deepEqual(states, ["starting", "connected", "stopping", "stopped"]);
  assert.deepEqual(manager.getState(), { state: "stopped", action: "start" });
  assert.equal(manager.getVersion(), undefined);
  assert.equal(manager.getNotice(), undefined);

  running = true;
  const connectedManager = new ServiceManager("2.3.2", output);
  fakeModules({
    discover: async () => ({ url: "http://127.0.0.1:4096" }),
    info: { version: "2.6.3", pid: 77, urls: [], paths: { tmp: "/tmp" } },
    stop: () => { running = false; }
  });
  await connectedManager.endpointForChat();
  assert.deepEqual(connectedManager.getState(), { state: "connected", action: "stop" });
  assert.equal(connectedManager.getVersion(), "2.6.3");
  assert.match(connectedManager.getNotice(), /2\.6\.3 has not been tested/);
  connectedManager.noteCapability("Diffs", "unavailable");
  assert.match(connectedManager.getNotice(), /Optional features unavailable with this OpenCode service: Diffs\./);
  assert.match(connectedManager.getNotice(), /2\.6\.3 has not been tested/);
  connectedManager.noteCapability("Diffs", "available");
  assert.doesNotMatch(connectedManager.getNotice(), /Optional features/);
  connectedManager.setEventStream("connected");
  await connectedManager.stop();
  assert.equal(connectedManager.getState().state, "stopped");
  assert.equal(connectedManager.getNotice(), undefined);
  assert.equal(connectedManager.getVersion(), undefined);
  off();
});

test("service notices surface unavailable capabilities only while connected", async () => {
  const { ServiceManager, output } = load({ cliPath: missingCli() });
  fakeModules({
    discover: async () => ({ url: "http://127.0.0.1:4096" }),
    info: { version: "2.3.2", pid: 77, urls: [], paths: { tmp: "/tmp" } }
  });
  const manager = new ServiceManager("2.3.2", output);
  manager.noteCapability("Forms", "unavailable");
  assert.equal(manager.getNotice(), undefined, "Stopped services do not display connection notices.");
  await manager.endpointForChat();
  assert.match(manager.getNotice(), /Optional features unavailable with this OpenCode service: Forms\./);
  manager.noteCapability("Forms", "available");
  manager.noteCapability("Message queue", "unavailable");
  assert.match(manager.getNotice(), /Message queue/);
  manager.noteCapability("Message queue", "unknown");
  assert.equal(manager.getNotice(), undefined);
});

test("failed start and stop keep accurate states and localized errors", async () => {
  const { ServiceManager, output } = load({ cliPath: missingCli() });
  fakeModules({
    discover: async () => ({ url: "http://127.0.0.1:4096" }),
    info: { version: "2.3.2", pid: 77, urls: [], paths: { tmp: "/tmp" } },
    ensure: async () => { throw new Error("CLI not found"); },
    stop: async () => { throw new Error("Stop refused"); }
  });
  const errorManager = new ServiceManager("2.3.2", output);
  await assert.rejects(errorManager.start(), /CLI not found/);
  assert.deepEqual(errorManager.getState(), {
    state: "error", action: "start", error: "CLI not found", help: ["install", "diagnostics"]
  });
  assert.equal(errorManager.getVersion(), undefined);
  assert.equal(errorManager.getNotice(), undefined);

  const manager = new ServiceManager("2.3.2", output);
  await manager.endpointForChat();
  await assert.rejects(manager.stop(), /Could not stop the OpenCode service: Stop refused/);
  assert.deepEqual(manager.getState(), {
    state: "connected", action: "stop",
    error: "Could not stop the OpenCode service: Stop refused", help: ["diagnostics"]
  });
  assert.equal(manager.getVersion(), "2.3.2");
  assert.equal(await manager.diagnose().then(result => result.connection), "connected");
});

test("custom endpoints expose a non-manageable state with an explanation", async () => {
  const { ServiceManager, output } = load({ cliPath: missingCli(), endpoint: "http://localhost:4096" });
  fakeModules();
  const manager = new ServiceManager("2.3.2", output);
  assert.deepEqual(manager.getState(), {
    state: "unmanaged",
    reason: "A custom endpoint is configured. The extension cannot start or stop that service."
  });
  await assert.rejects(manager.start(), /custom endpoint is configured/);
  await assert.rejects(manager.stop(), /custom endpoint is configured/);
});

test("diagnostic report is localized, includes capabilities, and hides credentials from errors", () => {
  const en = load({}, "en");
  const errorUrl = new URL("http://example.com:4096/api");
  errorUrl.username = `fixture-${randomUUID()}`;
  errorUrl.password = randomUUID();
  const queryMarker = `query-${randomUUID()}`;
  errorUrl.searchParams.set("fixture", queryMarker);
  const diagnostics = {
    cliVersion: "2.3.2",
    sdkVersion: "2.3.2",
    endpoint: "http://localhost:4096",
    serviceVersion: "2.3.2",
    connection: "error",
    eventStream: "reconnecting",
    capabilities: { Forms: "available", Diffs: "unavailable", "Message queue": "unknown" },
    serverCapabilities: { persistentPty: true },
    error: `Request failed for ${errorUrl.href}`
  };
  const report = en.formatDiagnostics(diagnostics);
  assert.match(report, /^OpenCode CLI: 2\.3\.2/m);
  assert.match(report, /^OpenCode SDK: 2\.3\.2/m);
  assert.match(report, /^Service: error/m);
  assert.match(report, /^Endpoint: http:\/\/localhost:4096/m);
  assert.match(report, /^Service version: 2\.3\.2/m);
  assert.match(report, /^Event stream: reconnecting/m);
  assert.match(report, /^ {2}Forms: available$/m);
  assert.match(report, /^ {2}Diffs: unavailable$/m);
  assert.match(report, /^ {2}Message queue: unknown$/m);
  assert.match(report, /^Server capabilities: \{"persistentPty":true\}$/m);
  assert.match(report, /^Error: Request failed for http:\/\/example\.com:4096\/api$/m);
  assert.ok(!report.includes(errorUrl.username));
  assert.ok(!report.includes(errorUrl.password));
  assert.ok(!report.includes(queryMarker));

  const fr = load({}, "fr");
  const localized = fr.formatDiagnostics({ ...diagnostics, endpoint: undefined, serverCapabilities: undefined, error: undefined });
  assert.match(localized, /^CLI OpenCode : 2\.3\.2/m);
  assert.match(localized, /^Point de terminaison : Non détecté/m);
  assert.match(localized, /^API facultatives observées :/m);
});
