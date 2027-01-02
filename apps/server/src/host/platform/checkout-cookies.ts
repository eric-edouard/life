import { BlockList, isIP, isIPv4 } from "node:net";

import { z } from "zod";

import type { Send } from "./browser-pipe";

// Strict cookie sanitizer and CDP cookie helpers for Tier 2 isolated in-app checkout handoff.
// Preserves host-only (no leading `.`) vs domain (leading `.`) semantics, rejects Set-Cookie injection characters
// (`;`, `\r`, `\n`, all C0/C1 control characters), rejects non-public domains / IP literals, and bounds payload size.

/** Maximum number of guest checkout cookies transferred to an isolated in-app WebView. */
export const MAX_CHECKOUT_COOKIES = 150;
/** Maximum UTF-8 serialized JSON byte length of the checkout cookie array. */
export const MAX_CHECKOUT_COOKIES_BYTES = 64 * 1024;

export const CheckoutCookieSameSite = z.enum(["Lax", "None", "Strict"]);
export type CheckoutCookieSameSite = z.infer<typeof CheckoutCookieSameSite>;

export const CheckoutCookie = z
  .object({
    domain: z.string().min(1),
    expires: z.number().finite().positive().optional(),
    httpOnly: z.boolean().optional(),
    name: z.string().min(1),
    path: z.string().min(1),
    sameSite: CheckoutCookieSameSite.optional(),
    secure: z.boolean().optional(),
    value: z.string(),
  })
  .strict();
export type CheckoutCookie = z.infer<typeof CheckoutCookie>;

export interface SanitizeCheckoutCookiesOptions {
  /** Test-only: permits local loopback cookie domains (`127.0.0.1`, `::1`, `localhost`). */
  allowLoopback?: boolean;
}

const RawCheckoutCookie = z.object({
  domain: z.string(),
  expires: z.number().optional(),
  httpOnly: z.boolean().optional(),
  name: z.string(),
  path: z.string(),
  sameSite: z.string().optional(),
  secure: z.boolean().optional(),
  session: z.boolean().optional(),
  value: z.string(),
});

const CdpStorageCookies = z.object({
  cookies: z.array(z.unknown()),
});

/** Matches all C0 (`U+0000..U+001F`), DEL (`U+007F`), C1 (`U+0080..U+009F`) control chars and `;`. */
const FORBIDDEN_COOKIE_CHAR = /[\p{Cc};]/u;
const WHITESPACE = /\s/u;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const PUBLIC_TLD =
  /^(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?)$/u;
const RESERVED_NON_PUBLIC = ["local", "internal", "arpa", "localhost"] as const;

const LOOPBACK_V4 = new BlockList();
LOOPBACK_V4.addSubnet("127.0.0.0", 8, "ipv4");

const LOOPBACK_V6 = new BlockList();
LOOPBACK_V6.addAddress("::1", "ipv6");
LOOPBACK_V6.addSubnet("::ffff:127.0.0.0", 104, "ipv6");

const isLoopbackCookieHost = (host: string): boolean =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  (isIPv4(host) && LOOPBACK_V4.check(host, "ipv4")) ||
  (isIP(host) === 6 && LOOPBACK_V6.check(host, "ipv6"));

const validateCookieDomain = (
  rawDomain: string,
  allowLoopback: boolean
): string => {
  if (FORBIDDEN_COOKIE_CHAR.test(rawDomain) || WHITESPACE.test(rawDomain)) {
    throw new Error(
      "Checkout cookie domain contains forbidden characters or whitespace."
    );
  }
  const domain = rawDomain.toLowerCase();
  if (domain === "" || domain.startsWith("..")) {
    throw new Error("Checkout cookie domain is invalid.");
  }
  const host = domain.startsWith(".") ? domain.slice(1) : domain;
  if (host === "" || host.length > 253) {
    throw new Error("Checkout cookie domain is invalid.");
  }
  if (isLoopbackCookieHost(host)) {
    if (allowLoopback) {
      return domain;
    }
    throw new Error("Checkout cookie domain must not target a loopback host.");
  }
  if (isIP(host) !== 0 || host.includes(":")) {
    throw new Error("Checkout cookie domain must not target an IP literal.");
  }
  for (const suffix of RESERVED_NON_PUBLIC) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      throw new Error(
        `Checkout cookie domain must not target a .${suffix} host.`
      );
    }
  }
  if (!host.includes(".")) {
    throw new Error("Checkout cookie domain must be a public domain.");
  }
  const labels = host.split(".");
  const tld = labels.at(-1) ?? "";
  if (
    !labels.every((label) => DNS_LABEL.test(label)) ||
    !PUBLIC_TLD.test(tld)
  ) {
    throw new Error("Checkout cookie domain must be a valid public domain.");
  }
  return domain;
};

/**
 * Strictly validates and normalizes guest checkout cookies for Tier 2 verification and phone WebView handoff.
 * Never logs or includes raw cookie values in thrown errors.
 */
export function sanitizeCheckoutCookies(
  raw: readonly unknown[],
  options?: SanitizeCheckoutCookiesOptions
): CheckoutCookie[] {
  const allowLoopback = options?.allowLoopback === true;
  if (raw.length > MAX_CHECKOUT_COOKIES) {
    throw new Error(`Checkout cookie count exceeds ${MAX_CHECKOUT_COOKIES}.`);
  }
  const cookies: CheckoutCookie[] = [];
  for (const entry of raw) {
    const parsed = RawCheckoutCookie.safeParse(entry);
    if (!parsed.success) {
      throw new Error("Checkout cookie has an invalid shape.");
    }
    const c = parsed.data;
    if (
      c.name === "" ||
      c.name.includes("=") ||
      WHITESPACE.test(c.name) ||
      FORBIDDEN_COOKIE_CHAR.test(c.name)
    ) {
      throw new Error("Checkout cookie name contains forbidden characters.");
    }
    if (FORBIDDEN_COOKIE_CHAR.test(c.value)) {
      throw new Error("Checkout cookie value contains forbidden characters.");
    }
    if (!c.path.startsWith("/") || FORBIDDEN_COOKIE_CHAR.test(c.path)) {
      throw new Error("Checkout cookie path must start with '/'.");
    }
    const domain = validateCookieDomain(c.domain, allowLoopback);
    const sameSite = CheckoutCookieSameSite.safeParse(c.sameSite);
    const expires =
      c.session !== true &&
      typeof c.expires === "number" &&
      Number.isFinite(c.expires) &&
      c.expires > 0
        ? c.expires
        : undefined;
    cookies.push({
      domain,
      ...(expires === undefined ? {} : { expires }),
      ...(c.httpOnly === true ? { httpOnly: true } : {}),
      name: c.name,
      path: c.path,
      ...(sameSite.success ? { sameSite: sameSite.data } : {}),
      ...(c.secure === true ? { secure: true } : {}),
      value: c.value,
    });
  }
  if (
    Buffer.byteLength(JSON.stringify(cookies), "utf8") >
    MAX_CHECKOUT_COOKIES_BYTES
  ) {
    throw new Error(
      `Checkout cookies exceed ${MAX_CHECKOUT_COOKIES_BYTES} bytes.`
    );
  }
  return cookies;
}

/**
 * Formats a sanitized `CheckoutCookie` for browser-level CDP `Storage.setCookies` (matching `site-browser.ts`):
 * omits `domain` for host-only cookies (no leading `.`) and passes `url: "https://" + host + path` so host-only and
 * `__Host-` prefix cookies stay intact.
 */
export const cdpCookieOf = (
  cookie: CheckoutCookie
): Record<string, unknown> => ({
  ...(cookie.domain.startsWith(".") ? { domain: cookie.domain } : {}),
  ...(cookie.expires === undefined ? {} : { expires: cookie.expires }),
  ...(cookie.httpOnly === true ? { httpOnly: true } : {}),
  name: cookie.name,
  path: cookie.path,
  ...(cookie.sameSite === undefined ? {} : { sameSite: cookie.sameSite }),
  ...(cookie.secure === true ? { secure: true } : {}),
  url: `https://${cookie.domain.replace(/^\./u, "")}${cookie.path}`,
  value: cookie.value,
});

/** Reads raw browser-level cookies over CDP `Storage.getCookies`. */
export const readCdpCookies = async (send: Send): Promise<unknown[]> =>
  CdpStorageCookies.parse(await send("Storage.getCookies", {})).cookies;
