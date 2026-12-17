(function () {
  function partKey(part) {
    return part.type === "tool" ? `tool:${part.id}` : `${part.type}:${part.ordinal}`;
  }

  function mergeSnapshot(previous, items) {
    const saved = new Set(items.map(item => item.id));
    const partials = new Map();
    let anchor;
    for (const [id, item] of previous) {
      if (saved.has(id)) anchor = id;
      else if (item.role === "assistant") {
        const group = partials.get(anchor) ?? [];
        group.push([id, item]);
        partials.set(anchor, group);
      }
    }

    const next = new Map(partials.get(undefined));
    for (const item of items) {
      if (item.role === "user") {
        next.set(item.id, item);
      } else {
        const live = previous.get(item.id)?.parts;
        const parts = new Map(item.parts.map(part => {
          const key = partKey(part);
          const current = live?.get(key);
          if (part.type === "tool") {
            const terminal = part.state === "succeeded" || part.state === "failed";
            return [key, terminal ? part : { ...part, ...current }];
          }
          return [key, !part.complete && current?.text?.startsWith(part.text) ? current : part];
        }));
        for (const [key, part] of live ?? []) {
          if (!parts.has(key)) parts.set(key, part);
        }
        next.set(item.id, { ...item, parts });
      }
      for (const [id, partial] of partials.get(item.id) ?? []) next.set(id, partial);
    }
    return next;
  }

  function applyActivity(item, { id, part, append }) {
    const key = partKey(part);
    const previous = item?.parts?.get(key);
    if (append && previous?.complete) return item;
    const parts = new Map(item?.parts);
    parts.set(key, part.type === "tool" ? { ...previous, ...part } :
      append ? { ...part, text: (previous?.text ?? "") + part.text } : part);
    return { ...item, id, role: "assistant", parts };
  }

  const state = { mergeSnapshot, applyActivity };
  if (typeof module === "object" && module.exports) module.exports = state;
  else globalThis.transcriptState = state;
}());
