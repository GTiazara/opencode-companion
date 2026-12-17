import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client";

type Event = ReturnType<OpenCodeClient["event"]["subscribe"]> extends AsyncIterable<infer T> ? T : never;
type Tool = {
  type: "tool"; id: string; name?: string; state?: "preparing" | "running" | "succeeded" | "failed";
  input?: string; output?: string; error?: string;
};
export type Part = { type: "text" | "reasoning"; ordinal: number; text: string; complete?: boolean } | Tool;
export type ChatMessage = { id: string; role: "user"; text: string } |
  { id: string; role: "assistant"; parts: Part[]; duration?: number };

function safeDetail(value: string): string {
  return value
    .replace(/-----BEGIN [^\n]+PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]+PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/\bBearer[ \t]+[^\s"',;]+/gi, "Bearer [redacted]")
    .replace(/(["']?[\w-]*(?:password|secret|token|api[_-]?key|authorization)[\w-]*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;}]+)/gi, "$1[redacted]");
}

function toolOutput(content?: ReadonlyArray<{ type: string; text?: string; name?: string | null }>): string | undefined {
  return content?.map(part => part.type === "text" ? part.text : part.name).filter(Boolean).join("\n");
}

function toolPart(part: Tool): Tool {
  for (const key of ["input", "output", "error"] as const) {
    if (part[key] !== undefined) part[key] = safeDetail(part[key]).slice(0, 4001);
  }
  return part;
}

export function toChatMessages(messages: SessionMessageInfo[]): ChatMessage[] {
  return messages.flatMap((message): ChatMessage[] => {
    if (message.type === "user") return [{ id: message.id, role: "user", text: message.text }];
    if (message.type !== "assistant") return [];
    const parts = message.content.map((part, ordinal): Part => {
      if (part.type !== "tool") {
        return {
          type: part.type, ordinal, text: part.text,
          complete: (part.type === "reasoning" && part.time?.completed != null) || message.time?.completed != null
        };
      }
      const state = part.state;
      return toolPart({
        type: "tool", id: part.id, name: part.name,
        state: state.status === "streaming" ? "preparing" : state.status === "completed" ? "succeeded" :
          state.status === "error" ? "failed" : "running",
        input: JSON.stringify(state.input, null, 2),
        output: "content" in state ? toolOutput(state.content) : undefined,
        error: state.status === "error" ? state.error.message : undefined
      });
    });
    const { created, completed } = message.time ?? {};
    return parts.length || (created != null && completed != null)
      ? [{ id: message.id, role: "assistant", parts, duration: created != null && completed != null ? Math.max(0, completed - created) : undefined }]
      : [];
  });
}

export function activityUpdate(event: Event): { id: string; part: Part; append?: boolean } | undefined {
  switch (event.type) {
    case "session.text.delta":
    case "session.reasoning.delta": {
      const { assistantMessageID: id, ordinal, delta: text } = event.data;
      return { id, part: { type: event.type === "session.text.delta" ? "text" : "reasoning", ordinal, text }, append: true };
    }
    case "session.text.ended":
    case "session.reasoning.ended": {
      const { assistantMessageID: id, ordinal, text } = event.data;
      return { id, part: { type: event.type === "session.text.ended" ? "text" : "reasoning", ordinal, text, complete: true } };
    }
    case "session.tool.input.started":
      return { id: event.data.assistantMessageID, part: { type: "tool", id: event.data.id, name: event.data.name, state: "preparing" } };
    case "session.tool.input.ended":
      return { id: event.data.assistantMessageID, part: toolPart({ type: "tool", id: event.data.id, input: event.data.text }) };
    case "session.tool.called":
      return { id: event.data.assistantMessageID, part: toolPart({
        type: "tool", id: event.data.id, state: "running", input: JSON.stringify(event.data.input, null, 2)
      }) };
    case "session.tool.progress":
      return { id: event.data.assistantMessageID, part: { type: "tool", id: event.data.id, state: "running" } };
    case "session.tool.success":
    case "session.tool.failed":
      return { id: event.data.assistantMessageID, part: toolPart({
        type: "tool", id: event.data.id, state: event.type === "session.tool.success" ? "succeeded" : "failed",
        output: toolOutput(event.data.content), error: event.type === "session.tool.failed" ? event.data.error.message : undefined
      }) };
  }
}
