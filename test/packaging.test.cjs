const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

test("the VSIX includes runtime files and licenses, not project development files", () => {
  const cli = path.join(path.dirname(require.resolve("@vscode/vsce/package.json")), "vsce");
  const files = execFileSync(process.execPath, [cli, "ls", "--no-yarn"], {
    encoding: "utf8",
    timeout: 30000
  }).trim().split(/\r?\n/);
  for (const required of [
    "package.json", "package.nls.json", "package.nls.fr.json", "l10n/bundle.l10n.fr.json",
    "README.md", "README.fr.md", "LICENSE", "THIRD_PARTY_NOTICES",
    "dist/extension.js", "dist/chatController.js", "dist/chatWebview.js", "dist/openCodeGateway.js", "dist/serviceManager.js", "dist/serviceActions.js",
    "dist/workspaceContext.js", "dist/terminalOutput.js", "dist/codeChanges.js", "dist/ignoredChanges.js",
    "media/chat.js", "media/chatProtocol.js", "media/transcriptState.js", "media/chat.css", "media/icon.svg", "media/marketplace-icon.png",
    "node_modules/@opencode/client/dist/promise/index.js",
    "node_modules/@opencode/client/dist/promise/service.js",
    "node_modules/effect/LICENSE", "node_modules/@standard-schema/spec/LICENSE",
    "media/markdown.js", "node_modules/markdown-it/dist/markdown-it.min.js", "node_modules/markdown-it/LICENSE",
    "node_modules/prismjs/prism.js", "node_modules/prismjs/LICENSE",
    ...["typescript", "json", "python", "bash"].map(language => `node_modules/prismjs/components/prism-${language}.min.js`),
    "node_modules/punycode.js/LICENSE-MIT.txt", "node_modules/uc.micro/LICENSE.txt"
  ]) {
    assert.ok(files.includes(required), `Missing ${required}`);
  }
  const projectFiles = /^(?:package\.json|package\.nls(?:\.fr)?\.json|l10n\/bundle\.l10n\.fr\.json|README(?:\.fr)?\.md|LICENSE|CHANGELOG\.md|THIRD_PARTY_NOTICES|dist\/[^/]+\.js|media\/[^/]+\.(?:js|css|svg|png))$/;
  const sdkFiles = /^node_modules\/(?:@opencode\/(?:client|schema|protocol)|@standard-schema\/spec|effect)\/(?:package\.json|LICENSE|dist\/.*\.(?:js|cjs))$/;
  const markdownFiles = /^node_modules\/(?:(?:markdown-it|prismjs)\/(?:package\.json|LICENSE)|markdown-it\/dist\/markdown-it\.min\.js|prismjs\/(?:prism\.js|components\/prism-(?:typescript|json|python|bash)\.min\.js)|(?:argparse|(?:markdown-it\/node_modules\/)?entities|linkify-it|mdurl)\/LICENSE|punycode\.js\/LICENSE-MIT\.txt|uc\.micro\/LICENSE\.txt)$/;
  const invalid = files.filter(file => ![projectFiles, sdkFiles, markdownFiles].some(pattern => pattern.test(file)));
  assert.deepEqual(invalid, []);
});

test("the extension overview icon is a packaged PNG of at least 128 pixels", () => {
  const manifest = require("../package.json");
  assert.equal(manifest.capabilities?.virtualWorkspaces, true);
  assert.equal(manifest.icon, "media/marketplace-icon.png");
  const icon = fs.readFileSync(path.join(__dirname, "..", manifest.icon));
  assert.deepEqual(icon.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.ok(icon.readUInt32BE(16) >= 128 && icon.readUInt32BE(20) >= 128);
});
