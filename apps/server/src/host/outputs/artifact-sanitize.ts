import {
  HTML_FORBIDDEN_TAGS,
  MARKDOWN_ALLOWED_ATTRS,
  MARKDOWN_ALLOWED_TAGS,
} from "./artifact-allowed-markup";
import {
  ArtifactRejectedError,
  evaluateInteractiveExpression,
  validateDataSetAttr,
  validateDataStepAttr,
} from "./artifact-interactive";

export interface SanitizeAsset {
  dataUri: string;
}

const ALLOWED_LINK_SCHEMES = /^(?:#|https:\/\/|mailto:)/iu;
const SAFE_DATA_IMAGE =
  /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=\s]+$/u;
const UNSAFE_CSS =
  /@import\b|url\(\s*['"]?\s*(?:https?:|\/\/|file:|javascript:|vbscript:|data:(?!image\/(?:png|jpeg|webp|gif);base64,))|expression\s*\(|-moz-binding|behavior\s*:/iu;
const REMOTE_URL = /^(?:https?:|\/\/|wss?:|file:|ftp:|javascript:|vbscript:)/iu;

const URL_BEARING_ATTRS = new Set([
  "action",
  "formaction",
  "href",
  "poster",
  "src",
  "srcset",
  "xlink:href",
]);

const FORBIDDEN_STANDALONE_ATTRS = new Set(["download", "ping", "srcdoc"]);

const normalizeSchemeInput = (raw: string): string => {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) > 0x20) {
      out += raw[i];
    }
  }
  return out;
};

/** Normalizes a relative asset path (`./assets/a.png` -> `assets/a.png`), returning undefined if traversal or remote. */
function normalizeAssetRef(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || REMOTE_URL.test(trimmed) || trimmed.startsWith("/")) {
    return undefined;
  }
  const clean = trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
  if (clean.split("/").some((s) => s === "" || s === "." || s === "..")) {
    return undefined;
  }
  return clean;
}

const sanitizeMarkdownAttr = (
  el: HTMLRewriterTypes.Element,
  tag: string,
  rawName: string,
  rawValue: string,
  assetsByPath: ReadonlyMap<string, SanitizeAsset>,
  note: (msg: string) => void
): void => {
  const name = rawName.toLowerCase();
  const allowedForTag = MARKDOWN_ALLOWED_ATTRS[tag];
  const common = MARKDOWN_ALLOWED_ATTRS["*"];
  if (
    name.startsWith("on") ||
    !((common?.has(name) ?? false) || (allowedForTag?.has(name) ?? false))
  ) {
    el.removeAttribute(rawName);
    return;
  }
  if (tag === "a" && name === "href") {
    if (!ALLOWED_LINK_SCHEMES.test(normalizeSchemeInput(rawValue))) {
      note("Stripped unsafe link URL.");
      el.removeAttribute(rawName);
    }
    return;
  }
  if (tag === "img" && name === "src") {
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
};

/** Sanitizes Markdown-rendered HTML or SVG fragments against a strict tag, attribute and URL allowlist via HTMLRewriter. */
export function sanitizeHtmlFragment(
  html: string,
  assetsByPath: ReadonlyMap<string, SanitizeAsset>,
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
        for (const [rawName, rawValue] of [...el.attributes]) {
          sanitizeMarkdownAttr(el, tag, rawName, rawValue, assetsByPath, note);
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

const validateInteractiveAttr = (
  name: string,
  val: string,
  fail: (code: string, message: string) => void
): boolean => {
  try {
    if (name === "data-set") {
      validateDataSetAttr(val);
    } else if (name === "data-step") {
      validateDataStepAttr(val);
    } else {
      evaluateInteractiveExpression(val, {});
    }
    return true;
  } catch (error) {
    if (error instanceof ArtifactRejectedError) {
      fail(error.code, error.message);
      return false;
    }
    throw error;
  }
};

const sanitizeStandaloneUrlAttr = (
  el: HTMLRewriterTypes.Element,
  tag: string,
  name: string,
  val: string,
  normalizedVal: string,
  assetsByPath: ReadonlyMap<string, SanitizeAsset>,
  fail: (code: string, message: string) => void
): boolean => {
  if (name === "href" && tag === "a") {
    if (!ALLOWED_LINK_SCHEMES.test(normalizedVal)) {
      fail("unsafe_url", `Disallowed link URL scheme: ${val.slice(0, 40)}`);
      return false;
    }
    el.setAttribute("rel", "noopener noreferrer nofollow");
    el.setAttribute("referrerpolicy", "no-referrer");
    return true;
  }
  if (tag === "img" && name === "src") {
    const rel = normalizeAssetRef(val);
    const asset = rel !== undefined ? assetsByPath.get(rel) : undefined;
    if (asset) {
      el.setAttribute("src", asset.dataUri);
      return true;
    }
    if (SAFE_DATA_IMAGE.test(val)) {
      return true;
    }
    fail(
      "unapproved_image_src",
      `Image src must reference a supplied local asset or safe data URI: ${val.slice(0, 60)}`
    );
    return false;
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
    return false;
  }
  return true;
};

const sanitizeStandaloneAttr = (
  el: HTMLRewriterTypes.Element,
  tag: string,
  rawName: string,
  rawValue: string,
  assetsByPath: ReadonlyMap<string, SanitizeAsset>,
  fail: (code: string, message: string) => void,
  markInteractive: () => void
): boolean => {
  const name = rawName.toLowerCase();
  const val = rawValue.trim();
  if (name.startsWith("on")) {
    fail(
      "forbidden_event_handler",
      `Standalone HTML forbids inline event handler "${name}"; use declarative data-calc/data-show/data-set/data-step/data-reset attributes instead.`
    );
    return false;
  }
  if (FORBIDDEN_STANDALONE_ATTRS.has(name)) {
    fail("forbidden_attribute", `Standalone HTML forbids attribute "${name}".`);
    return false;
  }
  if (name === "target" && val !== "" && val !== "_self") {
    fail(
      "forbidden_popup_target",
      `Standalone HTML forbids link target "${val}".`
    );
    return false;
  }
  if (name === "style" && UNSAFE_CSS.test(val)) {
    fail(
      "unsafe_inline_style",
      "Standalone HTML inline style may not reference remote URLs."
    );
    return false;
  }
  if (
    name === "data-calc" ||
    name === "data-show" ||
    name === "data-set" ||
    name === "data-step"
  ) {
    markInteractive();
    if (!validateInteractiveAttr(name, val, fail)) {
      return false;
    }
  } else if (name === "data-reset") {
    markInteractive();
  }
  if (URL_BEARING_ATTRS.has(name)) {
    return sanitizeStandaloneUrlAttr(
      el,
      tag,
      name,
      val,
      normalizeSchemeInput(val),
      assetsByPath,
      fail
    );
  }
  return true;
};

/**
 * Validates and rewrites standalone interactive HTML, failing closed on arbitrary `<script>`, `on*` handlers,
 * remote egress, frames, forms, workers or escapes. Interactive behavior is restricted to reviewed declarative
 * `data-calc`, `data-show`, `data-set`, `data-step` and `data-reset` attributes validated at compile time.
 */
export function sanitizeStandaloneHtml(
  source: string,
  assetsByPath: ReadonlyMap<string, SanitizeAsset>
): { bodyHtml: string; hasInteractive: boolean } {
  let violation: { code: string; message: string } | undefined;
  let hasInteractive = false;
  const fail = (code: string, message: string) => {
    violation ??= { code, message };
  };
  const markInteractive = () => {
    hasInteractive = true;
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
              "Standalone HTML CSS may not use @import, remote url(), or CSS script bindings."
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
          if (
            !sanitizeStandaloneAttr(
              el,
              tag,
              rawName,
              rawValue,
              assetsByPath,
              fail,
              markInteractive
            )
          ) {
            return;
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
