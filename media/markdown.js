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

  globalThis.renderChatMarkdown = (source, copy, openLink) => {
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
            node = document.createElement(href ? "a" : "span");
            if (href) {
              node.href = href;
              node.addEventListener("click", event => {
                event.preventDefault();
                openLink(href);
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
        else if (token.type === "image" || token.content) parent.append(token.content);
      }
    }
    render(parser.parse(source, {}));
    return root;
  };
}());
