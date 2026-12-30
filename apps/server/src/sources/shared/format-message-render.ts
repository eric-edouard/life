// Plain-text, native wire body, and capability-gated HTML renderers for shared message formatting.

import type { FormattingFeature } from "./chat-contract";
import type {
  BlockNode,
  FormattingSyntax,
  InlineNode,
} from "./format-message-inline";

export const escapeHtml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const enforceNonEmpty = (original: string, rendered: string): string =>
  original.trim() !== "" && rendered.trim() === "" ? original : rendered;

const linkAsPlain = (label: string, href: string, safe: boolean) => {
  if (!safe) {
    return label;
  }
  const cleanHref = href.trim();
  if (
    label === cleanHref ||
    label === cleanHref.replace(/^mailto:/, "") ||
    label === cleanHref.replace(/^https?:\/\//, "")
  ) {
    return label;
  }
  return `${label} (${cleanHref})`;
};

const imageAsPlain = (alt: string, href: string, safe: boolean) => {
  if (alt.length > 0 && safe) {
    return `${alt} (${href})`;
  }
  return alt.length > 0 ? alt : safe ? href : "";
};

function renderInlinesPlain(nodes: readonly InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "inline_code":
        case "mention":
          return n.text;
        case "image":
          return imageAsPlain(n.alt, n.href, n.safe);
        case "link":
          return linkAsPlain(renderInlinesPlain(n.children), n.href, n.safe);
        case "bold":
        case "italic":
        case "strikethrough":
        case "underline":
        case "spoiler":
          return renderInlinesPlain(n.children);
        default:
          return "";
      }
    })
    .join("");
}

function renderTablePlain(
  headers: readonly InlineNode[][],
  rows: readonly InlineNode[][][],
  renderCell: (nodes: readonly InlineNode[]) => string
): string {
  const head = headers.map(renderCell);
  return rows
    .map((row) =>
      row
        .map((cell, idx) => {
          const val = renderCell(cell);
          const col = head[idx] ?? "";
          return col.length > 0 && val.length > 0 ? `${col}: ${val}` : val;
        })
        .filter(Boolean)
        .join(" · ")
    )
    .filter(Boolean)
    .join("\n");
}

export function renderBlocksPlain(blocks: readonly BlockNode[]): string {
  return blocks
    .map((b) => {
      switch (b.kind) {
        case "paragraph":
          return b.lines.map(renderInlinesPlain).join("\n");
        case "heading":
          return renderInlinesPlain(b.children);
        case "code_block":
          return b.code;
        case "blockquote":
          return b.lines.map((l) => `> ${renderInlinesPlain(l)}`).join("\n");
        case "list":
          return b.items
            .map((item, idx) =>
              b.ordered
                ? `${item.marker || b.start + idx}. ${renderInlinesPlain(item.children)}`
                : `- ${renderInlinesPlain(item.children)}`
            )
            .join("\n");
        case "table":
          return renderTablePlain(b.headers, b.rows, renderInlinesPlain);
        default:
          return "";
      }
    })
    .join("\n\n");
}

interface BodyOptions {
  emitNative: boolean;
  preserveLiteral: boolean;
  supported: ReadonlySet<FormattingFeature>;
  syntax: FormattingSyntax;
}

const wrapDelimitedBody = (
  inner: string,
  feature: FormattingFeature,
  nativeDelim: string,
  literalDelim: string,
  opts: BodyOptions
): string => {
  if (opts.supported.has(feature)) {
    return opts.emitNative ? `${nativeDelim}${inner}${nativeDelim}` : inner;
  }
  return opts.preserveLiteral
    ? `${literalDelim}${inner}${literalDelim}`
    : inner;
};

function renderInlineBodyNode(n: InlineNode, opts: BodyOptions): string {
  const recurse = (children: readonly InlineNode[]) =>
    renderInlinesBody(children, opts);
  switch (n.kind) {
    case "text":
    case "mention":
      return n.text;
    case "inline_code":
      if (opts.supported.has("inline_code")) {
        return opts.emitNative ? `\`${n.text}\`` : n.text;
      }
      return opts.preserveLiteral ? n.raw : n.text;
    case "bold":
      return wrapDelimitedBody(
        recurse(n.children),
        "bold",
        opts.syntax === "whatsapp" ? "*" : "**",
        n.delim,
        opts
      );
    case "italic":
      return wrapDelimitedBody(
        recurse(n.children),
        "italic",
        "_",
        n.delim,
        opts
      );
    case "strikethrough":
      return wrapDelimitedBody(
        recurse(n.children),
        "strikethrough",
        opts.syntax === "whatsapp" ? "~" : "~~",
        n.delim,
        opts
      );
    case "underline": {
      const inner = recurse(n.children);
      return opts.supported.has("underline")
        ? opts.emitNative
          ? `<u>${inner}</u>`
          : inner
        : opts.preserveLiteral
          ? `<u>${inner}</u>`
          : inner;
    }
    case "spoiler":
      return wrapDelimitedBody(
        recurse(n.children),
        "spoiler",
        "||",
        "||",
        opts
      );
    case "image":
      return opts.preserveLiteral ? n.raw : imageAsPlain(n.alt, n.href, n.safe);
    case "link": {
      if (opts.supported.has("inline_link") && n.safe && !n.misleading) {
        const label = recurse(n.children);
        return opts.emitNative
          ? `[${label}](${n.href})`
          : linkAsPlain(label, n.href, n.safe);
      }
      return opts.preserveLiteral
        ? n.raw
        : linkAsPlain(recurse(n.children), n.href, n.safe);
    }
    default:
      return "";
  }
}

function renderInlinesBody(
  nodes: readonly InlineNode[],
  opts: BodyOptions
): string {
  return nodes.map((n) => renderInlineBodyNode(n, opts)).join("");
}

function renderBlockBodyNode(b: BlockNode, opts: BodyOptions): string {
  const inline = (nodes: readonly InlineNode[]) =>
    renderInlinesBody(nodes, opts);
  switch (b.kind) {
    case "paragraph":
      return b.lines.map(inline).join("\n");
    case "heading": {
      const inner = inline(b.children);
      if (opts.supported.has("headers")) {
        return opts.emitNative ? `${"#".repeat(b.level)} ${inner}` : inner;
      }
      if (opts.preserveLiteral) {
        return `${"#".repeat(b.level)} ${inner}`;
      }
      if (opts.emitNative && opts.supported.has("bold")) {
        return opts.syntax === "whatsapp" ? `*${inner}*` : `**${inner}**`;
      }
      return inner;
    }
    case "code_block":
      if (opts.supported.has("code_block")) {
        return opts.emitNative
          ? `\`\`\`${b.language}\n${b.code}\n\`\`\``
          : b.code;
      }
      return opts.preserveLiteral ? b.raw : b.code;
    case "blockquote":
      return b.lines.map((l) => `> ${inline(l)}`).join("\n");
    case "list":
      return b.items
        .map((item, idx) =>
          b.ordered
            ? `${item.marker || b.start + idx}. ${inline(item.children)}`
            : `- ${inline(item.children)}`
        )
        .join("\n");
    case "table":
      if (
        opts.emitNative &&
        opts.supported.has("headers") &&
        opts.syntax === "markdown"
      ) {
        const head = b.headers.map(inline);
        const sep = head.map(() => "---");
        const rows = b.rows.map((r) => `| ${r.map(inline).join(" | ")} |`);
        return [
          `| ${head.join(" | ")} |`,
          `| ${sep.join(" | ")} |`,
          ...rows,
        ].join("\n");
      }
      return opts.preserveLiteral
        ? b.raw
        : renderTablePlain(b.headers, b.rows, inline);
    default:
      return "";
  }
}

export function renderBlocksBody(
  blocks: readonly BlockNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax,
  preserveLiteral: boolean,
  emitNative: boolean
): string {
  const opts: BodyOptions = {
    emitNative,
    preserveLiteral,
    supported,
    syntax,
  };
  return blocks.map((b) => renderBlockBodyNode(b, opts)).join("\n\n");
}

export function renderBlocksNative(
  blocks: readonly BlockNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax,
  preserveLiteral = false
): string {
  return renderBlocksBody(blocks, supported, syntax, preserveLiteral, true);
}

export interface HtmlState {
  hasRichHtml: boolean;
  isEmail: boolean;
  preserveLiteral: boolean;
  supported: ReadonlySet<FormattingFeature>;
  users: readonly string[];
}

const wrapTaggedHtml = (
  inner: string,
  feature: FormattingFeature,
  openTag: string,
  closeTag: string,
  literalOpen: string,
  literalClose: string,
  state: HtmlState
): string => {
  if (state.supported.has(feature)) {
    state.hasRichHtml = true;
    return `${openTag}${inner}${closeTag}`;
  }
  return state.preserveLiteral
    ? `${literalOpen}${inner}${literalClose}`
    : inner;
};

function renderInlineHtmlNode(n: InlineNode, state: HtmlState): string {
  switch (n.kind) {
    case "text":
      return escapeHtml(n.text);
    case "mention": {
      state.hasRichHtml = true;
      const user = state.users[n.index] ?? "";
      return `<a href="https://matrix.to/#/${escapeHtml(user)}">${escapeHtml(n.text)}</a>`;
    }
    case "inline_code":
      if (state.supported.has("inline_code")) {
        state.hasRichHtml = true;
        return `<code>${escapeHtml(n.text)}</code>`;
      }
      return escapeHtml(state.preserveLiteral ? n.raw : n.text);
    case "bold": {
      const delim = escapeHtml(n.delim);
      return wrapTaggedHtml(
        renderInlinesHtml(n.children, state),
        "bold",
        "<strong>",
        "</strong>",
        delim,
        delim,
        state
      );
    }
    case "italic": {
      const delim = escapeHtml(n.delim);
      return wrapTaggedHtml(
        renderInlinesHtml(n.children, state),
        "italic",
        "<em>",
        "</em>",
        delim,
        delim,
        state
      );
    }
    case "strikethrough": {
      const delim = escapeHtml(n.delim);
      return wrapTaggedHtml(
        renderInlinesHtml(n.children, state),
        "strikethrough",
        "<del>",
        "</del>",
        delim,
        delim,
        state
      );
    }
    case "underline":
      return wrapTaggedHtml(
        renderInlinesHtml(n.children, state),
        "underline",
        "<u>",
        "</u>",
        "&lt;u&gt;",
        "&lt;/u&gt;",
        state
      );
    case "spoiler":
      return wrapTaggedHtml(
        renderInlinesHtml(n.children, state),
        "spoiler",
        "<span data-mx-spoiler>",
        "</span>",
        "||",
        "||",
        state
      );
    case "image":
      return escapeHtml(
        state.preserveLiteral ? n.raw : imageAsPlain(n.alt, n.href, n.safe)
      );
    case "link": {
      if (state.supported.has("inline_link") && n.safe && !n.misleading) {
        state.hasRichHtml = true;
        const inner = renderInlinesHtml(n.children, state);
        return `<a href="${escapeHtml(n.href)}">${inner}</a>`;
      }
      if (state.preserveLiteral) {
        return escapeHtml(n.raw);
      }
      const plain = renderInlinesPlain(n.children);
      return escapeHtml(linkAsPlain(plain, n.href, n.safe));
    }
    default:
      return "";
  }
}

function renderInlinesHtml(
  nodes: readonly InlineNode[],
  state: HtmlState
): string {
  return nodes.map((n) => renderInlineHtmlNode(n, state)).join("");
}

const wrapEmailParagraph = (content: string, isEmail: boolean) =>
  isEmail ? `<p>${content}</p>` : content;

function renderHeadingHtml(
  b: Extract<BlockNode, { kind: "heading" }>,
  state: HtmlState
): string {
  const inner = renderInlinesHtml(b.children, state);
  if (state.supported.has("headers")) {
    state.hasRichHtml = true;
    return `<h${b.level}>${inner}</h${b.level}>`;
  }
  if (state.preserveLiteral) {
    return wrapEmailParagraph(`${"#".repeat(b.level)} ${inner}`, state.isEmail);
  }
  if (state.supported.has("bold")) {
    state.hasRichHtml = true;
    return wrapEmailParagraph(`<strong>${inner}</strong>`, state.isEmail);
  }
  return wrapEmailParagraph(inner, state.isEmail);
}

function renderListHtml(
  b: Extract<BlockNode, { kind: "list" }>,
  state: HtmlState
): string {
  const supported = b.ordered
    ? state.supported.has("ordered_list")
    : state.supported.has("unordered_list");
  if (supported) {
    state.hasRichHtml = true;
    const items = b.items
      .map((item) => `<li>${renderInlinesHtml(item.children, state)}</li>`)
      .join("");
    if (b.ordered) {
      return b.start !== 1
        ? `<ol start="${b.start}">${items}</ol>`
        : `<ol>${items}</ol>`;
    }
    return `<ul>${items}</ul>`;
  }
  const lines = b.items
    .map((item, idx) =>
      b.ordered
        ? `${item.marker || b.start + idx}. ${renderInlinesHtml(item.children, state)}`
        : `- ${renderInlinesHtml(item.children, state)}`
    )
    .join("<br>");
  return wrapEmailParagraph(lines, state.isEmail);
}

function renderTableHtml(
  b: Extract<BlockNode, { kind: "table" }>,
  state: HtmlState
): string {
  if (state.isEmail) {
    state.hasRichHtml = true;
    const th = b.headers
      .map((h) => `<th>${renderInlinesHtml(h, state)}</th>`)
      .join("");
    const trs = b.rows
      .map(
        (r) =>
          `<tr>${r.map((c) => `<td>${renderInlinesHtml(c, state)}</td>`).join("")}</tr>`
      )
      .join("");
    return `<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`;
  }
  if (state.preserveLiteral) {
    return escapeHtml(b.raw).replaceAll("\n", "<br>");
  }
  return renderTablePlain(b.headers, b.rows, (c) =>
    renderInlinesHtml(c, state)
  ).replaceAll("\n", "<br>");
}

function renderBlockHtmlNode(b: BlockNode, state: HtmlState): string {
  switch (b.kind) {
    case "paragraph": {
      const inner = b.lines
        .map((l) => renderInlinesHtml(l, state))
        .join("<br>");
      return wrapEmailParagraph(inner, state.isEmail);
    }
    case "heading":
      return renderHeadingHtml(b, state);
    case "code_block": {
      if (state.supported.has("code_block")) {
        state.hasRichHtml = true;
        const cls =
          b.language.length > 0
            ? ` class="language-${escapeHtml(b.language)}"`
            : "";
        return `<pre><code${cls}>${escapeHtml(b.code)}</code></pre>`;
      }
      return escapeHtml(state.preserveLiteral ? b.raw : b.code).replaceAll(
        "\n",
        "<br>"
      );
    }
    case "blockquote": {
      const inner = b.lines
        .map((l) => renderInlinesHtml(l, state))
        .join("<br>");
      if (state.supported.has("blockquote")) {
        state.hasRichHtml = true;
        return `<blockquote>${wrapEmailParagraph(inner, state.isEmail)}</blockquote>`;
      }
      const prefixed = b.lines
        .map((l) => `&gt; ${renderInlinesHtml(l, state)}`)
        .join("<br>");
      return wrapEmailParagraph(prefixed, state.isEmail);
    }
    case "list":
      return renderListHtml(b, state);
    case "table":
      return renderTableHtml(b, state);
    default:
      return "";
  }
}

function isRenderedHtmlBlock(
  b: BlockNode,
  supported: ReadonlySet<FormattingFeature>
): boolean {
  switch (b.kind) {
    case "code_block":
      return supported.has("code_block");
    case "blockquote":
      return supported.has("blockquote");
    case "list":
      return b.ordered
        ? supported.has("ordered_list")
        : supported.has("unordered_list");
    case "heading":
      return supported.has("headers");
    case "paragraph":
    case "table":
      return false;
    default:
      return false;
  }
}

export function renderBlocksHtml(
  blocks: readonly BlockNode[],
  state: HtmlState
): string {
  const parts = blocks.map((b) => renderBlockHtmlNode(b, state));
  if (state.isEmail) {
    return parts.join("");
  }
  // Matrix HTML: separate adjacent paragraphs/inline blocks with `<br><br>`, block tags flow cleanly.
  let out = "";
  for (let i = 0; i < blocks.length; i += 1) {
    const part = parts[i] ?? "";
    if (i > 0) {
      const prev = blocks[i - 1];
      const cur = blocks[i];
      const prevIsHtmlBlock =
        prev !== undefined && isRenderedHtmlBlock(prev, state.supported);
      const curIsHtmlBlock =
        cur !== undefined && isRenderedHtmlBlock(cur, state.supported);
      if (!(prevIsHtmlBlock || curIsHtmlBlock)) {
        out += "<br><br>";
      } else if (!prevIsHtmlBlock && curIsHtmlBlock) {
        out += "<br>";
      }
    }
    out += part;
  }
  return out;
}
