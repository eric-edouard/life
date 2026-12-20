import { sha256Hex } from "../../core/hash";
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
import {
  MARKDOWN_ALLOWED_TAGS,
  MARKDOWN_ALLOWED_ATTRS,
  HTML_FORBIDDEN_TAGS,
} from "./artifact-allowed-markup";
import {
  ArtifactRejectedError,
  evaluateInteractiveExpression,
  REVIEWED_INTERACTIVE_RUNTIME_CSP_HASH,
  REVIEWED_INTERACTIVE_RUNTIME_JS,
  validateDataSetAttr,
  validateDataStepAttr,
} from "./artifact-interactive";

// Offline artifact renderer, restrictive sanitizer and zero-JS outer wrapper.
// Uses Bun's built-in Bun.markdown and HTMLRewriter (lol-html) with zero external packages, remote fonts or CDNs.
// Arbitrary author <script> tags and inline on* event handlers are always rejected (fail closed); interactive HTML uses
// reviewed declarative data-* attributes validated by `artifact-interactive.ts`.

const REMOTE_IMPORT = /@import\s+url\([^)]*\)\s*;?/giu;
const MERMAID_FENCE = /^```(?:mermaid|diagram)\s*\r?\n([\s\S]*?)^```\s*$/gmu;
const ALLOWED_LINK_SCHEMES = /^(?:#|https:\/\/|mailto:)/iu;
const SAFE_DATA_IMAGE =
  /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=\s]+$/u;
const UNSAFE_CSS =
  /@import\b|url\(\s*['"]?\s*(?:https?:|\/\/|file:|javascript:|vbscript:|data:(?!image\/(?:png|jpeg|webp|gif);base64,))|expression\s*\(|-moz-binding|behavior\s*:/iu;
const REMOTE_URL = /^(?:https?:|\/\/|wss?:|file:|ftp:|javascript:|vbscript:)/iu;

const normalizeSchemeInput = (raw: string): string => {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) > 0x20) {
      out += raw[i];
    }
  }
  return out;
};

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

/** Strict security headers applied to isolated static reader HTML responses (disabled while public hosting is off). */
export function artifactResponseHeadersOf(
  manifestDigest: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src about:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; script-src 'none'; connect-src 'none'; font-src 'none'; worker-src 'none'",
    "content-type": "text/html; charset=utf-8",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "x-life-artifact-digest": manifestDigest,
    "x-robots-tag": "noindex, nofollow, noarchive",
    ...extra,
  };
}

/** Inner CSP embedded in every sandboxed artifact document: zero unsafe-inline scripts, hash-pinned reviewed runtime only. */
function innerCspOf(hasInteractiveRuntime: boolean): string {
  const scriptPolicy = hasInteractiveRuntime
    ? `script-src 'sha256-${REVIEWED_INTERACTIVE_RUNTIME_CSP_HASH}'`
    : "script-src 'none'";
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    scriptPolicy,
    "connect-src 'none'",
    "font-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** Validates, sanitizes (for SVG) and hashes explicitly supplied local assets. */
function compileAssets(
  inputs: readonly ArtifactAssetInput[] | undefined,
  warnings: string[]
): { byPath: Map<string, CompiledAsset>; list: CompiledAsset[] } {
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
    let bytes = new Uint8Array(decoded);
    if (asset.mime === "image/svg+xml") {
      const sanitizedSvg = sanitizeHtmlFragment(
        decoded.toString("utf8"),
        new Map(),
        warnings
      );
      if (!sanitizedSvg.includes("<svg")) {
        throw new ArtifactRejectedError(
          "unsafe_svg_asset",
          `SVG asset had no safe root element: ${asset.path}`
        );
      }
      bytes = new TextEncoder().encode(sanitizedSvg);
    }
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

/** Normalizes a relative asset path (`./assets/a.png` -> `assets/a.png`), returning undefined if traversal or remote. */
function normalizeAssetRef(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || REMOTE_URL.test(trimmed) || trimmed.startsWith("/")) {
    return undefined;
  }
  const clean = trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
  if (clean.split("/").some((s) => s === "" || s === "." || s === "..")) {
    return undefined;
  }
  return clean;
}

/** Sanitizes Markdown-rendered HTML or SVG fragments against a strict tag, attribute and URL allowlist via HTMLRewriter. */
function sanitizeHtmlFragment(
  html: string,
  assetsByPath: ReadonlyMap<string, CompiledAsset>,
  warnings: string[]
): string {
  const note = (msg: string) => {
    if (!warnings.includes(msg)) {
      warnings.push(msg);
    }
  };
  const rw = new HTMLRewriter()
    .onDocument({
      comments(comment) {
        comment.remove();
      },
    })
    .on("*", {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (!MARKDOWN_ALLOWED_TAGS.has(tag)) {
          note(`Stripped disallowed element <${tag}>.`);
          el.remove();
          return;
        }
        const allowedForTag = MARKDOWN_ALLOWED_ATTRS[tag];
        const common = MARKDOWN_ALLOWED_ATTRS["*"];
        const attrs = [...el.attributes];
        for (const [rawName, rawValue] of attrs) {
          const name = rawName.toLowerCase();
          if (
            name.startsWith("on") ||
            !(
              (common?.has(name) ?? false) ||
              (allowedForTag?.has(name) ?? false)
            )
          ) {
            el.removeAttribute(rawName);
            continue;
          }
          if (tag === "a" && name === "href") {
            const val = normalizeSchemeInput(rawValue);
            if (!ALLOWED_LINK_SCHEMES.test(val)) {
              note("Stripped unsafe link URL.");
              el.removeAttribute(rawName);
            }
          } else if (tag === "img" && name === "src") {
            const val = rawValue.trim();
            const rel = normalizeAssetRef(val);
            const asset = rel !== undefined ? assetsByPath.get(rel) : undefined;
            if (asset) {
              el.setAttribute("src", asset.dataUri);
            } else if (!SAFE_DATA_IMAGE.test(val)) {
              note("Stripped remote or unapproved image source.");
              el.removeAttribute(rawName);
            }
          }
        }
        if (tag === "input") {
          const type = el.getAttribute("type")?.toLowerCase();
          if (type !== "checkbox") {
            note("Stripped non-checkbox input element.");
            el.remove();
            return;
          }
          el.setAttribute("disabled", "");
        }
        const hrefValue = el.getAttribute("href");
        if (tag === "a" && hrefValue !== null && hrefValue !== "") {
          el.setAttribute("rel", "noopener noreferrer nofollow");
          el.setAttribute("referrerpolicy", "no-referrer");
        }
      },
    });
  return rw.transform(html);
}

/**
 * Validates and rewrites standalone interactive HTML, failing closed on arbitrary `<script>`, `on*` handlers,
 * remote egress, frames, forms, workers or escapes. Interactive behavior is restricted to reviewed declarative
 * `data-calc`, `data-show`, `data-set`, `data-step` and `data-reset` attributes validated at compile time.
 */
function sanitizeStandaloneHtml(
  source: string,
  assetsByPath: ReadonlyMap<string, CompiledAsset>
): { bodyHtml: string; hasInteractive: boolean } {
  let violation: { code: string; message: string } | undefined;
  let hasInteractive = false;
  const fail = (code: string, message: string) => {
    violation ??= { code, message };
  };
  let styleBuf = "";

  const rw = new HTMLRewriter()
    .onDocument({
      comments(comment) {
        comment.remove();
      },
    })
    .on("style", {
      text(chunk) {
        styleBuf += chunk.text;
        if (chunk.lastInTextNode) {
          if (UNSAFE_CSS.test(styleBuf)) {
            fail(
              "unsafe_css",
              "Standalone HTML CSS may not use @import, remote url(), or legacy script bindings."
            );
          }
          styleBuf = "";
        }
      },
    })
    .on("*", {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (tag === "html" || tag === "head" || tag === "body") {
          el.removeAndKeepContent();
          return;
        }
        if (tag === "script") {
          fail(
            "forbidden_script",
            "Standalone HTML forbids arbitrary <script> elements; use declarative data-calc/data-show/data-set/data-step/data-reset attributes instead."
          );
          return;
        }
        if (HTML_FORBIDDEN_TAGS.has(tag)) {
          fail(
            "forbidden_element",
            `Standalone HTML forbids <${tag}> elements.`
          );
          return;
        }
        for (const [rawName, rawValue] of [...el.attributes]) {
          const name = rawName.toLowerCase();
          const val = rawValue.trim();
          const normalizedVal = normalizeSchemeInput(val);
          if (name.startsWith("on")) {
            fail(
              "forbidden_event_handler",
              `Standalone HTML forbids inline event handler "${name}"; use declarative data-calc/data-show/data-set/data-step/data-reset attributes instead.`
            );
            return;
          }
          if (name === "download" || name === "ping" || name === "srcdoc") {
            fail(
              "forbidden_attribute",
              `Standalone HTML forbids attribute "${name}".`
            );
            return;
          }
          if (name === "target" && val !== "" && val !== "_self") {
            fail(
              "forbidden_popup_target",
              `Standalone HTML forbids link target "${val}".`
            );
            return;
          }
          if (name === "style" && UNSAFE_CSS.test(val)) {
            fail(
              "unsafe_inline_style",
              "Standalone HTML inline style may not reference remote URLs."
            );
            return;
          }
          if (
            name === "data-calc" ||
            name === "data-show" ||
            name === "data-set" ||
            name === "data-step"
          ) {
            hasInteractive = true;
            try {
              if (name === "data-set") {
                validateDataSetAttr(val);
              } else if (name === "data-step") {
                validateDataStepAttr(val);
              } else {
                evaluateInteractiveExpression(val, {});
              }
            } catch (error) {
              if (error instanceof ArtifactRejectedError) {
                fail(error.code, error.message);
                return;
              }
              throw error;
            }
          } else if (name === "data-reset") {
            hasInteractive = true;
          }
          if (
            name === "src" ||
            name === "href" ||
            name === "xlink:href" ||
            name === "action" ||
            name === "formaction" ||
            name === "srcset" ||
            name === "poster"
          ) {
            if (name === "href" && tag === "a") {
              if (!ALLOWED_LINK_SCHEMES.test(normalizedVal)) {
                fail(
                  "unsafe_url",
                  `Disallowed link URL scheme: ${val.slice(0, 40)}`
                );
                return;
              }
              el.setAttribute("rel", "noopener noreferrer nofollow");
              el.setAttribute("referrerpolicy", "no-referrer");
              continue;
            }
            if (tag === "img" && name === "src") {
              const rel = normalizeAssetRef(val);
              const asset =
                rel !== undefined ? assetsByPath.get(rel) : undefined;
              if (asset) {
                el.setAttribute("src", asset.dataUri);
                continue;
              }
              if (SAFE_DATA_IMAGE.test(val)) {
                continue;
              }
              fail(
                "unapproved_image_src",
                `Image src must reference a supplied local asset or safe data URI: ${val.slice(0, 60)}`
              );
              return;
            }
            if (
              REMOTE_URL.test(normalizedVal) ||
              val.startsWith("/") ||
              val.includes("..")
            ) {
              fail(
                "remote_or_disk_reference",
                `Standalone HTML forbids external or disk reference in ${name}.`
              );
              return;
            }
          }
        }
      },
    });

  const bodyHtml = rw.transform(source);
  if (violation) {
    throw new ArtifactRejectedError(violation.code, violation.message);
  }
  return { bodyHtml, hasInteractive };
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

/** Builds the complete sandboxed inner HTML document. */
function buildInnerDocumentHtml(
  format: ArtifactFormat,
  title: string,
  bodyContent: string,
  style: ArtifactStyleEffective,
  hasInteractiveRuntime: boolean
): string {
  const csp = escapeHtml(innerCspOf(hasInteractiveRuntime));
  const baseCss = documentBaseCss(style);
  const inner =
    format === "markdown" ? `<main>${bodyContent}</main>` : bodyContent;
  const runtimeTag = hasInteractiveRuntime
    ? `\n<script>${REVIEWED_INTERACTIVE_RUNTIME_JS}</script>`
    : "";
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${baseCss}</style>`,
    "</head>",
    `<body>${inner}${runtimeTag}</body>`,
    "</html>",
  ].join("\n");
}

/**
 * Trusted outer wrapper HTML with zero JavaScript (`script-src 'none'`), pure-CSS keyboard-accessible theme switcher,
 * editable quiet footer, and an opaque sandboxed iframe holding the untrusted artifact document.
 */
export function buildArtifactWrapperHtml(args: {
  documentHtml: string;
  format: ArtifactFormat;
  hasInteractiveRuntime?: boolean;
  pageDescription?: string;
  pageTitle: string;
  style: ArtifactStyleEffective;
}): string {
  const tokens = args.style.useLifeTheme
    ? offlineLifeTokensCss()
    : NEUTRAL_WRAPPER_TOKENS_CSS;
  const allowScripts =
    args.format === "html" && (args.hasInteractiveRuntime ?? false);
  const sandbox = allowScripts ? "allow-scripts" : "";
  const escapedSrcdoc = escapeHtml(args.documentHtml);
  const escapedTitle = escapeHtml(args.pageTitle);
  const descriptionTag =
    args.pageDescription !== undefined && args.pageDescription !== ""
      ? `<meta name="description" content="${escapeHtml(args.pageDescription)}">`
      : "";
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
    args.style.footer !== null
      ? `<footer class="life-footer"><p>${escapeHtml(args.style.footer)}</p></footer>`
      : "";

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
    ...(footerHtml
      ? [
          ".life-footer { padding: 10px 16px; border-top: 1px solid var(--line); font-size: var(--text-meta); color: var(--muted); text-align: center; }",
          ".life-footer p { margin: 0; }",
        ]
      : []),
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
    descriptionTag,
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
 * Compiles one artifact draft into immutable, self-contained offline bytes (sanitized inner document + zero-JS
 * isolated outer wrapper + verified local assets) with deterministic SHA-256 digests.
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
  const { byPath, list } = compileAssets(input.assets, warnings);

  let bodyHtml: string;
  let hasInteractiveRuntime = false;
  if (input.format === "markdown") {
    const withDiagrams = replaceDiagramFences(input.source, warnings);
    const rendered = Bun.markdown.html(withDiagrams, {
      strikethrough: true,
      tables: true,
      tagFilter: true,
      tasklists: true,
    });
    bodyHtml = sanitizeHtmlFragment(rendered, byPath, warnings);
  } else {
    const standalone = sanitizeStandaloneHtml(input.source, byPath);
    bodyHtml = standalone.bodyHtml;
    hasInteractiveRuntime = standalone.hasInteractive;
  }

  const documentHtml = buildInnerDocumentHtml(
    input.format,
    input.title,
    bodyHtml,
    style,
    hasInteractiveRuntime
  );
  const wrapperHtml = buildArtifactWrapperHtml({
    documentHtml,
    format: input.format,
    hasInteractiveRuntime,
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
