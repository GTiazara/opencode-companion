const { test } = require("node:test");
const assert = require("node:assert/strict");
const { OpenCodeGateway, isTestedOpenCodeVersion, supportsOpenCodeVersion } = require("../dist/openCodeGateway.js");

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

test("marks only stable 2.0.x to 2.3.x service versions as tested", () => {
  for (const version of ["2.0.0", "2.0.1", "2.1.7", "2.2.99", "2.3.0", "2.3.2", "2.3.9", "2.3.2+build.1"]) {
    assert.equal(isTestedOpenCodeVersion(version), true, version);
  }
  for (const version of ["2.4.0", "2.6.3", "2.10.0", "3.0.0", "1.9.0", "2.3.2-rc.1", "2.4.0-beta", "v2.3.2", ""]) {
    assert.equal(isTestedOpenCodeVersion(version), false, version);
  }
});

test("probes optional SDK capabilities without requiring their methods", () => {
  const complete = new OpenCodeGateway({
    session: {
      form: { list: async () => [] },
      diff: async () => [],
      inbox: { list: async () => [] }
    }
  }, "/workspace");
  assert.deepEqual(complete.probeCapabilities(), { Forms: true, Diffs: true, "Message queue": true });

  const partial = new OpenCodeGateway({
    session: { form: { list: async () => [] } }
  }, "/workspace");
  assert.deepEqual(partial.probeCapabilities(), { Forms: true, Diffs: false, "Message queue": false });

  const minimal = new OpenCodeGateway({ session: {} }, "/workspace");
  assert.deepEqual(minimal.probeCapabilities(), { Forms: false, Diffs: false, "Message queue": false });
});
