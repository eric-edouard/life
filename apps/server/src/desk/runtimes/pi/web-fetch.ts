import { htmlTextOf } from "../../../core/html-text";

// A public page as text, one way for everyone who fetches one: a pi agent's `web_fetch` (`desk/runtimes/pi/web-tools.ts`)
// and the desk's `pages` event channel (`events/event-channels.ts`), which compares what it gives between reads.

/** The most a fetch reads of a body. */
const FETCH_BYTES = 2_000_000;
const FETCH_WITHIN_MS = 30_000;

/** Bodies a fetch reads as text: any `text/`, JSON, XML, JavaScript. */
const TEXTUAL = /^text\/|json|xml|javascript/;

/** The caller's signal, ended also past `FETCH_WITHIN_MS`. */
const withinOf = (signal: AbortSignal | undefined) =>
  AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(FETCH_WITHIN_MS),
  ]);

/** The first `FETCH_BYTES` of a body, as text. */
async function readCapped(body: ReadableStream<Uint8Array> | null) {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body ?? []) {
    parts.push(chunk);
    size += chunk.length;
    if (size >= FETCH_BYTES) {
      break;
    }
  }
  return new TextDecoder().decode(
    Buffer.concat(parts).subarray(0, FETCH_BYTES)
  );
}

/** `url`'s status and text: a page's text, a textual body as it is, any other body by its type alone. */
export async function webFetch(url: string, signal?: AbortSignal) {
  const r = await fetch(url, {
    signal: withinOf(signal),
  });
  const type = r.headers.get("content-type") ?? "";
  if (!TEXTUAL.test(type)) {
    await r.body?.cancel();
    return `${r.status} ${url}\n\nNot text: ${type || "no type"}, ${r.headers.get("content-length") ?? "unknown"} bytes`;
  }
  const body = await readCapped(r.body);
  return `${r.status} ${url}\n\n${type.includes("html") ? htmlTextOf(body) : body}`;
}
