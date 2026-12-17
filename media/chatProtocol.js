(function () {
  const string = value => typeof value === "string";
  const boolean = value => typeof value === "boolean";
  const optional = check => value => value === undefined || check(value);
  const array = check => value => Array.isArray(value) && value.every(check);
  const oneOf = (...values) => value => values.includes(value);
  const shape = fields => value => value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(fields).every(([key, check]) => check(value[key]));
  const session = { sessionID: string };
  const text = { text: string };
  const empty = {};
  const part = value => (value?.type === "tool" ? shape({
    id: string, name: optional(string), state: optional(oneOf("preparing", "running", "succeeded", "failed")),
    input: optional(string), output: optional(string), error: optional(string)
  }) : shape({
    type: oneOf("text", "reasoning"), ordinal: Number.isInteger, text: string, complete: optional(boolean)
  }))(value);
  const chatMessage = value => (value?.role === "user" ? shape({ id: string, ...text }) : shape({
    role: oneOf("assistant"), id: string, parts: array(part), duration: optional(Number.isFinite)
  }))(value);

  const incoming = {
    ready: { sessionID: optional(string) }, refresh: empty, new: empty,
    select: session, delete: session, stop: session, rename: session,
    retry: { ...session, messageID: string }, model: { ...session, modelKey: string },
    agent: { ...session, agentName: string },
    send: text, copy: text, openLink: { url: string },
    permission: { requestID: string, decision: oneOf("once", "reject") }
  };
  const outgoing = {
    status: { message: string }, error: { message: string },
    sessions: { sessions: array(shape({ id: string, title: string })), truncated: boolean },
    agents: { agents: array(shape({ name: string, label: string, description: optional(string) })) },
    models: { models: array(shape({ id: string, key: string, providerID: string, name: string })) },
    modelSelection: { key: string, label: string },
    agentSelection: { name: string, label: string },
    permissions: { permissions: array(shape({
      id: string, action: string, resources: array(string), message: optional(value => value === null || string(value))
    })) },
    selected: { ...session, title: string }, deleted: session, renamed: { ...session, title: string },
    messages: { ...session, messages: array(chatMessage), retryID: optional(string) },
    activity: { ...session, id: string, part, append: optional(boolean) },
    execution: { ...session, stopping: boolean, canStop: boolean, execution: optional(shape({
      state: oneOf("running", "retrying", "finished", "interrupted", "failed"),
      started: optional(Number.isFinite), ended: optional(Number.isFinite), detail: optional(string)
    })) },
    sent: { ...session, ...text, retry: boolean },
    modelChanged: empty, modelChangeFailed: empty, agentChanged: empty, agentChangeFailed: empty,
    deleteFinished: empty, renameFinished: empty, sendFailed: empty, copied: empty
  };
  const check = (variants, value) => typeof value?.type === "string" && Object.hasOwn(variants, value.type) &&
    shape(variants[value.type])(value);
  const protocol = {
    isIncoming: value => check(incoming, value),
    isOutgoing: value => check(outgoing, value)
  };
  if (typeof module === "object" && module.exports) module.exports = protocol;
  else globalThis.chatProtocol = protocol;
}());
