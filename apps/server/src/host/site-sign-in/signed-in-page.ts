import { z } from "zod";

import { clock } from "../../core/clock";

// What a worker may do with his signed-in browser (PR C of the Vault plan): read the page it shows, open another page of
// the card's exact origin by a GET, and save one file of that origin. Nothing types, clicks or submits; nothing hands
// over a cookie, the profile or the browser itself. Every read checks the page is still on the card's origin first.

/** One DevTools call over the browser's pipe. */
type Send = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string
) => Promise<unknown>;

/** The signed-in browser's page, as this module drives it. */
interface SignedInPage {
  isClosed: () => boolean;
  readonly origin: string;
  send: Send;
  readonly session: string;
}

/** What the page shows: never a field's value, a script or a style. */
interface ShownPage {
  links: { href: string; text: string }[];
  text: string;
  title: string;
  truncated: boolean;
  url: string;
}

/** A file the page fetched from its own origin. */
interface FetchedFile {
  bytes: Uint8Array;
  type: string;
}

/** The page is no longer on the card's origin: its browser must close. */
class OffSite extends Error {}

const TEXT_CHARS = 40_000;
const LINK_COUNT = 200;
const LINK_TEXT_CHARS = 200;
const SAVE_BYTES = 10 * 1024 * 1024;
/** Bytes read back per call: 512 KiB of base64. */
const CHUNK_BYTES = 393_216;
const SETTLE_MS = 8000;
const POLL_MS = 400;
const HTTPS = "https:";
/** Chrome's own page for a load the guard refused: no site's words, nothing to read. */
const REFUSED_PAGE = "chrome-error:";

/**
 * The page's visible words and its visible links to its own https origin, in one walk from the body: inputs, scripts,
 * styles, editable and hidden parts left out of both, a link's words being the walk's own words inside it.
 */
const READ_SHOWN = `(() => {
  const skip = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "EMBED", "CANVAS", "SVG"]);
  const own = location.origin;
  const isOwn = (href) => { try { const u = new URL(href); return u.protocol === "https:" && u.origin === own; } catch { return false; } };
  const links = [];
  let text = "";
  const walk = (n) => {
    if (text.length > ${TEXT_CHARS}) return;
    if (n.nodeType === Node.TEXT_NODE) { const t = n.textContent.replace(/\\s+/g, " "); if (t.trim() !== "") text += t; return; }
    if (n.nodeType !== Node.ELEMENT_NODE || skip.has(n.tagName.toUpperCase()) || n.isContentEditable) return;
    const s = getComputedStyle(n);
    if (s.display === "none" || s.visibility === "hidden") return;
    const from = text.length;
    for (const c of n.childNodes) walk(c);
    if (n.tagName.toUpperCase() === "A" && n.href && isOwn(n.href) && links.length < ${LINK_COUNT}) {
      links.push({ href: n.href, text: text.slice(from).replace(/\\s+/g, " ").trim().slice(0, ${LINK_TEXT_CHARS}) });
    }
    if (s.display !== "inline") text += "\\n";
  };
  if (document.body) walk(document.body);
  const clean = text.replace(/[ \\t]*\\n[\\s]*/g, "\\n").trim();
  return { links, ready: document.readyState === "complete", text: clean.slice(0, ${TEXT_CHARS}), title: document.title, truncated: clean.length > ${TEXT_CHARS}, url: location.href };
})()`;

const Shown = z.object({
  links: z.array(z.object({ href: z.string(), text: z.string() })),
  ready: z.boolean(),
  text: z.string(),
  title: z.string(),
  truncated: z.boolean(),
  url: z.string(),
});
const ShownResult = z.object({ result: z.object({ value: Shown }) });
const Navigated = z.object({ errorText: z.string().optional() });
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
const readNow = async (
  p: SignedInPage
): Promise<ShownPage & { ready: boolean }> => {
  const shown = ShownResult.parse(await evaluate(p, READ_SHOWN)).result.value;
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
  p: SignedInPage
): Promise<(ShownPage & { ready: boolean }) | undefined> => {
  try {
    return await readNow(p);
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
const readShown = async (p: SignedInPage): Promise<ShownPage> => {
  const until = clock().getTime() + SETTLE_MS;
  let last = await readNow(p);
  while (clock().getTime() < until) {
    await sleep(POLL_MS);
    const next = await readSteady(p);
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
const openOnSite = async (p: SignedInPage, url: string): Promise<ShownPage> => {
  const { errorText } = Navigated.parse(
    await p.send("Page.navigate", { url }, p.session)
  );
  if (errorText !== undefined) {
    throw new Error(
      `the page did not open (${errorText}): a page elsewhere is refused.`
    );
  }
  return await readShown(p);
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

/** Fetches `url`, a file of the card's origin, in the page (its cookies, a GET), and reads it back in chunks. */
const fetchOnSite = async (
  p: SignedInPage,
  url: string
): Promise<FetchedFile> => {
  await readNow(p);
  const answer = FetchedResult.safeParse(
    await evaluate(p, fetchInPage(url, p.origin), true)
  );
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
    await evaluate(p, "delete window.__lifeSaved").catch(
      (): undefined => undefined
    );
  }
};

export type { FetchedFile, Send, ShownPage, SignedInPage };
export { fetchOnSite, isOnOrigin, OffSite, openOnSite, readShown };
