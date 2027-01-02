import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Send } from "../platform/browser-pipe";
import { fetchElsewhere } from "./file-elsewhere";
import type { FetchedFile, ShownPage } from "./shown-page";

// What a worker may do with his signed-in browser (the Vault plan): read the page it shows, open another page of the
// card's exact origin by a GET, save one file of that origin, and — only when his sign-in card granted `interactive` —
// click, type into non-password fields, select options, or press keys on that exact origin. Nothing reads a field's
// value, touches a password input, or hands over a cookie, the profile or the browser itself. Every read and act checks
// the page is still on the card's origin first.

/** The signed-in browser's page, as this module drives it. */
interface SignedInPage {
  isClosed: () => boolean;
  readonly origin: string;
  send: Send;
  readonly session: string;
  /** Watches for `url` redirecting off the site: the browser refuses that hop, and the answer names its address. */
  watchRedirect: (url: string) => () => string | undefined;
}

/** One bounded interactive action on an interactive sign-in browser. */
type SiteAct =
  | { kind: "click"; ref: string }
  | { key: "Enter" | "Escape" | "Tab"; kind: "press" }
  | { kind: "select"; ref: string; value: string }
  | { kind: "type"; ref: string; text: string };

/** The page is no longer on the card's origin: its browser must close. */
class OffSite extends Error {}

const TEXT_CHARS = 40_000;
const LINK_COUNT = 200;
const ELSEWHERE_COUNT = 40;
const LINK_TEXT_CHARS = 200;
const ELEMENT_COUNT = 200;
const ELEMENT_LABEL_CHARS = 120;
const SAVE_BYTES = 10 * 1024 * 1024;
/** Bytes read back per call: 512 KiB of base64. */
const CHUNK_BYTES = 393_216;
const SETTLE_MS = 8000;
const POLL_MS = 400;
const HTTPS = "https:";
/** Chrome's own page for a load the guard refused: no site's words, nothing to read. */
const REFUSED_PAGE = "chrome-error:";

const KEY_CODES: Record<
  "Enter" | "Escape" | "Tab",
  { code: string; keyCode: number }
> = {
  Enter: { code: "Enter", keyCode: 13 },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
};

/**
 * The page's visible words and its visible links, those to its own https origin apart from those elsewhere, in one walk from the body: inputs, scripts,
 * styles, editable and hidden parts left out of both, a link's words being the walk's own words inside it.
 * When `includeElements` is true (interactive sign-in cards only), also stamps visible non-password interactive controls
 * with `data-life-ref` and returns their metadata without ever reading any field's value.
 */
const readShownScript = (includeElements: boolean): string => `(() => {
  const skip = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "EMBED", "CANVAS", "SVG"]);
  const own = location.origin;
  const isOwn = (href) => { try { const u = new URL(href); return u.protocol === "https:" && u.origin === own; } catch { return false; } };
  const isElsewhere = (href) => { try { const u = new URL(href); return u.protocol === "https:" && u.origin !== own && u.port === "" && u.username === "" && u.password === ""; } catch { return false; } };
  const isSeen = (n) => {
    const r = n.getBoundingClientRect();
    if (!n.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || r.width < 1 || r.height < 1 || r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= document.documentElement.scrollWidth) return false;
    // A collapsed menu can leave its children with full layout boxes.
    let { left, top, right, bottom } = r;
    for (let parent = n.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const bounds = parent.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        left = Math.max(left, bounds.left + parent.clientLeft);
        right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth);
      }
      if (style.overflowY !== "visible") {
        top = Math.max(top, bounds.top + parent.clientTop);
        bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight);
      }
      if (right <= left || bottom <= top) return false;
    }
    return true;
  };
  const links = [];
  const elsewhere = [];
  let text = "";
  const walk = (n) => {
    if (text.length > ${TEXT_CHARS}) return;
    if (n.nodeType === Node.TEXT_NODE) { if (!isSeen(n.parentElement)) return; const t = n.textContent.replace(/\\s+/g, " "); if (t.trim() !== "") text += t; return; }
    if (n.nodeType !== Node.ELEMENT_NODE || skip.has(n.tagName.toUpperCase()) || n.isContentEditable) return;
    const s = getComputedStyle(n);
    if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return;
    const from = text.length;
    for (const c of n.childNodes) walk(c);
    if (n.tagName.toUpperCase() === "A" && n.href && isOwn(n.href) && isSeen(n) && !n.closest('[aria-disabled="true"], [inert]') && links.length < ${LINK_COUNT}) {
      links.push({ href: n.href, text: text.slice(from).replace(/\\s+/g, " ").trim().slice(0, ${LINK_TEXT_CHARS}) });
    }
    if (n.tagName.toUpperCase() === "A" && n.href && elsewhere.length < ${ELSEWHERE_COUNT} && isElsewhere(n.href) && isSeen(n)) {
      elsewhere.push({ href: n.href, text: (text.slice(from).trim() || n.getAttribute("aria-label") || n.title || "").replace(/\\s+/g, " ").trim().slice(0, ${LINK_TEXT_CHARS}) });
    }
    if (s.display !== "inline") text += "\\n";
  };
  if (document.body) walk(document.body);
  const clean = text.replace(/[ \\t]*\\n[\\s]*/g, "\\n").trim();
  const base = { elsewhere, links, ready: document.readyState === "complete", text: clean.slice(0, ${TEXT_CHARS}), title: document.title, truncated: clean.length > ${TEXT_CHARS}, url: location.href };
  if (!${includeElements ? "true" : "false"}) return base;
  for (const old of document.querySelectorAll("[data-life-ref]")) old.removeAttribute("data-life-ref");
  const roles = new Set(["button", "link", "checkbox", "radio", "tab", "menuitem", "option", "switch", "combobox"]);
  const selector = "button, a[href], input, textarea, select, [role]";
  const elements = [];
  let idx = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= ${ELEMENT_COUNT}) break;
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (tag !== "button" && tag !== "a" && tag !== "input" && tag !== "textarea" && tag !== "select" && !roles.has(role)) continue;
    const inputType = tag === "input" ? (el.type || "text").toLowerCase() : undefined;
    if (inputType === "password" || inputType === "hidden") continue;
    if (!isSeen(el) || el.closest('[inert]')) continue;
    idx += 1;
    const ref = "e" + idx;
    el.setAttribute("data-life-ref", ref);
    const aria = el.getAttribute("aria-label") || "";
    const labelledBy = (el.labels && el.labels[0] ? el.labels[0].innerText : "") || "";
    const placeholder = el.getAttribute("placeholder") || "";
    const inner = tag === "input" || tag === "textarea" || tag === "select" ? "" : (el.innerText || "");
    const label = (aria || labelledBy || inner || placeholder || el.getAttribute("name") || "").replace(/\\s+/g, " ").trim().slice(0, ${ELEMENT_LABEL_CHARS});
    const item = { label, ref, tag };
    if (role) item.role = role;
    if (inputType) item.type = inputType;
    if (el.matches(":disabled") || el.closest('[aria-disabled="true"]')) item.disabled = true;
    if (typeof el.checked === "boolean" && (inputType === "checkbox" || inputType === "radio")) item.checked = el.checked;
    elements.push(item);
  }
  return { ...base, elements };
})()`;

const ShownElementSchema = z.object({
  checked: z.boolean().optional(),
  disabled: z.boolean().optional(),
  label: z.string(),
  ref: z.string(),
  role: z.string().optional(),
  tag: z.string(),
  type: z.string().optional(),
});
const Shown = z.object({
  elsewhere: z
    .array(z.object({ href: z.string(), text: z.string() }))
    .max(ELSEWHERE_COUNT)
    .optional(),
  elements: z.array(ShownElementSchema).optional(),
  links: z.array(z.object({ href: z.string(), text: z.string() })),
  ready: z.boolean(),
  text: z.string(),
  title: z.string(),
  truncated: z.boolean(),
  url: z.string(),
});
const ShownResult = z.object({ result: z.object({ value: Shown }) });
const Navigated = z.object({ errorText: z.string().optional() });
const ActionResult = z.object({
  result: z.object({
    value: z.union([
      z.object({ ok: z.literal(true) }),
      z.object({ error: z.string() }),
    ]),
  }),
});
const NodeId = z.object({ nodeId: z.number() });
const DocumentRoot = z.object({ root: NodeId });
const Fetched = z.union([
  z.object({ error: z.string() }),
  z.object({ size: z.number(), type: z.string() }),
]);
const FetchedResult = z.object({ result: z.object({ value: Fetched }) });
const ChunkResult = z.object({ result: z.object({ value: z.string() }) });

/** Whether `url` is a URL of exactly `origin` (scheme, host and port), over https. */
const isOnOrigin = (url: string, origin: string): boolean =>
  URL.canParse(url) &&
  new URL(url).protocol === HTTPS &&
  new URL(url).origin === origin;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve: () => void): void => {
    setTimeout(resolve, ms);
  });

/** Evaluates `expression` in the page, waiting for a promise it returns. */
const evaluate = (
  p: SignedInPage,
  expression: string,
  awaitPromise = false
): Promise<unknown> =>
  p.send(
    "Runtime.evaluate",
    { awaitPromise, expression, returnByValue: true },
    p.session
  );

/**
 * What the page shows now, with whether it finished loading. Chrome's page for a load the guard refused (a link or a
 * script going elsewhere) is refused here too, the browser kept; any other page off the card's origin throws `OffSite`.
 */
export const readNow = async (
  p: SignedInPage,
  includeElements = false
): Promise<ShownPage & { ready: boolean }> => {
  const shown = ShownResult.parse(
    await evaluate(p, readShownScript(includeElements))
  ).result.value;
  if (shown.url.startsWith(REFUSED_PAGE)) {
    throw new Error(
      "Life refused a page of another site there: open a page of the card's site again."
    );
  }
  if (!isOnOrigin(shown.url, p.origin)) {
    throw new OffSite("the signed-in page left the card's site");
  }
  return shown;
};

/** What the page shows now, or undefined for a read torn by a navigation (its context gone): read again. */
const readSteady = async (
  p: SignedInPage,
  includeElements = false
): Promise<(ShownPage & { ready: boolean }) | undefined> => {
  try {
    return await readNow(p, includeElements);
  } catch (error: unknown) {
    if (error instanceof OffSite || p.isClosed()) {
      throw error;
    }
    if (error instanceof Error && error.message.startsWith("Life refused")) {
      throw error;
    }
    return undefined;
  }
};

/** What the page shows once loaded and read the same twice, or the last read after `SETTLE_MS`. */
const readShown = async (
  p: SignedInPage,
  includeElements = false
): Promise<ShownPage> => {
  const until = clock().getTime() + SETTLE_MS;
  let last = await readNow(p, includeElements);
  while (clock().getTime() < until) {
    await sleep(POLL_MS);
    const next = await readSteady(p, includeElements);
    if (next === undefined) {
      continue;
    }
    if (
      next.ready &&
      last.ready &&
      next.url === last.url &&
      next.text === last.text
    ) {
      last = next;
      break;
    }
    last = next;
  }
  const { ready: _ready, ...page } = last;
  return page;
};

/** Opens `url`, a page of the card's origin, by a top-level GET, and reads it. */
const openOnSite = async (
  p: SignedInPage,
  url: string,
  includeElements = false
): Promise<ShownPage> => {
  const { errorText } = Navigated.parse(
    await p.send("Page.navigate", { url }, p.session)
  );
  if (errorText !== undefined) {
    throw new Error(
      `the page did not open (${errorText}): a page elsewhere is refused.`
    );
  }
  return await readShown(p, includeElements);
};

/** Visibility and non-password guard shared by click/type/select scripts. */
const ELEMENT_GUARD = `
  if (location.origin !== origin) return { error: "the page left the card's site" };
  const el = document.querySelector('[data-life-ref="' + ref + '"]');
  if (!el) return { error: "element " + ref + " is no longer on the page: read the page again" };
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) return { error: "element " + ref + " is not visible" };
  if (el.disabled === true || el.getAttribute("aria-disabled") === "true") return { error: "element " + ref + " is disabled" };
  if (el.tagName === "INPUT" && (el.type || "").toLowerCase() === "password") return { error: "refused: password fields are never touched by an agent" };
`;

const clickScript = (origin: string, ref: string): string => `(() => {
  const origin = ${JSON.stringify(origin)};
  const ref = ${JSON.stringify(ref)};
  ${ELEMENT_GUARD}
  if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "center" });
  el.click();
  return { ok: true };
})()`;

const typeFocusCheckScript = (origin: string, ref: string): string => `(() => {
  const origin = ${JSON.stringify(origin)};
  const ref = ${JSON.stringify(ref)};
  ${ELEMENT_GUARD}
  const tag = el.tagName;
  if (tag !== "INPUT" && tag !== "TEXTAREA") return { error: "element " + ref + " is not a text input" };
  const t = tag === "INPUT" ? (el.type || "text").toLowerCase() : "textarea";
  if (t === "password" || t === "hidden" || t === "file") return { error: "refused: cannot type into " + t + " input" };
  if (document.activeElement !== el) return { error: "focus moved away from " + ref + " before typing" };
  el.value = "";
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (location.origin !== origin || document.activeElement !== el) return { error: "focus moved away from " + ref + " before typing" };
  return { ok: true };
})()`;

const selectScript = (
  origin: string,
  ref: string,
  value: string
): string => `(() => {
  const origin = ${JSON.stringify(origin)};
  const ref = ${JSON.stringify(ref)};
  const wanted = ${JSON.stringify(value)};
  ${ELEMENT_GUARD}
  if (el.tagName !== "SELECT") return { error: "element " + ref + " is not a select" };
  const opt = [...el.options].find((o) => !o.disabled && (o.value === wanted || o.text.trim() === wanted));
  if (!opt) return { error: "no matching option on " + ref };
  el.value = opt.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true };
})()`;

const checkActionResult = (raw: unknown): void => {
  const parsed = ActionResult.parse(raw).result.value;
  if ("error" in parsed) {
    throw new Error(parsed.error);
  }
};

/** Runs one bounded interactive action on the card's exact origin, then returns the settled page with fresh element refs. */
const actOnSite = async (p: SignedInPage, act: SiteAct): Promise<ShownPage> => {
  await readNow(p, false);
  switch (act.kind) {
    case "click": {
      checkActionResult(await evaluate(p, clickScript(p.origin, act.ref)));
      break;
    }
    case "type": {
      const { root } = DocumentRoot.parse(
        await p.send("DOM.getDocument", {}, p.session)
      );
      const { nodeId } = NodeId.parse(
        await p.send(
          "DOM.querySelector",
          { nodeId: root.nodeId, selector: `[data-life-ref="${act.ref}"]` },
          p.session
        )
      );
      if (nodeId === 0) {
        throw new Error(
          `element ${act.ref} is no longer on the page: read the page again`
        );
      }
      await p.send("DOM.focus", { nodeId }, p.session);
      // Verify focus stayed on the exact non-password element on `p.origin` before inserting text (guards against focus-hijack handlers).
      checkActionResult(
        await evaluate(p, typeFocusCheckScript(p.origin, act.ref))
      );
      await p.send("Input.insertText", { text: act.text }, p.session);
      break;
    }
    case "select": {
      checkActionResult(
        await evaluate(p, selectScript(p.origin, act.ref, act.value))
      );
      break;
    }
    case "press": {
      const { code, keyCode } = KEY_CODES[act.key];
      await p.send(
        "Input.dispatchKeyEvent",
        {
          code,
          key: act.key,
          ...(act.key === "Enter" ? { text: "\r" } : {}),
          type: act.key === "Enter" ? "keyDown" : "rawKeyDown",
          windowsVirtualKeyCode: keyCode,
        },
        p.session
      );
      await p.send(
        "Input.dispatchKeyEvent",
        { code, key: act.key, type: "keyUp", windowsVirtualKeyCode: keyCode },
        p.session
      );
      break;
    }
  }
  return await readShown(p, true);
};

/**
 * The page's fetch of `url` with its cookies for its own origin alone (`same-origin`: none go along a redirect elsewhere),
 * kept in the page; refused unless the page and the answer are both on `origin` over https, and over `SAVE_BYTES`.
 */
const fetchInPage = (url: string, origin: string): string => `(async () => {
  const origin = ${JSON.stringify(origin)};
  try {
    if (location.origin !== origin) return { error: "the page is not on the card's site" };
    const r = await fetch(${JSON.stringify(url)}, { credentials: "same-origin", redirect: "follow" });
    const at = new URL(r.url);
    if (at.protocol !== "https:" || at.origin !== origin) return { error: "the file is on another site" };
    if (!r.ok) return { error: "the site answered " + r.status };
    if (Number(r.headers.get("content-length") ?? "0") > ${SAVE_BYTES}) return { error: "the file is over 10 MiB" };
    const parts = [];
    let size = 0;
    if (r.body) {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > ${SAVE_BYTES}) { await reader.cancel(); return { error: "the file is over 10 MiB" }; }
        parts.push(value);
      }
    }
    window.__lifeSaved = new Uint8Array(await new Blob(parts).arrayBuffer());
    return { size, type: r.headers.get("content-type") ?? "application/octet-stream" };
  } catch {
    return { error: "the file could not be fetched from the card's site (it may be on another site)" };
  }
})()`;

/** Bytes `from` to `from + CHUNK_BYTES` of the page's kept file, in base64. */
const chunkAt = (from: number): string => `(() => {
  const b = window.__lifeSaved.subarray(${from}, ${from + CHUNK_BYTES});
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
})()`;

/**
 * Fetches `url`, a file of the card's origin, in the page (its cookies, a GET), and reads it back in chunks. One the site
 * redirects to another address is fetched there by Life itself, with nothing of his (`fetchElsewhere`).
 */
const fetchOnSite = async (
  p: SignedInPage,
  url: string
): Promise<FetchedFile> => {
  await readNow(p, false);
  const redirectedTo = p.watchRedirect(url);
  let elsewhere: string | undefined;
  let raw: unknown;
  try {
    raw = await evaluate(p, fetchInPage(url, p.origin), true);
  } finally {
    elsewhere = redirectedTo();
  }
  const answer = FetchedResult.safeParse(raw);
  if (elsewhere !== undefined) {
    return await fetchElsewhere(elsewhere);
  }
  if (!answer.success) {
    throw new Error("the file could not be fetched from the card's site");
  }
  const fetched = answer.data.result.value;
  if ("error" in fetched) {
    throw new Error(fetched.error);
  }
  // The page's own count is checked here too: Life never takes more than `SAVE_BYTES` from it.
  if (!(fetched.size >= 0 && fetched.size <= SAVE_BYTES)) {
    throw new Error("the file is over 10 MiB");
  }
  try {
    const parts: Buffer[] = [];
    let taken = 0;
    for (let from = 0; from < fetched.size; from += CHUNK_BYTES) {
      const chunk = Buffer.from(
        ChunkResult.parse(await evaluate(p, chunkAt(from))).result.value,
        "base64"
      );
      taken += chunk.length;
      if (taken > SAVE_BYTES) {
        throw new Error("the file is over 10 MiB");
      }
      parts.push(chunk);
    }
    return { bytes: new Uint8Array(Buffer.concat(parts)), type: fetched.type };
  } finally {
    await evaluate(p, "delete window.__lifeSaved").catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "site-sign-in.cleanup" });
    });
  }
};

export type { SignedInPage, SiteAct };
export { actOnSite, fetchOnSite, isOnOrigin, OffSite, openOnSite, readShown };
