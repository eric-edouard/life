import { BlockList, isIP, isIPv4 } from "node:net";
import { hostname } from "node:os";

import { z } from "zod";

import type { PayWith } from "../../core/settings";
import { Currency, PayerRef } from "../../core/settings";
import { briefText } from "../../models/prompt-parts";
import { isoDateTime } from "../../records/fields";
import { ACCESS_CHECKS } from "../../wire/integration";
import { nameKey } from "../identity/unit-names";
import type { AccessStatuses } from "./access";
import { accessLineOf, accessStepsOf } from "./access";
import { AdminUse, commandLineOf } from "./admin-command";
import { oneLine } from "./draft";
import { promptPayBahtOf } from "./promptpay";
import { Purchase } from "./purchase";

// What he needs in hand to do a card's step (`needs`, the asks contract): one registry of kinds, each its shape, its
// `line` (Life's plain words of it, which a phone that doesn't know the kind draws: worked out when read, never stored),
// its one line in the card's rules and its page (`fetch("ask/<kind>")`). A new kind is one entry here and one phone
// component; the tool's arguments never change for it.

const https = z.url({ protocol: /^https$/ });
const Access = z
  .object({
    kind: z.literal("access"),
    steps: z
      .array(
        z
          .object({
            check: z.enum(ACCESS_CHECKS),
            /** With `disk_free`: how much free space the step needs, in GB. */
            freeGb: z.number().positive().optional(),
            text: oneLine(120),
          })
          .strict()
          .refine(
            (s) => (s.check === "disk_free") === (s.freeGb !== undefined),
            {
              message: "`freeGb` goes with `disk_free`, and only with it",
            }
          )
      )
      .min(1)
      .max(8),
  })
  .strict();
const Account = z
  .object({
    bank: oneLine(80).optional(),
    bic: z
      .string()
      .regex(/^[A-Z0-9]{8,11}$/)
      .optional(),
    holder: oneLine(120).optional(),
    /** The holder as the bank writes it in its own script (Thai), when that isn't Latin: Life sees the payment by either. */
    holderLocalScript: oneLine(120).optional(),
    kind: z.literal("account"),
    number: oneLine(60),
    scheme: z
      .enum(["th_account", "promptpay", "iban", "swift", "other"])
      .optional(),
  })
  .strict();
/** One command he approves with Face ID, run by Life as administrator (`runsAdmin`); `uses` is Life's, set when asked. */
const Admin = z
  .object({
    /** What it affects, in the asker's words, shown to him as theirs. */
    affects: oneLine(200),
    /** The program by its full path, then its arguments: never a shell line. */
    command: z.array(z.string().max(1000)).min(1).max(64),
    kind: z.literal("admin"),
    uses: z.array(AdminUse).optional(),
  })
  .strict();
const Amount = z
  .object({
    currency: Currency,
    kind: z.literal("amount"),
    /** Who pays when not him: a project or organization of his directory, by its ref; it picks his pay-with app. */
    payer: PayerRef.optional(),
    value: z.number().positive(),
  })
  .strict();
const App = z
  .object({
    kind: z.literal("app"),
    name: oneLine(60),
    /** An https link into the app (a universal link or its store page), opened by his own tap. */
    url: https.optional(),
  })
  .strict();
/** A phone call only he can make: strict E.164, so no local, short, emergency or service number reaches his button. */
const Call = z
  .object({
    kind: z.literal("call"),
    name: oneLine(120),
    number: z.string().regex(/^\+[1-9]\d{6,14}$/),
    /** The message, file or observation holding the number, as a ref `fetch` opens. */
    ref: oneLine(300).optional(),
    /** What they are to him ("Notary"). */
    role: oneLine(60).optional(),
    /** Where the number was found, as he'd know it ("Kit's mail of 20 Nov"): shown under it. */
    source: oneLine(80),
  })
  .strict();
/** Maximum allowed length of a verified zero-cookie checkout URL. */
export const MAX_CHECKOUT_URL_CHARS = 2048;

const LOOPBACK_V4 = new BlockList();
LOOPBACK_V4.addSubnet("127.0.0.0", 8, "ipv4");

const NOT_PUBLIC_V4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  NOT_PUBLIC_V4.addSubnet(net, bits, "ipv4");
}

const LOOPBACK_V6 = new BlockList();
LOOPBACK_V6.addAddress("::1", "ipv6");
LOOPBACK_V6.addSubnet("::ffff:127.0.0.0", 104, "ipv6");

const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");

const NOT_PUBLIC_V6 = new BlockList();
NOT_PUBLIC_V6.addSubnet("2001::", 23, "ipv6");
NOT_PUBLIC_V6.addSubnet("2001:db8::", 32, "ipv6");
NOT_PUBLIC_V6.addSubnet("2002::", 16, "ipv6");
NOT_PUBLIC_V6.addSubnet("3fff::", 20, "ipv6");

const hasControlChars = (raw: string): boolean => {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
};

export interface ValidateCheckoutUrlOptions {
  /** Test-only: permits local loopback hosts (`127.0.0.1`, `::1`, `localhost`) over `http:` or `https:`. */
  allowLoopback?: boolean;
}

const isLoopbackHost = (host: string): boolean =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  (isIPv4(host) && LOOPBACK_V4.check(host, "ipv4")) ||
  (isIP(host) === 6 && LOOPBACK_V6.check(host, "ipv6"));

/**
 * Strictly validates a checkout/cart URL before verification or card storage: `https:` only (no `http:`, `javascript:`,
 * `data:`, `file:`), no embedded credentials, max 2048 chars, and no loopback, private RFC1918, link-local, or `.local`
 * host unless `allowLoopback: true` is explicitly set for local tests.
 */
export function validateCheckoutUrl(
  raw: string,
  options?: ValidateCheckoutUrlOptions
): URL {
  if (raw.length === 0) {
    throw new Error("Checkout URL must not be empty.");
  }
  if (raw.length > MAX_CHECKOUT_URL_CHARS) {
    throw new Error(
      `Checkout URL exceeds ${MAX_CHECKOUT_URL_CHARS} characters.`
    );
  }
  if (raw.trim() !== raw || hasControlChars(raw)) {
    throw new Error(
      "Checkout URL must not contain surrounding whitespace or control characters."
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Checkout URL is not a valid URL.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Checkout URL must not include a username or password.");
  }
  const host = parsed.hostname
    .toLowerCase()
    .replaceAll(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "");
  if (host === "") {
    throw new Error("Checkout URL must include a host.");
  }
  const loopback = isLoopbackHost(host);
  const allowLoopback = options?.allowLoopback === true;
  if (parsed.protocol !== "https:") {
    if (!(allowLoopback && loopback && parsed.protocol === "http:")) {
      throw new Error(
        `Refused checkout URL scheme "${parsed.protocol}": only https is allowed.`
      );
    }
  }
  if (loopback) {
    if (!allowLoopback) {
      throw new Error("Checkout URL must not target a loopback host.");
    }
    return parsed;
  }
  if (host === "local" || host.endsWith(".local")) {
    throw new Error("Checkout URL must not target a .local host.");
  }
  if (isIPv4(host)) {
    if (NOT_PUBLIC_V4.check(host, "ipv4")) {
      throw new Error(
        "Checkout URL must not target a private or non-public IP address."
      );
    }
    return parsed;
  }
  if (isIP(host) === 6) {
    if (!PUBLIC_V6.check(host, "ipv6") || NOT_PUBLIC_V6.check(host, "ipv6")) {
      throw new Error(
        "Checkout URL must not target a private or non-public IPv6 address."
      );
    }
    return parsed;
  }
  if (!host.includes(".")) {
    throw new Error("Checkout URL must target a public domain.");
  }
  return parsed;
}

const CheckoutUrl = z
  .string()
  .max(MAX_CHECKOUT_URL_CHARS)
  .superRefine((raw, ctx) => {
    try {
      validateCheckoutUrl(raw);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message:
          error instanceof Error ? error.message : "Invalid checkout URL.",
      });
    }
  });

/** The longest a browser-turn card may wait: its page waits no longer. */
export const BROWSER_TURN_MINUTES = 30;
/** A page in Life's isolated browser that the owner acts on directly (`life browser captcha` or `life browser hand`). */
const BrowserNeed = z
  .object({
    browser: z.string().regex(/^web_[0-9a-f]{16}$/u),
    /** Verified zero-cookie checkout/cart URL (`mode: "page"` only) for system browser sheet, with `browser` as fallback. */
    checkoutUrl: CheckoutUrl.optional(),
    /** Verified cookie-backed checkout (`mode: "page"` only, never alongside `checkoutUrl`) for isolated in-app WebView. */
    inAppCheckout: z.literal(true).optional(),
    kind: z.literal("browser"),
    /** `captcha`: reversible inline CAPTCHA; `page`: one-way full-screen hand-over (checkout, 3DS, etc.). */
    mode: z.enum(["captcha", "page"]),
    /** The page's initial host, where his taps go. */
    site: z.string().regex(/^[a-z0-9.-]{1,253}(?::\d{1,5})?$/u),
  })
  .strict()
  .refine(
    (n) => n.mode === "page" || n.checkoutUrl === undefined,
    '`checkoutUrl` is only allowed when `mode` is `"page"`'
  )
  .refine(
    (n) =>
      n.inAppCheckout === undefined ||
      (n.mode === "page" && n.checkoutUrl === undefined),
    '`inAppCheckout` is only allowed when `mode` is `"page"` and `checkoutUrl` is omitted'
  );
const Event = z
  .object({
    end: isoDateTime,
    kind: z.literal("event"),
    place: oneLine(200).optional(),
    /** Popup minutes before it starts, 1 to 3: written with the event on his yes (never a mail). */
    reminders: z.array(z.int().min(0).max(40_320)).min(1).max(3),
    start: isoDateTime,
    title: oneLine(120),
  })
  .strict();
const Link = z
  .object({
    kind: z.literal("link"),
    url: z.url({ protocol: /^https?$/ }),
    vendor: oneLine(60).optional(),
  })
  .strict();
/** The most a sign-in's `account` holds, in characters. */
const SIGN_IN_ACCOUNT_CHARS = 120;
/** A website sign-in Life does on the Mac for the card's task (`signsIn`), at exactly `url`'s origin. */
const SignIn = z
  .object({
    /** Which of his accounts there, as he'd know it ("work", an email): never a password. */
    account: oneLine(SIGN_IN_ACCOUNT_CHARS).optional(),
    /** When true, his sign-in lets the worker act on the card's exact origin (`act_on_signed_in_site`), not only read it. */
    interactive: z.boolean().optional(),
    kind: z.literal("signin"),
    /** The sign-in page: `https`, no user or password in it; its origin (scheme, host, port) is the only place Life fills. */
    url: https.refine((u: string): boolean => {
      const parsed = new URL(u);
      return parsed.username === "" && parsed.password === "";
    }, "a sign-in `url` carries no user or password"),
  })
  .strict();
const Text = z
  .object({
    copy: z.boolean().optional(),
    kind: z.literal("text"),
    label: oneLine(40).optional(),
    text: z.string().min(1).max(500),
  })
  .strict();
const Place = z
  .object({
    address: oneLine(200).optional(),
    appleMapsUrl: https.optional(),
    boltUrl: https.optional(),
    googleMapsUrl: https.optional(),
    kind: z.literal("place"),
    name: oneLine(120),
  })
  .strict();
const Qr = z
  .object({
    kind: z.literal("qr"),
    payload: z.string().min(1).max(1000).optional(),
    /** The message holding the code, as a ref `fetch` opens: his card's source chip opens it. */
    ref: oneLine(300).optional(),
    source: oneLine(200),
  })
  .strict();

export const RequestNeed = z.discriminatedUnion("kind", [
  Access,
  Account,
  Admin,
  Purchase,
  Amount,
  App,
  BrowserNeed,
  Call,
  Event,
  Link,
  Place,
  SignIn,
  Text,
  Qr,
]);
export type RequestNeed = z.infer<typeof RequestNeed>;
type Kind = RequestNeed["kind"];
export type RequestNeedOf<K extends Kind> = Extract<RequestNeed, { kind: K }>;
type Of<K extends Kind> = RequestNeedOf<K>;

/** An amount as he reads it: grouped, two decimals only when it has cents, then its currency ("4,500 THB"). */
export const amountWordsOf = (value: number, currency: string) =>
  `${value.toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
  })} ${currency}`;

/** Country codes of one or two digits; every other has three. */
const COUNTRY_CODE =
  /^\+([17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|\d{3})/;
/** A number grouped for reading only: France in pairs, any other in threes with no digit left alone. */
const numberWordsOf = (number: string) => {
  const code = COUNTRY_CODE.exec(number)?.[0] ?? "";
  const rest = number.slice(code.length);
  const groups = rest.match(
    code === "+33" ? /^\d(?=(?:\d\d)+$)|\d\d/g : /\d{3}(?!\d$)|\d+/g
  );
  return [code, ...(groups ?? [rest])].join(" ");
};

/** Keep the proposed civil times and both offsets when a meeting crosses a clock change. */
function eventLine({ title, start, end }: Of<"event">) {
  const offset = (at: string) =>
    at.endsWith("Z") ? "UTC" : `UTC${at.slice(-6)}`;
  const day = (at: string) =>
    Temporal.PlainDate.from(at.slice(0, 10)).toLocaleString("en-GB", {
      dateStyle: "medium",
    });
  const time = (at: string) => at.slice(11, 16);
  const startZone = offset(start) === offset(end) ? "" : ` ${offset(start)}`;
  const endDay = day(start) === day(end) ? "" : `${day(end)} `;
  return `${title} · Busy ${day(start)}, ${time(start)}${startZone} to ${endDay}${time(end)} ${offset(end)}`;
}

/** Each kind: `about`, its one line in the card's rules; `line`, Life's plain words of one; `page`, what `fetch("ask/<kind>")` says. */
const KINDS: {
  [K in Kind]: { about: string; line: (n: Of<K>) => string; page: string };
} = {
  access: {
    about: "Mac steps to grant",
    line: (n) => accessLineOf(n.steps),
    page: briefText("ask-access-page.v4", [], { owner: "{{owner}}" }),
  },
  account: {
    about: "a bank account",
    line: (n) =>
      `${[n.bank, n.number].filter(Boolean).join(" ")}${typeof n.holder === "string" && n.holder !== "" ? `, ${n.holder}` : ""}${typeof n.bic === "string" && n.bic !== "" ? ` (BIC ${n.bic})` : ""}`,
    page: briefText("ask-account-page.v2", [], { owner: "{{owner}}" }),
  },
  purchase: {
    about: "a shop checkout",
    line: (n) =>
      [n.item, n.variant, n.quantity, n.checkout?.seller, n.total]
        .filter(Boolean)
        .join(" · "),
    page: 'Only a full-power worker in a signed-out shopping browser. Give kind "purchase", browser (session id), row (reference of the single item row), item, optional variant and quantity as shown, total (exact visible words), amount (positive minor units), currency (ISO), button (Pay reference). Life reads checkout. One pays:true option, label "Pay", onSilence:null. Never enter payment details or approve for the owner. For an uncertain attempt ask how it ended with two options, each with purchaseReport:{attempt:browser,outcome:"paid" or "notPaid"}, labelled "I paid" and "Didn\'t pay" respectively. Never retry a payment.',
  },
  admin: {
    about: "a sudo command",
    line: (n: Of<"admin">): string =>
      [
        `As administrator: ${commandLineOf(n.command)}`,
        ...(n.uses ?? []).map(
          (u) => `Also uses ${u.path}. Other programs can change it.`
        ),
        `The agent says it affects: ${n.affects}`,
      ].join("\n"),
    page: briefText("ask-admin-page.v1", [], { owner: "{{owner}}" }),
  },
  amount: {
    about: "(value, currency)",
    line: (n) => amountWordsOf(n.value, n.currency),
    page: '`{kind: "amount", value, currency, payer?}`: `value` a positive number, `currency` its ISO code (`THB`, `EUR`); `payer` only when he pays as a project or organization of his directory (its `project:` or `person:` ref). He copies the plain number. Life adds the app he pays with in that currency, as that payer, when his settings name one. With `doneSeenBy: "payment"`, Life looks for a payment of exactly this amount in this currency to the payee (`fetch("ask/payment")`). Example: `{"kind":"amount","value":4500,"currency":"THB"}`.',
  },
  app: {
    about: "(name, link)",
    line: (n) => `In ${n.name}`,
    page: '`{kind: "app", name, url?}`: a step he does in another app (a bank app, a booking app). `name` as the app is called; `url` an `https` link into it (a universal link or its store page), opened by his own tap (his phone shows its host), never a custom scheme. Never guess a link. Example: `{"kind":"app","name":"Grab","url":"https://grab.example.com/open"}`.',
  },
  browser: {
    about: "a browser page",
    line: (n: Of<"browser">): string =>
      n.mode === "captcha" ? `CAPTCHA on ${n.site}` : `Page on ${n.site}`,
    page: briefText("ask-browser-page.v1", [], {
      minutes: String(BROWSER_TURN_MINUTES),
      owner: "{{owner}}",
    }),
  },
  call: {
    about: "(name, number)",
    line: (n) => `Call ${n.name}, ${numberWordsOf(n.number)}`,
    page: '`{kind: "call", name, number, source, role?, ref?}`: a phone call only he can make, when writing or acting for him can\'t settle it. `number` as found, never guessed, in full international form: `+`, its country code, then digits only (a local, short, emergency or service number is refused). `source` where it was found, in a few words he knows, and `ref` the message, file or observation holding it, when there is one. `name` who answers; `role` what they are. His phone shows them beside one button that calls; the tap tells Life nothing, so give an option "I called", with `ends: "step"` only when the card\'s `subject` is an open step (refused elsewhere; `fetch("ask/options")`), and say in `context` why now and what to settle on the call. Example: `{"kind":"call","name":"Kit Rowan","role":"Notary","number":"+33199001234","source":"Kit\'s mail of 20 Nov"}`.',
  },
  event: {
    about: "(title, times)",
    line: eventLine,
    page: '`{kind: "event", title, start, end, reminders, place?}`: a busy event he may add to his calendar. Never substitute it for a reminder without his choice. `start` and `end` RFC 3339 with an offset, `end` after `start`, ahead; `reminders` 1 to 3 popup times in minutes before the start (`[0]` at the start, `[30, 1440]` earlier); `place` where, as written somewhere. With one option marked `adds: true` ("Add to calendar"), his pick of it alone makes Life write this one event, with those reminders, into his calendar, once: never guests, never a mail; an event he deletes is never written again; the answer carries `added` (the event\'s id, or the error). The card is the ask: an agent\'s event is never one Life is sure of, so Life never adds it unasked (what Life itself reads as agreed reaches his calendar as an appointment). Give no `adds` option without this need, nor this need without it. Example: `{"kind":"event","title":"Dive course, day 1","start":"2026-12-01T08:00:00+07:00","end":"2026-12-01T12:00:00+07:00","reminders":[60,1440],"place":"Blue Reef Diving, Chalong"}`.',
  },
  link: {
    about: "(url, vendor)",
    line: (n) =>
      `${typeof n.vendor === "string" && n.vendor !== "" ? `${n.vendor}: ` : ""}${new URL(n.url).host}`,
    page: '`{kind: "link", url, vendor?}`: a page he opens by his own tap (a checkout, a login, a form), `https` or `http` only; `vendor` who runs it. His phone shows the page\'s host in full and never opens it by itself. Example: `{"kind":"link","url":"https://pay.example.com/i/123","vendor":"Fibrenet"}`.',
  },
  place: {
    about: "(name, links)",
    line: (n) =>
      typeof n.address === "string" && n.address !== ""
        ? `${n.name}, ${n.address}`
        : n.name,
    page: '`{kind: "place", name, address?, googleMapsUrl?, appleMapsUrl?, boltUrl?}`: where he goes to do the step. `name` as the place is known; `address` only as written somewhere; the links `https` only, each opened by his own tap: Google Maps, Apple Maps, and a Bolt ride there. Never guess one. Example: `{"kind":"place","name":"Chatuchak vehicle office","googleMapsUrl":"https://www.google.com/maps/search/?api=1&query=Chatuchak%20vehicle%20office"}`.',
  },
  signin: {
    about: "sign-in (url)",
    line: (n: Of<"signin">): string =>
      `Sign in${n.interactive === true ? " to act on" : " to"} ${new URL(n.url).host}${typeof n.account === "string" && n.account !== "" ? ` as ${n.account}` : ""}`,
    page: briefText("ask-sign-in-page.v3", [], { owner: "{{owner}}" }),
  },
  qr: {
    about: "QR (source)",
    line: (n) =>
      `QR code from ${n.source}${typeof n.payload === "string" && n.payload !== "" ? `: ${n.payload}` : ""}`,
    page: briefText("ask-qr-page.v3", [], { owner: "{{owner}}" }),
  },
  text: {
    about: "reference or code",
    line: (n) =>
      typeof n.label === "string" && n.label !== ""
        ? `${n.label}: ${n.text}`
        : n.text,
    page: '`{kind: "text", text, label?, copy?}`: a fact or message he needs in hand: a payment reference, an invoice number, a code, or text to paste. `label` names it ("Reference"); it carries a copy button by default (`copy: false` only to hide it). Example: `{"kind":"text","label":"Reference","text":"INV-2041"}`.',
  },
};

/** Life's plain words of a need: what a phone that doesn't know its kind draws. */
export const needLineOf = (n: RequestNeed): string => {
  switch (n.kind) {
    case "access":
      return KINDS.access.line(n);
    case "account":
      return KINDS.account.line(n);
    case "admin":
      return KINDS.admin.line(n);
    case "amount":
      return KINDS.amount.line(n);
    case "app":
      return KINDS.app.line(n);
    case "browser":
      return KINDS.browser.line(n);
    case "call":
      return KINDS.call.line(n);
    case "event":
      return KINDS.event.line(n);
    case "link":
      return KINDS.link.line(n);
    case "place":
      return KINDS.place.line(n);
    case "purchase":
      return KINDS.purchase.line(n);
    case "qr":
      return KINDS.qr.line(n);
    case "signin":
      return KINDS.signin.line(n);
    case "text":
      return KINDS.text.line(n);
    default: {
      const unreachable: never = n;
      return unreachable;
    }
  }
};

/** The app he pays a card's `amount` with (`payWith`): the entry of its currency for its payer, else the one for no payer; none when the card names an app. */
const payWithNeedOf = (needs: readonly RequestNeed[], payWith: PayWith) => {
  const amount = amountOf(needs);
  if (!amount || needs.some((n) => n.kind === "app")) {
    return [];
  }
  const inCurrency = payWith.filter((p) => p.currency === amount.currency);
  const entry =
    inCurrency.find((p) => p.payer === amount.payer) ??
    inCurrency.find((p) => p.payer === undefined);
  return entry ? [{ kind: "app" as const, ...entry.app }] : [];
};

/** The calendar an event goes to, as its line ends: a primary calendar by its account, null when none is chosen. */
const eventTargetWordsOf = (
  target: { account: string; calendar: string } | null
) => {
  if (!target) {
    return " · No calendar chosen";
  }
  const { account, calendar } = target;
  return ` · Calendar: ${calendar === "primary" ? account : `${calendar} (${account})`}`;
};

/**
 * The needs as a card shows them: each with its `line`, in the agent's order, and on a payment card the app he pays with
 * (`payWith`, worked out when read, never stored); an access need's steps with their status, from the Mac's statuses
 * `access` (`readAccessStatuses`); an event's line names its calendar when `eventTarget` is given (null: none chosen).
 */
export const needsShownOf = (
  needs: readonly RequestNeed[] = [],
  access: AccessStatuses = { statuses: {} },
  payWith: PayWith = [],
  computer = hostname().replace(/\.local$/u, ""),
  eventTarget?: { account: string; calendar: string } | null
) => {
  const amount = amountOf(needs);
  return [...needs, ...payWithNeedOf(needs, payWith)].map((n) => {
    if (n.kind === "access") {
      const steps = accessStepsOf(n.steps, access);
      return { ...n, line: accessLineOf(steps), steps };
    }
    const line = needLineOf(n);
    if (n.kind === "qr") {
      return { ...n, line, ...qrAsksOf(n, amount) };
    }
    // The command as Life writes it, quoted, and the computer it runs on: his app draws both as sent.
    if (n.kind === "admin") {
      return { ...n, commandLine: commandLineOf(n.command), computer, line };
    }
    if (n.kind === "event" && eventTarget !== undefined) {
      return {
        ...n,
        line: line + eventTargetWordsOf(eventTarget),
        ...(eventTarget === null ? { missingCalendar: true } : {}),
      };
    }
    return { ...n, line };
  });
};

/** An amount in a bank's currency is exact to the cent: half a cent either side. */
export const HALF_CENT = 0.005;

/**
 * What a PromptPay code asks, worked out when read: `asks` its amount in Life's words, and `asksOther` when the card's
 * `amount` is another (past half a cent, or in another currency); nothing for a code that asks no amount.
 */
const qrAsksOf = (
  n: Of<"qr">,
  amount?: Of<"amount">
): { asks?: string; asksOther?: true } => {
  const baht =
    typeof n.payload === "string" && n.payload !== ""
      ? promptPayBahtOf(n.payload)
      : undefined;
  if (baht === undefined) {
    return {};
  }
  const isOther =
    amount &&
    (amount.currency !== "THB" || Math.abs(amount.value - baht) >= HALF_CENT);
  return {
    asks: amountWordsOf(baht, "THB"),
    ...(isOther === true && { asksOther: true }),
  };
};

/** The first `qr` need carrying a non-empty `payload` (the code his phone draws). */
export const drawnQrOf = <N extends RequestNeed>(
  needs: readonly N[] = []
): Extract<N, { kind: "qr" }> | undefined =>
  needs.find(
    (n): n is Extract<N, { kind: "qr" }> =>
      n.kind === "qr" && typeof n.payload === "string" && n.payload !== ""
  );

/** Whether the code his phone draws (the first `qr` with its `payload`) asks another amount than the card's: Life then looks for no payment. */
export const isQrAskingOtherOf = (needs: readonly RequestNeed[] = []) => {
  const qr = drawnQrOf(needs);
  return qr ? qrAsksOf(qr, amountOf(needs)).asksOther === true : false;
};

const isNeedKind = (name: string): name is Kind => Object.hasOwn(KINDS, name);

/** Every kind's name. */
export const NEED_KINDS: Kind[] = Object.keys(KINDS).filter(isNeedKind);

/** The kinds in the card's rules, one line each. */
export const NEED_KINDS_LINE = NEED_KINDS.map(
  (k) => `\`${k}\` ${KINDS[k].about}`
).join(", ");

/** A kind's page (`fetch("ask/<kind>")`), or undefined for a name that is no kind. */
export const needPageOf = (name: string) =>
  isNeedKind(name) ? KINDS[name].page : undefined;

/** Titles before a name: they say nothing of who it is. Thai ones as `nameKey` leaves them ("น.ส." is `น ส`). */
const TITLES = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "the",
  "นาย",
  "นาง",
  "นางสาว",
  "น",
  "ส",
]);
/** A Thai title written into the name's first word ("นายกิตติบูรณ์"), longest first. */
const GLUED_TITLE = /^(?:นางสาว|นาย|นาง)(?=\p{L})/u;
/** A company's form at a name's end, as `nameKey` words ("Co., Ltd." is `co ltd`): dropped; a bare "Co" may be a surname. */
const COMPANY_FORMS = [
  "co ltd",
  "company limited",
  "limited",
  "ltd",
  "inc",
  "plc",
];

/** A name's words as names are compared (`nameKey`), less its leading titles and its company form; initials kept. */
const nameWordsOf = (name: string) => {
  const key = nameKey(name).trim();
  const form = COMPANY_FORMS.find((f) => key === f || key.endsWith(` ${f}`));
  const words = (
    typeof form === "string" && form !== "" ? key.slice(0, -form.length) : key
  )
    .split(" ")
    .filter(Boolean);
  const from = words.findIndex((w) => !TITLES.has(w));
  return from === -1
    ? []
    : words
        .slice(from)
        .map((w, i) => (i === 0 ? w.replace(GLUED_TITLE, "") : w));
};

/** The payee's names, each as its words: the account's `holder` and `holderLocalScript`, else the link's `vendor`, as the bank shows them. */
export const payeeNamesOf = (needs: readonly RequestNeed[] = []) => {
  const account = accountNeedOf(needs);
  const names = account
    ? [account.holder, account.holderLocalScript]
    : [needs.find((n): n is Of<"link"> => n.kind === "link")?.vendor];
  return names.map((n) => nameWordsOf(n ?? "")).filter((w) => w.length > 0);
};

/** A bank cuts a long name at its line's end: its last word may be the start of the payee's ("INGK" for "Ingkhawat"), 3 letters at least. */
const CUT_AT_LEAST = 3;

/**
 * Whether a bank's name of the payee holds one of the payee's `names`: each of its words a whole word of it, in any
 * order, a word asked twice there twice ("MS. LEE, ANN" for "Ann Lee"; "LI LI", never "BO LI", for "Li Li"); the bank
 * line's last word may be cut short beside a whole one ("PEERAWAT INGK" for "Peerawat Ingkhawat").
 */
export const isToPayee = (
  name: string,
  names: readonly (readonly string[])[]
) =>
  names.some((words) => {
    const said = nameWordsOf(name);
    const last = said.length - 1;
    // Only beside a whole word: a one-word payee is never seen by a cut ("APP" is no "Apple").
    const isCutOf = (s: string, w: string) =>
      words.length > 1 && s.length >= CUT_AT_LEAST && w.startsWith(s);
    return (
      words.length > 0 &&
      words.every((w) => {
        let i = said.indexOf(w);
        if (i < 0 && isCutOf(said[last] ?? "", w)) {
          i = last;
        }
        if (i < 0) {
          return false;
        }
        said[i] = "";
        return true;
      })
    );
  });

/** The refs a card's needs name (a QR's message, where a call's number was found): each must open, like its `context`'s links. */
export const needRefsOf = (needs: readonly RequestNeed[] = []) =>
  needs.flatMap((n) =>
    (n.kind === "qr" || n.kind === "call") &&
    typeof n.ref === "string" &&
    n.ref !== ""
      ? [n.ref]
      : []
  );

const findNeed = <K extends Kind, N extends RequestNeed>(
  needs: readonly N[],
  kind: K
): Extract<N, { kind: K }> | undefined =>
  needs.find((n): n is Extract<N, { kind: K }> => n.kind === kind);

/** The card's one `account` need, if it has one. */
export const accountNeedOf = <N extends RequestNeed>(
  needs: readonly N[] = []
) => findNeed(needs, "account");
/** The card's one `admin` need, if it has one. */
export const adminNeedOf = (needs: readonly RequestNeed[] = []) =>
  findNeed(needs, "admin");
/** The card's one `signin` need, if it has one. */
export const signInNeedOf = (needs: readonly RequestNeed[] = []) =>
  findNeed(needs, "signin");
/** The card's one `browser` need, if it has one. */
export const browserNeedOf = (needs: readonly RequestNeed[] = []) =>
  findNeed(needs, "browser");
/** The event a card's `adds` option writes: its one `event` need. */
export const eventOf = (needs: readonly RequestNeed[] = []) =>
  findNeed(needs, "event");
/** The steps an access card's look ticks: its one `access` need. */
export const accessOf = (needs: readonly RequestNeed[] = []) =>
  findNeed(needs, "access");
/** The amount a card's payment is looked for by: its one `amount` need. */
export const amountOf = <N extends RequestNeed>(needs: readonly N[] = []) =>
  findNeed(needs, "amount");

/** Whether `card` is a payment card: explicit `doneSeenBy: "payment"` or carries an `amount`, `account`, or `qr` need. */
export const isPaymentCard = (card: {
  doneSeenBy?: string | null;
  needs?: readonly RequestNeed[];
}): boolean =>
  card.doneSeenBy === "payment" ||
  card.needs?.some(
    (n) => n.kind === "amount" || n.kind === "account" || n.kind === "qr"
  ) === true;

/** A currency's symbol, as an amount is written. */
const SYMBOLS: Record<string, string> = {
  $: "USD",
  "£": "GBP",
  "฿": "THB",
  "€": "EUR",
};
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
/** A number then a currency (an ISO code or its symbol), or a symbol then a number: "88 EUR", "€132", "1 250,50 €". */
const NUMBER = String.raw`\d{1,3}(?:[.,\u00a0 ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const AMOUNT = new RegExp(
  String.raw`([$£฿€])\s?(${NUMBER})|(?<![\d.,])(${NUMBER})\s?([$£฿€]|\b[A-Z]{3}\b)`,
  "g"
);

const SPACES = /[\s\u00A0]/g;
const GROUPS = /[.,]/g;
const DECIMALS = /[.,](\d{1,2})$/;

/** A written number: the last `.` or `,` followed by one or two digits is the decimal point; the rest group thousands. */
const numberOf = (written: string) => {
  const digits = written.replace(SPACES, "");
  const point = DECIMALS.exec(digits);
  return Number(
    point
      ? `${digits.slice(0, point.index).replace(GROUPS, "")}.${point[1]}`
      : digits.replace(GROUPS, "")
  );
};

/** The one amount a text names with its currency (`88 EUR`, `€132`), as an `amount` need; two different ones, or none, give none. */
export function parseAmount(text: string): Of<"amount"> | undefined {
  const found = new Map<string, Of<"amount">>();
  for (const m of text.matchAll(AMOUNT)) {
    const written = m[2] ?? m[3] ?? "";
    const mark = m[1] ?? m[4] ?? "";
    const currency = SYMBOLS[mark] ?? mark;
    const value = numberOf(written);
    if (CURRENCIES.has(currency) && value > 0) {
      found.set(`${value} ${currency}`, { currency, kind: "amount", value });
    }
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

export {
  HOW_ASKED,
  isListedRequest,
  requestCountsOf,
  waitingCountOf,
} from "./what-waits";
export type { ReviewFileInput, StoredReviewFile } from "./review-files";
export {
  ASK_FILES_DIR,
  askFilePathOf,
  isAskFileId,
  isReviewFileIntact,
  readImageType,
  readReviewFileType,
  reviewFileNameOf,
} from "./review-files";

export { Purchase } from "./purchase";
