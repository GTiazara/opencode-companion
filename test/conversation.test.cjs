const { test } = require("node:test");
const assert = require("node:assert/strict");
const { conversationMarkdown } = require("../dist/conversationExport.js");
const { contextTokens, usageTotals } = require("../dist/conversationUsage.js");

const labels = { user: "You", assistant: "OpenCode", tool: "Tool" };

test("Markdown export keeps prompts verbatim and omits reasoning and tool payloads", () => {
  const markdown = conversationMarkdown("  Fix\nbug ", [
    { id: "u1", role: "user", text: "Use ```js fences```" },
    { id: "a1", role: "assistant", parts: [
      { type: "reasoning", ordinal: 0, text: "secret thoughts" },
      { type: "tool", id: "t1", name: "read`file", state: "succeeded", output: "file content" },
      { type: "text", ordinal: 0, text: "Done." }
    ] },
    { id: "a2", role: "assistant", parts: [{ type: "reasoning", ordinal: 0, text: "only thinking" }] }
  ], labels);
  assert.equal(markdown, "# Fix bug\n\n## You\n\n````text\nUse ```js fences```\n````\n\n" +
    "## OpenCode\n\n- Tool: `readfile` (succeeded)\n\nDone.\n");
});

test("usage sums session tokens and measures context from the latest answer", () => {
  assert.deepEqual(usageTotals({ cost: 0.5, tokens: { input: 10, output: 2, reasoning: 3, cache: { read: 4, write: 1 } } }),
    { tokens: 20, cost: 0.5 });
  assert.deepEqual(usageTotals({ cost: Number.NaN }), { tokens: 0, cost: 0 });
  const answer = tokens => ({ type: "assistant", tokens });
  assert.equal(contextTokens([
    answer({ input: 1000, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }),
    answer({ input: 200, output: 30, reasoning: 99, cache: { read: 70, write: 0 } }),
    { type: "user" },
    answer(undefined)
  ]), 300);
  assert.equal(contextTokens([{ type: "user" }]), undefined);
});
