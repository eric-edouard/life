import { get } from "node:http";

// The last step of a sign-in begun on this computer and finished on his phone: the page redirects to a loopback address
// his phone caught, and that address is handed to the program on this computer that is waiting for it. The address
// carries a one-time code: nothing here logs it, keeps it or puts it in an error.

/** Longer than any provider's redirect, Google's long `scope` included. */
const MAX_CHARS = 16_384;
const REDIRECT_HOPS = 3;
const DELIVER_MS = 30_000;
const FIRST_REDIRECT = 300;
const PAST_REDIRECTS = 400;
const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost"]);

/** Where a sign-in page will send the browser back, and the `state` it will carry. */
export interface SignInRedirect {
  state: string;
  uri: URL;
}

const hasNoCredentials = (url: URL) =>
  url.username === "" && url.password === "" && url.hash === "";

/**
 * What `page` redirects to when it can be caught on his phone: an https page naming one `http` loopback address with its
 * own port, and one `state`. Null for a pasted code, a device code and anything else: the computer does those. Pure.
 */
export function redirectOf(page: string): SignInRedirect | null {
  const url = URL.parse(page);
  if (url?.protocol !== "https:") {
    return null;
  }
  const uris = url.searchParams.getAll("redirect_uri");
  const states = url.searchParams.getAll("state");
  const uri = URL.parse(uris[0] ?? "");
  const state = states[0] ?? "";
  if (
    uris.length !== 1 ||
    states.length !== 1 ||
    state === "" ||
    uri?.protocol !== "http:" ||
    !LOOPBACK_NAMES.has(uri.hostname) ||
    uri.port === "" ||
    uri.search !== "" ||
    !hasNoCredentials(uri)
  ) {
    return null;
  }
  return { state, uri };
}

/** `raw` when it is the answer to exactly this sign-in: its address, its `state`, and one code or one refusal. Pure. */
export function callbackOf(
  { state, uri }: SignInRedirect,
  raw: string
): URL | null {
  const url = raw.length > MAX_CHARS ? null : URL.parse(raw);
  if (
    url?.protocol !== "http:" ||
    url.host !== uri.host ||
    url.pathname !== uri.pathname ||
    !hasNoCredentials(url)
  ) {
    return null;
  }
  const states = url.searchParams.getAll("state");
  const answers = [
    ...url.searchParams.getAll("code"),
    ...url.searchParams.getAll("error"),
  ];
  return states.length === 1 && states[0] === state && answers.length === 1
    ? url
    : null;
}

/** One GET of `url` on the loopback address `address`, under its own `Host`; no proxy sees it (`node:http`). */
const getOn = (address: string, url: URL, timeout: number) =>
  new Promise<{ location?: string; status: number }>((resolve, reject) => {
    const request = get(
      {
        headers: { host: url.host },
        host: address,
        path: `${url.pathname}${url.search}`,
        port: url.port,
        timeout,
      },
      (response) => {
        response.resume();
        resolve({
          location: response.headers.location,
          status: response.statusCode ?? 0,
        });
      }
    );
    // The program has the code and is slow: its sign-in's state says how it ended, so no failure here.
    request.on("timeout", () => {
      resolve({ status: 0 });
      request.destroy();
    });
    request.on("error", reject);
  });

/** `url`, on `127.0.0.1`, else `::1`: a program that listens on "localhost" may hold either. A code is sent once. */
const getLoopback = async (url: URL, timeout: number) => {
  try {
    return await getOn("127.0.0.1", url, timeout);
  } catch (error) {
    if (
      !(error instanceof Error && "code" in error) ||
      error.code !== "ECONNREFUSED"
    ) {
      throw error;
    }
    return await getOn("::1", url, timeout);
  }
};

/**
 * Hands `callback` to the program waiting for it on this computer, as his browser would have: its own redirects back to
 * the same port are followed (Codex ends its sign-in on a second page), any other is left alone.
 */
export async function deliverRedirect(
  callback: URL,
  timeout = DELIVER_MS
): Promise<void> {
  let url = callback;
  for (let hop = 0; hop <= REDIRECT_HOPS; hop += 1) {
    const answer = await getLoopback(url, timeout);
    const next = URL.parse(answer.location ?? "", url);
    if (
      answer.status < FIRST_REDIRECT ||
      answer.status >= PAST_REDIRECTS ||
      next?.protocol !== "http:" ||
      !LOOPBACK_NAMES.has(next.hostname) ||
      next.port !== callback.port
    ) {
      return;
    }
    url = next;
  }
}
