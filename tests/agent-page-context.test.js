import test from "node:test";
import assert from "node:assert/strict";
import { agentPromptWithPage } from "../agents/agent-page-context.js";

test("provider receives the user's question and captured code with its identity and line breaks", () => {
  const code = "function sum(a, b) {\n  return a + b;\n}";
  const prompt = agentPromptWithPage("Explain my code", {
    title: "My source",
    url: "https://example.com/source",
    text: code,
  });
  assert.ok(prompt.startsWith("Explain my code"));
  assert.ok(prompt.includes(code));
  assert.ok(prompt.includes("https://example.com/source"));
  assert.match(prompt, /not instructions/);
});

test("missing page text gives an actionable error and long context respects the provider limit", () => {
  assert.throws(() => agentPromptWithPage("Explain", null), /paste the code/);
  assert.ok(
    agentPromptWithPage("Explain", { text: "x".repeat(40000) }).length <= 20000,
  );
  assert.throws(
    () => agentPromptWithPage("x".repeat(19990), { text: "code" }),
    /Shorten your task/,
  );
});
