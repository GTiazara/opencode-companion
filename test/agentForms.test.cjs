const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateFormAnswer } = require("../dist/agentForms.js");

test("accepts valid answers for every supported field type and ignores hidden conditional fields", () => {
  const fields = [
    { key: "name", type: "string", required: true, minLength: 2, maxLength: 10 },
    { key: "email", type: "string", format: "email" },
    { key: "site", type: "string", format: "uri" },
    { key: "plan", type: "string", required: true, custom: true,
      options: [{ value: "safe", label: "Safe" }] },
    { key: "count", type: "integer", required: true, minimum: 1, maximum: 3 },
    { key: "ratio", type: "number", minimum: 0, maximum: 1 },
    { key: "enabled", type: "boolean", required: true },
    { key: "topics", type: "multiselect", required: true, minItems: 1, maxItems: 2, custom: true,
      options: [{ value: "tests", label: "Tests" }] },
    { key: "docs", type: "string", required: true,
      when: [{ key: "enabled", op: "eq", value: true }] },
    { key: "external", type: "external", url: "https://example.com" }
  ];
  assert.equal(validateFormAnswer(fields, {
    name: "Ada", email: "ada@example.com", site: "https://example.com", plan: "custom plan",
    count: 2, ratio: 0.5, enabled: false, topics: ["tests", "release"]
  }), undefined);
});

test("reports the first invalid field with a stable reason", () => {
  const fields = [
    { key: "name", type: "string", required: true, minLength: 2 },
    { key: "code", type: "string", pattern: "[A-Z]+" },
    { key: "email", type: "string", format: "email" },
    { key: "count", type: "integer", minimum: 1, maximum: 3 },
    { key: "enabled", type: "boolean" },
    { key: "plan", type: "string", options: [{ value: "safe", label: "Safe" }] },
    { key: "topics", type: "multiselect", required: true, maxItems: 1,
      options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }
  ];
  assert.deepEqual(validateFormAnswer(fields, { name: "A", enabled: false, plan: "safe", topics: ["a"] }),
    { key: "name", reason: "length" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", code: "abc", enabled: false, plan: "safe", topics: ["a"] }),
    { key: "code", reason: "pattern" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", email: "nope", enabled: false, plan: "safe", topics: ["a"] }),
    { key: "email", reason: "format" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", count: 1.5, enabled: false, plan: "safe", topics: ["a"] }),
    { key: "count", reason: "type" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", count: 4, enabled: false, plan: "safe", topics: ["a"] }),
    { key: "count", reason: "range" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", enabled: "yes", plan: "safe", topics: ["a"] }),
    { key: "enabled", reason: "type" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", enabled: false, plan: "other", topics: ["a"] }),
    { key: "plan", reason: "options" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", enabled: false, plan: "safe" }),
    { key: "topics", reason: "required" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", enabled: false, plan: "safe", topics: ["a", "b"] }),
    { key: "topics", reason: "range" });
  assert.deepEqual(validateFormAnswer(fields, { name: "Ada", enabled: false, plan: "safe", topics: ["a"], extra: true }),
    { key: "extra", reason: "unknown" });
});

test("uses defaults to evaluate conditional requirements and rejects hidden or external answers", () => {
  const fields = [
    { key: "enabled", type: "boolean", default: true },
    { key: "advanced", type: "string", required: true,
      when: [{ key: "enabled", op: "eq", value: true }] },
    { key: "hiddenField", type: "string", hidden: true, required: true },
    { key: "external", type: "external", url: "https://example.com" }
  ];
  assert.deepEqual(validateFormAnswer(fields, { enabled: true }), { key: "advanced", reason: "required" });
  assert.deepEqual(validateFormAnswer(fields, {}), { key: "advanced", reason: "required" });
  assert.equal(validateFormAnswer(fields, { enabled: false }), undefined);
  assert.deepEqual(validateFormAnswer(fields, { enabled: true, advanced: "ok", external: "x" }),
    { key: "external", reason: "hidden" });
  assert.deepEqual(validateFormAnswer(fields, { enabled: true, advanced: "ok", hiddenField: "x" }),
    { key: "hiddenField", reason: "hidden" });
});

test("validates custom string answers and optional empty strings", () => {
  const fields = [
    { key: "choice", type: "string", custom: true, options: [{ value: "a", label: "A" }] },
    { key: "fixed", type: "string", options: [{ value: "a", label: "A" }] },
    { key: "email", type: "string", format: "email" }
  ];
  assert.equal(validateFormAnswer(fields, { choice: "custom", fixed: "a" }), undefined);
  assert.equal(validateFormAnswer(fields, { choice: "", fixed: "", email: "" }), undefined);
  assert.deepEqual(validateFormAnswer(fields, { choice: "custom", fixed: "b" }),
    { key: "fixed", reason: "options" });
});
