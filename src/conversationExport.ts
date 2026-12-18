import type { ChatMessage } from "../media/chatProtocol.js";

export type ExportLabels = { user: string; assistant: string; tool: string };

function fence(text: string): string {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), match => match[0].length));
  return "`".repeat(longest + 1);
}

/** Markdown transcript without reasoning or tool payloads, which may be long or sensitive. */
export function conversationMarkdown(title: string, messages: readonly ChatMessage[], labels: ExportLabels): string {
  const sections = [`# ${title.replace(/\s+/g, " ").trim()}`];
  for (const message of messages) {
    if (message.role === "user") {
      const marker = fence(message.text);
      sections.push(`## ${labels.user}`, `${marker}text\n${message.text}\n${marker}`);
      continue;
    }
    const body = message.parts.flatMap(part => {
      if (part.type === "text") return part.text.trim() ? [part.text.trim()] : [];
      if (part.type === "tool") return [`- ${labels.tool}: \`${(part.name ?? "?").replace(/`/g, "")}\`${part.state ? ` (${part.state})` : ""}`];
      return [];
    });
    if (body.length) sections.push(`## ${labels.assistant}`, body.join("\n\n"));
  }
  return `${sections.join("\n\n")}\n`;
}
