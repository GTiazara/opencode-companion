(function () {
  const parser = globalThis.markdownit({ html: false, breaks: true });
  const tags = {
    paragraph: "p", blockquote: "blockquote", bullet_list: "ul", ordered_list: "ol",
    list_item: "li", em: "em", strong: "strong", s: "s", table: "table",
    thead: "thead", tbody: "tbody", tr: "tr", th: "th", td: "td"
  };
  const languages = new Set(["markup", "html", "xml", "svg", "css", "clike",
    "javascript", "js", "typescript", "ts", "json", "python", "py", "bash", "sh", "shell"]);

  function appendHighlighted(node, token) {
    if (typeof token === "string") node.append(token);
    else if (Array.isArray(token)) {
      for (const child of token) appendHighlighted(node, child);
    } else {
      const span = document.createElement("span");
      span.className = `token ${token.type}`;
      appendHighlighted(span, token.content);
      node.append(span);
    }
  }

  function codeBlock(token, copy) {
    const block = document.createElement("div");
    block.className = "code-block";
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    const language = token.info.trim().split(/\s+/, 1)[0].toLowerCase();
    const grammar = languages.has(language) && Prism.languages[language];
    if (grammar && token.content.length <= 12000) {
      appendHighlighted(code, Prism.tokenize(token.content, grammar));
    } else code.textContent = token.content;
    pre.append(code);
    block.append(copy(token.content, true), pre);
    return block;
  }

  function externalLink(value) {
    try {
      const url = new URL(value);
      if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }

  function sourceReference(value) {
    if (typeof value !== "string" || value.startsWith("/") || value.includes("\\") ||
        /^[a-z][a-z\d+.-]*:/i.test(value)) return;
    let path = value;
    let line = 1;
    const fragment = /#L(\d+)$/i.exec(path);
    if (fragment) {
      line = Number(fragment[1]);
      path = path.slice(0, fragment.index);
    } else {
      const suffix = /:(\d+)(?::\d+)?$/.exec(path);
      if (suffix) {
        line = Number(suffix[1]);
        path = path.slice(0, suffix.index);
      }
    }
    if (!path || !Number.isSafeInteger(line) || line < 1 ||
        !/(?:^|\/)[^/]+\.[A-Za-z0-9_-]+$/.test(path) ||
        path.split("/").some(part => !part || part === "." || part === "..")) return;
    return { path, line };
  }

  function appendFileLinks(parent, content, openFile) {
    const pattern = /(?<![\w/@.-])((?:[\w@.-]+\/)*[\w@.-]+\.[A-Za-z0-9_-]+(?::\d+(?::\d+)?)?)(?![\w/.-])/g;
    let cursor = 0;
    for (const match of content.matchAll(pattern)) {
      const reference = sourceReference(match[1]);
      if (!reference) continue;
      const start = match.index;
      parent.append(content.slice(cursor, start));
      const link = document.createElement("a");
      link.href = "#";
      link.textContent = match[1];
      link.addEventListener("click", event => {
        event.preventDefault();
        openFile(reference.path, reference.line);
      });
      parent.append(link);
      cursor = start + match[1].length;
    }
    parent.append(content.slice(cursor));
  }

  globalThis.renderChatMarkdown = (source, copy, openLink, openFile) => {
    const root = document.createElement("div");
    root.className = "markdown";
    const stack = [root];
    function render(tokens) {
      for (const token of tokens) {
        const parent = stack.at(-1);
        const kind = token.type.replace(/_(?:open|close)$/, "");
        if (token.hidden) continue;
        if (token.nesting === -1) stack.pop();
        else if (token.nesting === 1) {
          let node;
          if (kind === "link") {
            const href = externalLink(token.attrGet("href"));
            const reference = sourceReference(token.attrGet("href"));
            node = document.createElement(href || reference ? "a" : "span");
            if (href) {
              node.href = href;
              node.addEventListener("click", event => {
                event.preventDefault();
                openLink(href);
              });
            } else if (reference) {
              node.href = "#";
              node.addEventListener("click", event => {
                event.preventDefault();
                openFile(reference.path, reference.line);
              });
            }
          } else {
            const tag = kind === "heading" && /^h[1-6]$/.test(token.tag) ? token.tag :
              Object.hasOwn(tags, kind) ? tags[kind] : "span";
            node = document.createElement(tag);
            if (tag === "ol" && token.attrGet("start")) node.start = Number(token.attrGet("start"));
          }
          parent.append(node);
          stack.push(node);
        } else if (token.type === "inline") render(token.children);
        else if (token.type === "fence" || token.type === "code_block") parent.append(codeBlock(token, copy));
        else if (token.type === "code_inline") {
          const code = document.createElement("code");
          code.textContent = token.content;
          parent.append(code);
        } else if (token.type === "softbreak" || token.type === "hardbreak") parent.append(document.createElement("br"));
        else if (token.type === "hr") parent.append(document.createElement("hr"));
        else if (token.type === "image") parent.append(token.content);
        else if (token.content) appendFileLinks(parent, token.content, openFile);
      }
    }
    render(parser.parse(source, {}));
    return root;
  };
}());
