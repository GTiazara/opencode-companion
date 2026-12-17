const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function loadTerminalOutput(vscode) {
  const modulePath = require.resolve("../dist/terminalOutput.js");
  delete require.cache[modulePath];
  const load = Module._load;
  Module._load = function (id, ...args) {
    return id === "vscode" ? vscode : load.call(this, id, ...args);
  };
  try { return require(modulePath); }
  finally { Module._load = load; }
}

test("captures only the requested integrated terminal and strips terminal control sequences", async () => {
  let started;
  const { captureNextTerminalOutput } = loadTerminalOutput({
    window: { onDidStartTerminalShellExecution: listener => {
      started = listener;
      return { dispose() {} };
    } },
    l10n: { t: message => message }
  });
  const terminal = {};
  const result = captureNextTerminalOutput(terminal, 1000);
  const execution = { read: async function* () {
    yield "\u001b[31mred\u001b[0m";
    yield "\r\n";
  } };
  started({ terminal: {}, execution });
  started({ terminal, execution });
  assert.equal(await result, "red");
});

test("terminal output capture times out when no command starts", async () => {
  const { captureNextTerminalOutput } = loadTerminalOutput({
    window: { onDidStartTerminalShellExecution: () => ({ dispose() {} }) },
    l10n: { t: message => message }
  });
  await assert.rejects(captureNextTerminalOutput({}, 5), /Timed out waiting/);
});
