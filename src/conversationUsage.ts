import type { SessionMessageInfo } from "@opencode/client";

export type TokenUsage = { input: number; output: number; reasoning: number; cache: { read: number; write: number } };
export type UsageTotals = { tokens: number; cost: number };

const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

export function totalTokens(tokens?: TokenUsage): number {
  if (!tokens) return 0;
  return count(tokens.input) + count(tokens.output) + count(tokens.reasoning) +
    count(tokens.cache?.read) + count(tokens.cache?.write);
}

export function usageTotals(usage: { tokens?: TokenUsage; cost?: number }): UsageTotals {
  const cost = typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost > 0 ? usage.cost : 0;
  return { tokens: totalTokens(usage.tokens), cost };
}

/** Tokens the model will re-read on the next turn: the last answer's prompt, cache and output. */
export function contextTokens(messages: readonly SessionMessageInfo[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.type !== "assistant" || !message.tokens) continue;
    const { input, output, cache } = message.tokens;
    const size = count(input) + count(output) + count(cache?.read) + count(cache?.write);
    if (size) return size;
  }
}
