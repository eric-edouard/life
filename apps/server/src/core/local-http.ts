const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The host names used by Life's local helpers on both platforms. */
export const isLocalHelper = (url: URL) => LOOPBACK_HOSTS.has(url.hostname);

/** Validate the final URL, including any path returned by the helper. */
export function localHttp(url: URL) {
  if (
    url.protocol !== "http:" ||
    !isLocalHelper(url) ||
    url.username ||
    url.password
  )
    throw new Error("Expected an HTTP loopback helper");
  return { proxy: false, redirect: "error" } as const;
}
