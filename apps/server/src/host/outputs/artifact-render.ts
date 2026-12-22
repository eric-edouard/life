import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "../../core/hash";
import { LIFE_CODE_DIR } from "../../core/paths";
import type {
  ArtifactAssetInput,
  ArtifactAssetRecord,
  ArtifactDraftInput,
  ArtifactFormat,
  ArtifactPreferences,
  ArtifactStyleEffective,
} from "../../wire/artifact-wire";
import {
  MAX_ARTIFACT_ASSET_BYTES,
  MAX_ARTIFACT_SNAPSHOT_BYTES,
  MAX_ARTIFACT_SOURCE_BYTES,
} from "../../wire/artifact-wire";
import { TOKENS } from "../connector/connector-http";

// Turns an agent's Markdown or HTML into one self-contained page. Nothing is filtered: the page's own CSP blocks every
// network load, and whoever shows it (the phone's preview, `GET /p/:token`) sandboxes it into an origin of its own.
// What the CSP will block is said in `warnings`, so the agent can fix it.

/** Why a draft was refused: `code` and words for the agent. */
export class ArtifactRejectedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ArtifactRejectedError";
    this.code = code;
  }
}

const REMOTE_IMPORT = /@import\s+url\([^)]*\)\s*;?/giu;
const MERMAID_FENCE = /^```(?:mermaid|diagram)\s*\r?\n([\s\S]*?)^```\s*$/gmu;

export interface CompiledAsset {
  bytes: Uint8Array;
  dataUri: string;
  record: ArtifactAssetRecord;
}

export interface CompiledArtifact {
  assets: CompiledAsset[];
  bytes: number;
  documentDigest: string;
  documentHtml: string;
  manifestDigest: string;
  style: ArtifactStyleEffective;
  warnings: string[];
  wrapperDigest: string;
  wrapperHtml: string;
}

const CSS_COMMENT = /\/\*[\s\S]*?\*\//gu;
/** Life's offline brand tokens with comments and remote @import directives stripped so artifacts make zero network requests. */
export const offlineLifeTokensCss = (): string =>
  TOKENS.replace(CSS_COMMENT, "").replace(REMOTE_IMPORT, "").trim();

/** Neutral system tokens used when the owner disables `useLifeTheme` so Life's brand palette is never forced. */
const NEUTRAL_WRAPPER_TOKENS_CSS = [
  ":root {",
  "  color-scheme: light dark;",
  "  --bg: Canvas;",
  "  --fg: CanvasText;",
  "  --sheet: Canvas;",
  "  --card: Canvas;",
  "  --line: GrayText;",
  "  --muted: GrayText;",
  "  --ai: LinkText;",
  "  --on: Canvas;",
  "  --text-line: 15px;",
  "  --text-meta: 12px;",
  "}",
].join("\n");

/** Effective artifact style resolved from standing preferences and optional per-artifact overrides. */
export function resolveArtifactStyle(
  prefs: ArtifactPreferences,
  override?: ArtifactDraftInput["style"]
): ArtifactStyleEffective {
  return {
    footer: override?.footer === undefined ? prefs.footer : override.footer,
    themeSwitch: override?.themeSwitch ?? prefs.themeSwitch,
    useLifeTheme: override?.useLifeTheme ?? prefs.useLifeTheme,
  };
}

/** Escapes text for safe inclusion inside HTML text nodes and quoted attribute values. */
function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** What the page itself may load or run: its own inline code and styles, data images and fonts, nothing from the network. */
const documentCspOf = (format: ArtifactFormat): string =>
  [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `script-src ${format === "html" ? "'unsafe-inline'" : "'none'"}`,
    "img-src data:",
    "font-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");

/**
 * The headers of a public page (`GET /p/:token`). Its `sandbox` gives the page an origin of its own, so it shares nothing
 * with the connector on the same address: no storage, no cookies, no calls.
 */
export const publicPageHeadersOf = ({
  digest,
  format,
}: {
  digest: string;
  format: ArtifactFormat;
}): Record<string, string> => ({
  "cache-control": "no-store",
  "content-security-policy": [
    `sandbox ${format === "html" ? "allow-scripts " : ""}allow-popups allow-popups-to-escape-sandbox`,
    "frame-ancestors 'none'",
    documentCspOf(format),
  ].join("; "),
  "content-type": "text/html; charset=utf-8",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-life-artifact-digest": digest,
  "x-robots-tag": "noindex, nofollow, noarchive",
});

/** Life's wordmark (`assets/brand/life.svg`) in the text's colour. */
const WORDMARK = readFileSync(
  join(LIFE_CODE_DIR, "assets", "brand", "life.svg"),
  "utf8"
)
  .replace(/<title>.*?<\/title>/u, "")
  .replace(/fill="#[0-9a-f]+"/u, 'fill="currentColor"')
  .replace("<svg ", '<svg aria-hidden="true" ');

/**
 * The footer under a page: one quiet line in the page's own colour, a closing "Life" drawn as the wordmark. It draws in
 * its own shadow tree, so a page's styles reach only its place and colour; the text stays beside it for a browser that
 * knows no shadow template.
 */
const footerHtmlOf = (footer: string): string => {
  const text = escapeHtml(footer);
  const line = / Life$/u.test(footer)
    ? `<p role="img" aria-label="${text}">${text.slice(0, -" Life".length)}<span class="life">${WORDMARK}</span></p>`
    : `<p>${text}</p>`;
  const css = [
    ":host { display: block; padding: 24px 16px calc(24px + env(safe-area-inset-bottom)); text-align: center; }",
    "p { display: inline-flex; align-items: baseline; gap: 6px; margin: 0; opacity: 0.6; font: 15px/1.2 -apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', sans-serif; }",
    ".life svg { display: block; height: 17px; width: auto; }",
  ].join("\n");
  return `<footer><template shadowrootmode="open"><style>${css}</style>${line}</template>${text}</footer>`;
};

/** The public page: the stored document, then his footer when he has one. */
export const publicPageOf = (
  documentHtml: string,
  footer: string | null
): string =>
  footer === null ? documentHtml : `${documentHtml}\n${footerHtmlOf(footer)}`;

/** Checks and hashes the supplied assets. */
function compileAssets(inputs: readonly ArtifactAssetInput[] | undefined): {
  byPath: Map<string, CompiledAsset>;
  list: CompiledAsset[];
} {
  const byPath = new Map<string, CompiledAsset>();
  const list: CompiledAsset[] = [];
  if (!inputs || inputs.length === 0) {
    return { byPath, list };
  }
  for (const asset of inputs) {
    if (byPath.has(asset.path)) {
      throw new ArtifactRejectedError(
        "duplicate_asset",
        `Duplicate asset path: ${asset.path}`
      );
    }
    const decoded = Buffer.from(asset.dataBase64, "base64");
    if (decoded.byteLength === 0) {
      throw new ArtifactRejectedError(
        "empty_asset",
        `Asset is empty: ${asset.path}`
      );
    }
    if (decoded.byteLength > MAX_ARTIFACT_ASSET_BYTES) {
      throw new ArtifactRejectedError(
        "asset_too_large",
        `Asset exceeds ${MAX_ARTIFACT_ASSET_BYTES} bytes: ${asset.path}`
      );
    }
    const bytes = new Uint8Array(decoded);
    const sha256 = sha256Hex(bytes);
    const dataUri = `data:${asset.mime};base64,${Buffer.from(bytes).toString("base64")}`;
    const compiled: CompiledAsset = {
      bytes,
      dataUri,
      record: {
        bytes: bytes.byteLength,
        mime: asset.mime,
        path: asset.path,
        sha256,
      },
    };
    byPath.set(asset.path, compiled);
    list.push(compiled);
  }
  return { byPath, list };
}

/** Replaces fenced mermaid/diagram blocks with readable accessible text fallbacks when no local renderer is bundled. */
function replaceDiagramFences(source: string, warnings: string[]): string {
  const out = source.replace(MERMAID_FENCE, (_match, body: string) =>
    [
      "",
      '<figure class="life-diagram-fallback" role="group" aria-label="Diagram (text equivalent)">',
      "<figcaption>Diagram (readable text fallback)</figcaption>",
      `<pre><code>${escapeHtml(body.trimEnd())}</code></pre>`,
      "</figure>",
      "",
    ].join("\n")
  );
  if (out !== source) {
    warnings.push(
      "Diagram block rendered as a readable text fallback (no external CDN renderer)."
    );
  }
  return out;
}

/** Base offline typography and layout CSS using Life's tokens when `useLifeTheme` is enabled. */
function documentBaseCss(style: ArtifactStyleEffective): string {
  const tokens = style.useLifeTheme ? offlineLifeTokensCss() : "";
  if (!style.useLifeTheme) {
    return [
      ":root { color-scheme: light dark; }",
      "body { margin: 0; padding: 1.25rem; font-family: -apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', sans-serif; line-height: 1.55; }",
      "@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; } }",
    ].join("\n");
  }
  return [
    tokens,
    "*, *::before, *::after { box-sizing: border-box; }",
    "html { color-scheme: light dark; -webkit-text-size-adjust: 100%; }",
    "body { margin: 0; padding: clamp(16px, 4vw, 36px); background: var(--bg); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', sans-serif; font-size: var(--text-body); line-height: 1.6; }",
    "main { max-width: 720px; margin: 0 auto; }",
    "h1, h2, h3, h4 { font-family: var(--sans); line-height: 1.2; letter-spacing: -0.01em; margin: 1.4em 0 0.5em; }",
    "h1 { font-size: clamp(24px, 5vw, 34px); margin-top: 0; }",
    "h2 { font-size: clamp(19px, 3.8vw, 24px); }",
    "h3 { font-size: var(--text-header); }",
    "p, ul, ol, blockquote, table, pre, figure { margin: 0 0 1rem; }",
    "a { color: var(--ai); text-underline-offset: 3px; }",
    "a:focus-visible, button:focus-visible, summary:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--ai); outline-offset: 2px; }",
    "code, pre { font-family: var(--font-mono); font-size: 0.9em; }",
    "pre { background: var(--card); border: 1px solid var(--line); border-radius: var(--control-radius); padding: 12px 14px; overflow-x: auto; }",
    "code { background: var(--wash); padding: 1px 5px; border-radius: 6px; }",
    "pre code { background: none; padding: 0; }",
    "blockquote { border-left: 3px solid var(--line); padding: 2px 0 2px 14px; color: var(--muted); }",
    "table { width: 100%; border-collapse: collapse; display: block; overflow-x: auto; }",
    "th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); }",
    "th { font-weight: 600; color: var(--muted); font-size: var(--text-line); }",
    "img, svg { max-width: 100%; height: auto; }",
    "figure.life-diagram-fallback { background: var(--card); border: 1px solid var(--line); border-radius: var(--control-radius); padding: 12px 14px; }",
    "figure.life-diagram-fallback figcaption { font-size: var(--text-meta); color: var(--muted); margin-bottom: 8px; }",
    ".task-list-item { list-style: none; }",
    ".task-list-item-checkbox { margin-right: 8px; vertical-align: middle; }",
    "@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; } }",
  ].join("\n");
}

const REMOTE_URL = /^(?:[a-z][a-z0-9+.-]*:)?\/\//iu;
const REMOTE_CSS =
  /(?:@import\s+(?:url\(\s*)?|url\(\s*)['"]?((?:https?:)?\/\/[^'")\s;]+)/giu;
const FILE_ATTR: Readonly<Record<string, string>> = {
  audio: "src",
  iframe: "src",
  img: "src",
  link: "href",
  script: "src",
  source: "src",
  video: "src",
};

/** The page with its supplied assets put in, and a warning for each file it names that will not load. */
function withAssets(
  html: string,
  byPath: ReadonlyMap<string, CompiledAsset>,
  warnings: string[]
): string {
  const warn = (line: string) => {
    if (!warnings.includes(line)) {
      warnings.push(line);
    }
  };
  const warnCss = (css: string) => {
    for (const [, url = ""] of css.matchAll(REMOTE_CSS)) {
      warn(`Will not load: ${url.slice(0, 200)} (in CSS). Put it inline.`);
    }
  };
  let css = "";
  return new HTMLRewriter()
    .on("style", {
      text(chunk) {
        css += chunk.text;
        if (chunk.lastInTextNode) {
          warnCss(css);
          css = "";
        }
      },
    })
    .on("*", {
      element(el) {
        warnCss(el.getAttribute("style") ?? "");
        const attr = FILE_ATTR[el.tagName];
        const url = attr === undefined ? "" : (el.getAttribute(attr) ?? "");
        const path = url.trim().replace(/^\.\//u, "");
        if (attr === undefined || path === "" || /^(?:data:|#)/iu.test(path)) {
          return;
        }
        const asset = el.tagName === "img" ? byPath.get(path) : undefined;
        if (asset) {
          el.setAttribute(attr, asset.dataUri);
          return;
        }
        const why = REMOTE_URL.test(path)
          ? "pages load nothing from the network"
          : "no image asset has this path";
        warn(
          `Will not load: ${path.slice(0, 200)} (<${el.tagName}>, ${why}). Put it inline.`
        );
      },
    })
    .transform(html);
}

/** The page as stored: Life's head first (so its CSP covers everything after), then the page's own markup unchanged. */
const documentHtmlOf = (
  format: ArtifactFormat,
  title: string,
  content: string,
  style: ArtifactStyleEffective
): string =>
  [
    "<!doctype html>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${documentCspOf(format)}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${documentBaseCss(style)}</style>`,
    format === "markdown" ? `<main>${content}</main>` : content,
  ].join("\n");

/**
 * The private preview's outer page: a pure-CSS theme switch, the footer, and a sandboxed iframe holding the document.
 * The public page does not use it: inside a frame a link to `#section` loads the outer address, which breaks the page.
 */
export function buildArtifactWrapperHtml(args: {
  documentHtml: string;
  format: ArtifactFormat;
  pageTitle: string;
  style: ArtifactStyleEffective;
}): string {
  const tokens = args.style.useLifeTheme
    ? offlineLifeTokensCss()
    : NEUTRAL_WRAPPER_TOKENS_CSS;
  const sandbox = args.format === "html" ? "allow-scripts" : "";
  const escapedSrcdoc = escapeHtml(args.documentHtml);
  const escapedTitle = escapeHtml(args.pageTitle);
  const themeControls = args.style.themeSwitch
    ? [
        '<fieldset class="life-theme-switch" aria-label="Appearance">',
        '<legend class="sr-only">Appearance</legend>',
        '<input type="radio" name="life-theme" id="life-t-auto" checked>',
        '<label for="life-t-auto">Auto</label>',
        '<input type="radio" name="life-theme" id="life-t-light">',
        '<label for="life-t-light">Light</label>',
        '<input type="radio" name="life-theme" id="life-t-dark">',
        '<label for="life-t-dark">Dark</label>',
        "</fieldset>",
      ].join("")
    : "";
  const footerHtml =
    args.style.footer === null ? "" : footerHtmlOf(args.style.footer);

  const wrapperCss = [
    tokens,
    "*, *::before, *::after { box-sizing: border-box; }",
    "html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', sans-serif; }",
    ":root:has(#life-t-light:checked) { color-scheme: light; }",
    ":root:has(#life-t-dark:checked) { color-scheme: dark; }",
    ":root:has(#life-t-light:checked) .life-frame { color-scheme: light; }",
    ":root:has(#life-t-dark:checked) .life-frame { color-scheme: dark; }",
    ".life-shell { min-height: 100dvh; display: flex; flex-direction: column; }",
    ".life-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--sheet); }",
    ".life-bar-title { font-size: var(--text-line); font-weight: 600; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    ".life-theme-switch { border: 1px solid var(--line); border-radius: 999px; padding: 2px; margin: 0; display: inline-flex; gap: 2px; background: var(--card); }",
    ".life-theme-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }",
    ".life-theme-switch label { padding: 4px 10px; border-radius: 999px; font-size: var(--text-meta); color: var(--muted); cursor: pointer; user-select: none; }",
    ".life-theme-switch input:checked + label { background: var(--fg); color: var(--on); }",
    ".life-theme-switch input:focus-visible + label { outline: 2px solid var(--ai); outline-offset: 2px; }",
    ".sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }",
    ".life-frame { flex: 1 1 auto; width: 100%; min-height: 70dvh; border: 0; background: var(--bg); }",
    "@media (prefers-reduced-motion: reduce) { * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }",
  ].join("\n");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow, noarchive">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapedTitle}</title>`,
    `<style>${wrapperCss}</style>`,
    "</head>",
    "<body>",
    '<div class="life-shell">',
    themeControls
      ? `<header class="life-bar"><span class="life-bar-title">${escapedTitle}</span>${themeControls}</header>`
      : "",
    `<iframe class="life-frame" title="${escapedTitle}" sandbox="${sandbox}" referrerpolicy="no-referrer" srcdoc="${escapedSrcdoc}"></iframe>`,
    footerHtml,
    "</div>",
    "</body>",
    "</html>",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Compiles one artifact draft into immutable, self-contained bytes (the document, the preview's wrapper and the assets)
 * with deterministic SHA-256 digests.
 */
export function compileArtifactDraft(
  input: ArtifactDraftInput,
  prefs: ArtifactPreferences
): CompiledArtifact {
  const sourceBytes = Buffer.byteLength(input.source, "utf8");
  if (sourceBytes > MAX_ARTIFACT_SOURCE_BYTES) {
    throw new ArtifactRejectedError(
      "source_too_large",
      `Artifact source exceeds ${MAX_ARTIFACT_SOURCE_BYTES} bytes.`
    );
  }
  const warnings: string[] = [];
  const style = resolveArtifactStyle(prefs, input.style);
  const { byPath, list } = compileAssets(input.assets);

  const html =
    input.format === "markdown"
      ? Bun.markdown.html(replaceDiagramFences(input.source, warnings), {
          strikethrough: true,
          tables: true,
          tasklists: true,
        })
      : input.source;
  const documentHtml = documentHtmlOf(
    input.format,
    input.title,
    withAssets(html, byPath, warnings),
    style
  );
  const wrapperHtml = buildArtifactWrapperHtml({
    documentHtml,
    format: input.format,
    pageTitle: input.title,
    style,
  });

  const assetBytes = list.reduce((sum, a) => sum + a.record.bytes, 0);
  const wrapperBytes = Buffer.byteLength(wrapperHtml, "utf8");
  const documentBytes = Buffer.byteLength(documentHtml, "utf8");
  const totalBytes = wrapperBytes + assetBytes;
  if (totalBytes > MAX_ARTIFACT_SNAPSHOT_BYTES) {
    throw new ArtifactRejectedError(
      "snapshot_too_large",
      `Compiled artifact snapshot (${totalBytes} bytes) exceeds ${MAX_ARTIFACT_SNAPSHOT_BYTES} bytes.`
    );
  }

  const documentDigest = sha256Hex(documentHtml);
  const wrapperDigest = sha256Hex(wrapperHtml);
  const manifestDigest = sha256Hex(
    JSON.stringify({
      assets: list.map((a) => a.record),
      documentDigest,
      format: input.format,
      style,
      title: input.title,
      wrapperDigest,
    })
  );

  return {
    assets: list,
    bytes: Math.max(totalBytes, documentBytes),
    documentDigest,
    documentHtml,
    manifestDigest,
    style,
    warnings,
    wrapperDigest,
    wrapperHtml,
  };
}
