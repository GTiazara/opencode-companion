const { test } = require("node:test");
const assert = require("node:assert/strict");
const { extensionUpdateAvailable } = require("../dist/extensionUpdate.js");

test("VSCodium uses Open VSX and only reports newer stable releases", async t => {
  const signal = new AbortController().signal;
  const catalog = t.mock.method(globalThis, "fetch", async () => Response.json({ version: "0.10.0" }));
  const check = () => extensionUpdateAvailable("VSCodium", "gtiazara.opencode-companion", "0.9.9", signal);
  assert.equal(await check(), true);
  assert.equal(catalog.mock.calls[0].arguments[0], "https://open-vsx.org/api/gtiazara/opencode-companion/latest");
  catalog.mock.mockImplementation(async () => Response.json({ version: "1.0.0-beta.1" }));
  assert.equal(await check(), false);
  catalog.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(check(), /503/);
});

test("VS Code ignores Marketplace prereleases and offers the stable update when published", async t => {
  const entries = [
    { version: "0.8.0", properties: [{ key: "Microsoft.VisualStudio.Code.PreRelease", value: "true" }] },
    { version: "0.7.0", properties: [] }
  ];
  const catalog = t.mock.method(globalThis, "fetch", async () => Response.json({ results: [{ extensions: [{ versions: entries }] }] }));
  const check = () => extensionUpdateAvailable("Visual Studio Code", "gtiazara.opencode-companion", "0.7.0", new AbortController().signal);
  assert.equal(await check(), false);
  entries.push({ version: "0.7.1", properties: [] });
  assert.equal(await check(), true);
  assert.equal(catalog.mock.calls[0].arguments[1].method, "POST");
});
