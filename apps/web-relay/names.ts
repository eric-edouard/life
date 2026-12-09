import { randomBytes } from "node:crypto";

// A web address's name: the label before `.hostedbyme.app`. Random by default; a user may ask for one of their own at
// setup (the owner's ruling of 9 Dec 2026), and the relay re-checks every rule here, whatever the Mac checked first.

/** The domain every web address sits under. */
export const DOMAIN = "hostedbyme.app";

/** 3 to 30 of a-z, 0-9 and hyphen, no hyphen at either end. */
const SHAPE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const RANDOM_LENGTH = 10;

/** The relay's own names and the ones a mail or web host expects: never a user's. */
const RESERVED = new Set([
  "abuse",
  "admin",
  "api",
  "dns",
  "ftp",
  "hostmaster",
  "mail",
  "ns1",
  "ns2",
  "postmaster",
  "relay",
  "smtp",
  "status",
  "webmaster",
  "www",
]);

// ponytail: a substring match, so `pineapple` reads as Apple's; a word list per brand if real names get refused.
/** Words that make an address look like a sign-in, bank or payment page. */
const SIGN_IN_WORDS = [
  "account",
  "auth",
  "bank",
  "billing",
  "login",
  "password",
  "paypal",
  "secure",
  "signin",
  "support",
  "verify",
  "wallet",
];
/** Other companies' names, the ones a page would borrow to be trusted. */
const COMPANY_WORDS = [
  "amazon",
  "anthropic",
  "apple",
  "chatgpt",
  "claude",
  "facebook",
  "gemini",
  "google",
  "icloud",
  "instagram",
  "microsoft",
  "openai",
  "whatsapp",
];

export type BlockedReason = "sign-in" | "company" | "reserved";

/** Why a well-shaped name can't be anyone's, or null when it can. */
export function blockedReasonOf(name: string): BlockedReason | null {
  if (RESERVED.has(name)) {
    return "reserved";
  }
  if (SIGN_IN_WORDS.some((w) => name.includes(w))) {
    return "sign-in";
  }
  return COMPANY_WORDS.some((w) => name.includes(w)) ? "company" : null;
}

/** Whether `name` has a name's shape; `xn--` and any double hyphen are out (punycode look-alikes). */
export const isNameShape = (name: string) =>
  SHAPE.test(name) && !name.includes("--");

/** A fresh random name: 10 base32 characters, about 50 bits. */
export function randomName() {
  return [...randomBytes(RANDOM_LENGTH)]
    .map((b) => BASE32[b % BASE32.length])
    .join("");
}

/** Names near a taken one, in the order they are offered; the caller keeps the free ones. */
export function nearNamesOf(name: string): string[] {
  const base = name.slice(0, 25);
  return [`${base}-life`, `${base}-home`, `${base}-mac`, `my-${base}`]
    .concat([2, 3, 7].map((n) => `${base}${n}`))
    .filter((n) => isNameShape(n) && !blockedReasonOf(n));
}

/** The name a visitor's host asks for when it is one label under `DOMAIN`, else null (an own domain, or nothing). */
export function nameOfHost(host: string): string | null {
  const suffix = `.${DOMAIN}`;
  if (!host.endsWith(suffix)) {
    return null;
  }
  const label = host.slice(0, -suffix.length);
  return isNameShape(label) ? label : null;
}
