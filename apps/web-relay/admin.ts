import { createHmac, timingSafeEqual } from "node:crypto";

import type { Dns } from "./dns";
import { CAA_NONE } from "./dns";
import { DOMAIN } from "./names";
import type { Store } from "./store";

// The relay operator's kill switch (owner's ruling on #3019: sign-ups are invite only, so every new name is mailed to
// him at once with a one-click way to take it off). A link carries a token signed with RELAY_ADMIN_SECRET; opening it
// (GET) only shows buttons, so a mail client's link preview changes nothing; pressing one (POST) acts.

const KILL_PATH = "/_admin/kill";
/** A kill link holds 30 days. */
const TOKEN_MS = 2_592_000_000;
const ALERT_WAIT_MS = 5000;
const TOKEN_PARTS = 4;
const MAC_SHOWN = 12;
const FORBIDDEN = 403;
const DNS_FAILED = 502;
// The kill path is public: its form (a token and a button) is read up to this, never buffered whole.
const MAX_FORM_BYTES = 4096;
const TOO_LARGE = 413;

/** Behind Fly's TLS on 8443 (`fly.toml`), so 80 and 443 stay raw and nothing here meets a name or an ACME path. */
const ADMIN_PORT = 8080;

interface NewName {
  at: Date;
  /** The week's cap; `count` is the week's new names, this one counted. */
  cap: number;
  count: number;
  macId: string;
  name: string;
}

interface AdminDeps {
  /** Closes every connection the relay holds to that Mac, so its open tunnels end now. */
  closeMac: (macId: string) => void;
  dns: Dns;
  now?: () => Date;
  secret: string;
  store: Store;
}

type Kind = "kill" | "resume";
const ACTIONS: Record<Kind, string[]> = {
  kill: ["revoke", "revoke-pause"],
  resume: ["resume"],
};
const isKind = (kind: string): kind is Kind => Object.hasOwn(ACTIONS, kind);

interface Claim {
  kind: Kind;
  name: string;
}

const signatureOf = (secret: string, payload: string): string =>
  createHmac("sha256", secret).update(payload).digest("base64url");

const say = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const mailOf = (
  { at, cap, count, macId, name }: NewName,
  link: string
): { html: string; subject: string; text: string } => {
  const address = `${name}.${DOMAIN}`;
  const facts = [
    `Address: ${address}`,
    `When: ${at.toISOString()}`,
    `This week: ${count}/${cap}`,
    `Mac key: ${Array.from(macId).slice(0, MAC_SHOWN).join("")}…`,
  ];
  return {
    html: `<h1 style="color:#c00">🚨 New address: ${address}</h1><p>${facts.join("<br>")}</p><p>Didn't invite this? <a href="${link}" style="display:inline-block;background:#c00;color:#fff;font-size:22px;font-weight:bold;padding:16px 28px;border-radius:8px;text-decoration:none">KILL SWITCH: revoke ${address}</a></p><p>The link opens a page with two buttons: revoke this address, or revoke it and pause all new sign-ups. Good for 30 days.</p>`,
    subject: `🚨 [LIFE RELAY] New subdomain registered: ${address} (${count}/${cap} this week)`,
    text: `${facts.join("\n")}\n\nDidn't invite this? Kill switch (revoke, or revoke and pause all sign-ups):\n${link}\n`,
  };
};

const pageOf = (title: string, body: string, status = 200): Response =>
  new Response(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:18px system-ui;max-width:32em;margin:2em auto;padding:0 1em"><h1>${title}</h1>${body}</body>`,
    { headers: { "content-type": "text/html; charset=utf-8" }, status }
  );

const buttonOf = (token: string, action: string, label: string): string =>
  `<form method="post" action="${KILL_PATH}"><input type="hidden" name="token" value="${token}"><input type="hidden" name="action" value="${action}"><button style="width:100%;font-size:22px;font-weight:bold;padding:18px;margin:8px 0;border:0;border-radius:10px;background:${action === "resume" ? "#262" : "#c00"};color:#fff">${label}</button></form>`;

const forbidden = (): Response =>
  new Response("forbidden", { status: FORBIDDEN });

/** A token's buttons, changing nothing. */
const buttonsOf = (claim: Claim, token: string): Response => {
  const address = `${claim.name}.${DOMAIN}`;
  return claim.kind === "kill"
    ? pageOf(
        `Kill switch: ${address}`,
        `<p>Revoking either name disables both names and the connected domain for this installation.</p>${buttonOf(
          token,
          "revoke",
          `Revoke ${address}`
        )}${buttonOf(
          token,
          "revoke-pause",
          `Revoke ${address} + PAUSE all new sign-ups`
        )}`
      )
    : pageOf("Resume sign-ups", buttonOf(token, "resume", "Resume sign-ups"));
};

/** A token for `kind` on `name` (empty for resume), good for 30 days from `now`. */
const tokenOf = (
  secret: string,
  kind: Kind,
  name: string,
  now: Date
): string => {
  const payload = `${kind}.${name}.${now.getTime() + TOKEN_MS}`;
  return `${payload}.${signatureOf(secret, payload)}`;
};

/** What `token` allows, or undefined when it is missing, tampered with or expired. */
const claimOf = (
  secret: string,
  token: string,
  now: Date
): Claim | undefined => {
  const parts = token.split(".");
  const [kind = "", name = "", expires = "", signature = ""] = parts;
  const expected = Buffer.from(
    signatureOf(secret, `${kind}.${name}.${expires}`)
  );
  const given = Buffer.from(signature);
  const isSigned =
    parts.length === TOKEN_PARTS &&
    given.length === expected.length &&
    timingSafeEqual(given, expected);
  return isSigned && isKind(kind) && Number(expires) > now.getTime()
    ? { kind, name }
    : undefined;
};

/** A name taken off the web for good: its route goes, and its CAA record lets no certificate authority issue for it. */
const retireName = async (
  store: Store,
  dns: Dns,
  name: string
): Promise<void> => {
  await Promise.all(
    store.retire(name).map((label) => dns.setNameRecords(label, CAA_NONE))
  );
};

/**
 * The loud mail on each new name, or nothing (said once) when its settings are missing. Never throws and gives up after
 * 5 seconds, so a Resend outage never holds up or fails a sign-up.
 */
const newNameAlertOf = (
  env: (key: string) => string | undefined,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch
): ((name: NewName) => Promise<void>) => {
  const key = env("RELAY_ALERT_RESEND_KEY") ?? env("RESEND_API_KEY") ?? "";
  const from = env("RELAY_ALERT_EMAIL_FROM") ?? "";
  const to = env("RELAY_ALERT_EMAIL_TO") ?? "";
  const secret = env("RELAY_ADMIN_SECRET") ?? "";
  const origin = env("RELAY_PUBLIC_ORIGIN") ?? "";
  if ([key, from, to, secret, origin].includes("")) {
    say(
      "new-name alerts off: set RELAY_ALERT_RESEND_KEY, RELAY_ALERT_EMAIL_FROM, RELAY_ALERT_EMAIL_TO, RELAY_ADMIN_SECRET and RELAY_PUBLIC_ORIGIN"
    );
    return (): Promise<void> => Promise.resolve();
  }
  return async (added: NewName): Promise<void> => {
    const link = `${origin}${KILL_PATH}?token=${tokenOf(secret, "kill", added.name, added.at)}`;
    try {
      // Privacy: the relay's operator alone gets this, from the relay on Fly (never a Mac): the new address, when, the
      // week's count and the first 12 characters of the Mac's iroh id, sent to Resend (api.resend.com). Off with
      // RELAY_ALERT_RESEND_KEY unset.
      const res = await send("https://api.resend.com/emails", {
        body: JSON.stringify({ from, ...mailOf(added, link), to: [to] }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          "idempotency-key": `relay-new-name-${added.name}`,
        },
        method: "POST",
        signal: AbortSignal.timeout(ALERT_WAIT_MS),
      });
      if (!res.ok) {
        say(`new-name alert for ${added.name}: Resend ${res.status}`);
      }
    } catch (error) {
      say(`new-name alert for ${added.name}: ${String(error)}`);
    }
  };
};

/** Retires the name (pausing sign-ups first, the half that stops more) and closes its Mac; whether its DNS changed too. */
const isRevokedWhole = async (
  { closeMac, dns, store }: AdminDeps,
  name: string,
  isPausing: boolean
): Promise<boolean> => {
  const row = store.byName(name);
  if (isPausing) {
    store.setSignupsPaused(true);
  }
  const isDnsDone = await retireName(store, dns, name).then(
    (): boolean => true,
    (): boolean => false
  );
  closeMac(row?.mac_id ?? "");
  return isDnsDone;
};

/** The pressed button's act. */
const actOf = async (
  deps: AdminDeps,
  claim: Claim,
  action: string,
  now: Date
): Promise<Response> => {
  if (action === "resume") {
    deps.store.setSignupsPaused(false);
    return pageOf("Sign-ups resumed", "<p>New Macs can sign up again.</p>");
  }
  if (!deps.store.byName(claim.name)) {
    return forbidden();
  }
  const address = `${claim.name}.${DOMAIN}`;
  const isPausing = action === "revoke-pause";
  const paused = isPausing
    ? `<p><b>All new sign-ups are paused</b>, across restarts.</p>${buttonOf(tokenOf(deps.secret, "resume", "", now), "resume", "Resume sign-ups")}`
    : "";
  return (await isRevokedWhole(deps, claim.name, isPausing))
    ? pageOf(
        `Revoked ${address}`,
        `<p>Its route is gone, its open connections closed, and no certificate can be issued for it. The name is never given out again.</p>${paused}`
      )
    : pageOf(
        `${address} is off the relay`,
        `<p>But its DNS record could not be changed: go back and press again.</p>${paused}`,
        DNS_FAILED
      );
};

/** A POST's form, read up to MAX_FORM_BYTES; undefined past it, the rest never read. */
const formOf = async (req: Request): Promise<URLSearchParams | undefined> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const body = req.body ?? [];
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_FORM_BYTES) {
      return undefined;
    }
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString());
};

/** A POST: the token and the button pressed, from its form. */
const pressOf = async (
  deps: AdminDeps,
  req: Request,
  now: Date
): Promise<Response> => {
  const form = await formOf(req);
  if (!form) {
    return new Response("too large", { status: TOO_LARGE });
  }
  const token = form.get("token");
  const action = form.get("action");
  const claim = token === null ? undefined : claimOf(deps.secret, token, now);
  return claim && action !== null && ACTIONS[claim.kind].includes(action)
    ? await actOf(deps, claim, action, now)
    : forbidden();
};

/** `GET` shows a token's buttons and changes nothing; `POST` does the one pressed. Any bad token is a bare 403. */
const adminHandler =
  (deps: AdminDeps): ((req: Request) => Promise<Response>) =>
  async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const now = deps.now?.() ?? new Date();
    if (url.pathname !== KILL_PATH) {
      return new Response("not found", { status: 404 });
    }
    if (req.method === "POST") {
      return await pressOf(deps, req, now);
    }
    const token = url.searchParams.get("token") ?? "";
    const claim = claimOf(deps.secret, token, now);
    return req.method === "GET" && claim
      ? buttonsOf(claim, token)
      : forbidden();
  };

export type { AdminDeps, NewName };
export {
  ADMIN_PORT,
  adminHandler,
  claimOf,
  newNameAlertOf,
  retireName,
  tokenOf,
};
