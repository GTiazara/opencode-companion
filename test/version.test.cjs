const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const load = Module._load;
Module._load = function (id, ...args) {
  return id === "vscode" ? {} : load.call(this, id, ...args);
};
let supportsOpenCodeVersion;
try { ({ supportsOpenCodeVersion } = require("../dist/extension.js")); }
finally { Module._load = load; }

test("accepts stable OpenCode versions from 2.0.0 onwards", () => {
  for (const version of ["2.0.0", "2.0.0+build.1", "2.2.99", "2.3.1", "2.3.2", "2.3.3", "2.4.0", "2.10.0", "3.0.0", "2.3.2+build.1"]) {
    assert.equal(supportsOpenCodeVersion(version), true, version);
  }
});

test("rejects older, prerelease and malformed versions", () => {
  for (const version of ["1.99.99", "2.0.0-rc.1", "2.3.2-rc.1", "2.4.0-beta", "2.3", "v2.3.2", "02.3.2", ""]) {
    assert.equal(supportsOpenCodeVersion(version), false, version);
  }
});
