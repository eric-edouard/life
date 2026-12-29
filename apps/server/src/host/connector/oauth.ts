import { createHmac, randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";

import { Hono } from "hono";
import type { JWK } from "jose";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  importJWK,
  SignJWT,
} from "jose";
import { z } from "zod";

import dmSans from "../../../../../assets/fonts/DMSans.ttf" with { type: "file" };
import { clock, MIN } from "../../core/clock";
import { digest, sha256Hasher } from "../../core/hash";
import { same } from "../../core/secret";
import { readAssistantPowers } from "./assistant-powers";
import { HEADERS, TOKENS, text } from "./connector-http";
import type { Stored } from "./oauth-store";
import {
  deletePendingOAuthClient,
  endpointOwners,
  hasSingleKind,
  isPhoneClient,
  isSatelliteClient,
  kindCountOf,
  matchesGrant,
  MAX_PENDING_CLIENTS,
  PAIRING_TRIES,
  PENDING_OAUTH_PATH,
  REFRESH_MS,
  readOAuthState as read,
  readPendingOAuthClients,
  savePendingOAuthClient,
  updateOAuthState as update,
  withoutClients,
  withOAuthState as withState,
} from "./oauth-store";

export const SCOPE = "life:read";

// Life's sign-in for one owner, the only issuer of its tokens: the endpoints ChatGPT and Claude look for, under
// `<origin>/auth`. An app is approved by a pairing code Life shows (Life's menu, "Pair an app"):
// whoever holds the Mac approves. PKCE is required, an authorization code serves once, a refresh token is replaced each
// time it is used (phones may recover the same successor until they use it), and every token is for this one resource and owner.
// The state also holds the endpoint ids of the phones that proved a pairing code on the Mac link (`provePairing`): those
// ids alone are piped. A separate QR-only phoneProof, never the displayed six-character code, authorizes new phone
// clients and endpoint proofs. isPhoneClient also preserves existing endpoint-bound phones without re-pairing.

/** The one subject the issuer signs for. */
const SUB = "owner";

const ACCESS_S = 3600;
const CODE_MS = MIN;
const PAIRING_MS = 5 * MIN;
/** How many endpoint ids one proof may bind: the phone's processes, and a few to spare. */
const BOUND_PHONE_IDS = 4;
/** How long a used refresh token still works, once more: for an app that missed the answer. */
const GRACE_MS = MIN;
/** How many registered apps may wait for their pairing at once. */
const PENDING = MAX_PENDING_CLIENTS;
/** Where a client may be sent back: ChatGPT's and Claude's callbacks, and a desktop app's loopback. */
const REDIRECTS = [
  /^https:\/\/chatgpt\.com\/connector_platform_oauth_redirect$/,
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/,
  /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w/-]*$/,
];
/** Who may name itself by a client ID metadata document: ChatGPT and Claude. */
const DOCUMENT_HOSTS = new Set(["chatgpt.com", "claude.ai", "claude.com"]);

const hash = (s: string) => digest("sha256", s, 64);
function hasProof(
  p: NonNullable<Stored["pairing"]>,
  kind: "phoneProofHash" | "macAppProofHash" | "satelliteProofHash",
  proof?: string
) {
  const expected = p[kind];
  return (
    expected !== undefined &&
    proof !== undefined &&
    proof !== "" &&
    kindCountOf(
      p.agent,
      p.phoneProofHash,
      p.macAppProofHash,
      p.satelliteProofHash
    ) === 1 &&
    same(hash(proof), expected)
  );
}
const allowed = (uri: string) => REDIRECTS.some((r) => r.test(uri));
const LOOPBACK_PORT = /^(http:\/\/(?:localhost|127\.0\.0\.1)):\d+\//;
/** Whether an app may be sent back to `uri`: one of its addresses, or a loopback one it named without a port, on any port (RFC 8252 7.3: a desktop app, like Claude Code, picks its port at sign-in). */
const returnsTo = (redirects: string[], uri: string) =>
  redirects.includes(uri) ||
  redirects.includes(uri.replace(LOOPBACK_PORT, "$1/"));

/** What a pairing code is made of: no 0/O or 1/I to misread. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * A new pairing code (6 letters and digits, 5 minutes, a few tries), for the owner to type on the approval page. Paired
 * with an agent's name, the app's tokens carry it (the `agent` claim). A --link QR also holds a separate phone proof;
 * its hash is kept here. The displayed code alone approves an ordinary app, never new phone authority.
 */
export function pair(
  agent?: string,
  now = clock().getTime(),
  phoneProof?: string,
  satelliteProof?: string,
  macAppProof?: string
) {
  if (!hasSingleKind(agent, phoneProof, satelliteProof, macAppProof))
    throw new Error("pairing kinds cannot be combined");
  const code = Array.from(
    { length: 6 },
    () => ALPHABET[randomInt(ALPHABET.length)]
  ).join("");
  update((s) => ({
    ...s,
    pairing: {
      agent,
      expires: now + PAIRING_MS,
      hash: hash(code),
      id: randomBytes(24).toString("base64url"),
      phoneProofHash: phoneProof !== undefined ? hash(phoneProof) : undefined,
      satelliteProofHash:
        satelliteProof !== undefined ? hash(satelliteProof) : undefined,
      macAppProofHash:
        macAppProof !== undefined ? hash(macAppProof) : undefined,
      tries: 0,
    },
  }));
  return code;
}

/** Internal only. The shared voice device token cannot be revoked with this app. */
export function mintMacAppLink(
  life: string,
  { mac, relay }: import("./connector-http").MacLinkAddress
) {
  const macAppProof = randomBytes(32).toString("base64url");
  const code = pair(undefined, undefined, undefined, undefined, macAppProof);
  return `life://pair?${new URLSearchParams({
    code,
    life,
    mac,
    relay,
    macAppProof,
  })}`;
}

function conflicts(s: Stored, ids: string[], mac: boolean) {
  return ids.some((id) =>
    mac
      ? s.phoneIds?.includes(id) === true
      : Object.values(s.clients).some((c) => c.macAppIds?.includes(id) === true)
  );
}

/**
 * Mints a fresh ordinary-app pairing code (6 letters and digits, 5 minutes, one use, never phone authority) with its
 * expiry instant, for the owner's phone (`mint_pairing_code`).
 */
export const mintPairingCode = (
  now: number = clock().getTime()
): { code: string; expiresAt: string } => {
  const code = pair(undefined, now);
  return { code, expiresAt: new Date(now + PAIRING_MS).toISOString() };
};

/**
 * Checks `code` against `s.pairing`: returns `pairing` when live and matching, or `next` with `tries` incremented on a
 * wrong code (empty when absent, expired, or out of tries). Pure; callers run it inside `withState`.
 */
function checkPairing(s: Stored, code: string, now: number) {
  const p = s.pairing;
  if (!p || p.expires < now || p.tries >= PAIRING_TRIES) {
    return {};
  }
  if (!same(hash(code.trim().toUpperCase()), p.hash)) {
    return { next: { ...s, pairing: { ...p, tries: p.tries + 1 } } };
  }
  return { pairing: p };
}

/**
 * The pairing `code` is the live one of, or none; a right one is spent atomically, with `registered` (a client
 * registered for it) persisted, and the endpoint ids its proof bound kept on client `id`'s record: those ids make it
 * his phone (the `phone` claim) only with the QR-only proof. A typed code grants ordinary access even after a transport
 * proof; it binds no endpoint ids to that client. Endpoint ids are never synthesized.
 */
function spendPairing(
  code: string,
  now: () => number,
  id: string,
  registered?: Client,
  phoneProof?: string,
  satelliteProof?: string,
  macAppProof?: string
) {
  return withState((s) => {
    const at = now();
    const { next, pairing: p } = checkPairing(s, code, at);
    if (!p) return { next, result: undefined };
    const phone = hasProof(p, "phoneProofHash", phoneProof);
    const satellite = hasProof(p, "satelliteProofHash", satelliteProof);
    const macApp = hasProof(p, "macAppProofHash", macAppProof);
    const client = registered ?? s.clients[id];
    if (
      (phoneProof !== undefined && !phone) ||
      ((satelliteProof !== undefined || p.satelliteProofHash !== undefined) &&
        !satellite) ||
      ((macAppProof !== undefined || p.macAppProofHash !== undefined) &&
        !macApp) ||
      (!phone && isPhoneClient(s, id)) ||
      (!satellite && s.clients[id]?.satellite) ||
      (!macApp && s.clients[id]?.macApp) ||
      (!client && (phone || satellite || macApp || !URL.canParse(id)))
    )
      return { result: undefined };
    const ids = (phone ? p.phoneIds : macApp ? p.macAppIds : undefined) ?? [];
    if (conflicts(s, ids, macApp)) return { result: undefined };
    const replaced = client ? endpointOwners(s, id, ids) : new Set<string>();
    if (satellite) {
      for (const [key, c] of Object.entries(s.clients)) {
        if (c.satellite) replaced.add(key);
      }
    }
    const state = withoutClients(s, replaced);
    const pairingId = p.id ?? randomBytes(24).toString("base64url");
    state.grants = {
      ...state.grants,
      [client ? id : pairingId]: {
        ...(!client ? { client: id } : {}),
        id: pairingId,
        codeExpires: at + CODE_MS,
      },
    };
    if (client)
      state.clients[id] = {
        name: client.name,
        redirects: client.redirects,
        ...(phone
          ? { phone: true, ...(ids.length ? { phoneIds: ids } : {}) }
          : {}),
        ...(macApp ? { macApp: true, macAppIds: ids } : {}),
        ...(satellite ? { satellite: true } : {}),
      };
    if (phone && ids.length)
      state.phoneIds = [...new Set([...(state.phoneIds ?? []), ...ids])];
    return {
      next: { ...state, pairing: undefined, usedPairingExpires: p.expires },
      result: { agent: p.agent, pairingId },
    };
  });
}

/**
 * The phone's code and QR-only secret proof (`life/pair/1`, host/connector/mac-link.ts): the live pairing's rules, and the first
 * right proof binds the endpoint ids it names — `ids[0]` is the proving connection's, the rest its sibling processes
 * (the app and the notifications, each with its own key). Only a sign-in with the matching secret keeps them. The code itself
 * stays for the sign-in: the same proving id again is ok, any other phone is refused, a wrong code spends a try, and a
 * pairing made for an agent binds nothing (a phone reaches Life with its own tokens instead). At most
 * `BOUND_PHONE_IDS` distinct ids: more is refused. Never spends the code.
 */
export function provePairing(
  code: string,
  ids: string[],
  now = () => clock().getTime(),
  phoneProof?: string,
  macAppProof?: string
) {
  return withState((s) => {
    const { next, pairing: p } = checkPairing(s, code, now());
    const [prover] = ids;
    if (
      !p ||
      prover === undefined ||
      prover === "" ||
      new Set(ids).size > BOUND_PHONE_IDS
    )
      return { next, result: false };
    const mac = hasProof(p, "macAppProofHash", macAppProof);
    if (
      (mac
        ? phoneProof !== undefined
        : macAppProof !== undefined ||
          !hasProof(p, "phoneProofHash", phoneProof)) ||
      conflicts(s, ids, mac)
    )
      return { result: false };
    if (p.prover !== undefined) return { result: p.prover === prover };
    return {
      next: {
        ...s,
        pairing: {
          ...p,
          prover,
          [mac ? "macAppIds" : "phoneIds"]: [...new Set(ids)],
        },
      },
      result: true,
    };
  });
}

/** The signing key, made once and kept with the rest of Life's sign-in state; loaded once per process. */
async function loadKey() {
  const kept = read().key;
  if (kept) {
    return { key: await importJWK(kept as JWK, "EdDSA"), pub: kept };
  }
  const { privateKey } = await generateKeyPair("EdDSA", {
    extractable: true,
  });
  const kid = randomBytes(8).toString("hex");
  const priv = { ...(await exportJWK(privateKey)), alg: "EdDSA", kid };
  // Re-check under the lock: if another process created the key first, keep theirs.
  const winner = withState((s) =>
    s.key ? { result: s.key } : { next: { ...s, key: priv }, result: priv }
  );
  return {
    key: winner === priv ? privateKey : await importJWK(winner as JWK, "EdDSA"),
    pub: winner,
  };
}
let keyed: ReturnType<typeof loadKey> | undefined;
const signingKey = () => {
  keyed ??= loadKey();
  return keyed;
};
/** The public half: what /jwks shows and what `verify` checks against. */
const publicJwk = ({ d: _, ...pub }: Record<string, unknown>) => pub as JWK;

type Client = Stored["clients"][string];
const parsed = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
/** How big a client's metadata document may be. */
const DOC_BYTES = 64 * 1024;

/**
 * A client: one paired before, one registered and not paired yet (`pending`, in memory only), or
 * one that names itself by a metadata document on ChatGPT's or Claude's hosts (fetched with no redirect followed).
 */
async function readOauthClient(
  id: string,
  {
    fetchDoc,
    now,
    pending,
    pendingPath,
  }: {
    fetchDoc: typeof fetch;
    now: number;
    pending: Map<string, Client>;
    pendingPath: string;
  }
): Promise<Client | null> {
  const known =
    read().clients[id] ??
    pending.get(id) ??
    readPendingOAuthClients(now, pendingPath)[id];
  if (known) {
    return known;
  }
  const url = URL.canParse(id) ? new URL(id) : null;
  if (!(url && url.protocol === "https:" && DOCUMENT_HOSTS.has(url.host))) {
    return null;
  }
  const res = await fetchDoc(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const body = res?.ok ? await res.text() : "";
  const doc = z
    .object({
      client_id: z.literal(id),
      client_name: z.string().max(100).default(url.host),
      redirect_uris: z.array(z.string()),
    })
    .safeParse(body && body.length <= DOC_BYTES ? parsed(body) : null);
  if (!(doc.success && doc.data.redirect_uris.every(allowed))) {
    return null;
  }
  return { name: doc.data.client_name, redirects: doc.data.redirect_uris };
}

const Authorize = z.object({
  client_id: z.string(),
  code_challenge: z.string().min(43),
  code_challenge_method: z.literal("S256"),
  macAppProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  phoneProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  redirect_uri: z.string(),
  resource: z.string(),
  response_type: z.literal("code"),
  satelliteProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  scope: z.string().default(SCOPE),
  state: z.string().optional(),
});

/** Life's bundled DM Sans font, served directly from `/auth/DMSans.ttf` so the pairing page loads nothing from Google. */
const DM_SANS_FONT = readFileSync(dmSans);

/** The approval page's look, in Life's brand (its CSP takes no inline style and no external hosts). */
const CSS = `@font-face{font-family:"DM Sans";font-weight:200 800;font-display:swap;src:url("/auth/DMSans.ttf") format("truetype");}
${TOKENS}
*{box-sizing:border-box}body{font:16px/1.5 var(--sans);max-width:25rem;margin:2.5rem auto;padding:0 18px 2rem;background:var(--bg);color:var(--fg)}h1{font:600 28px/1.15 "DM Sans",var(--sans);letter-spacing:-.025em;margin:0 0 .35rem;text-align:center}.sub{color:var(--muted);text-align:center;margin:0 0 1.4rem}.sec{font:600 13.5px/1.3 var(--sans);color:var(--muted);margin:1.35rem 0 .55rem}.can{margin:0 0 .9rem}.can b{display:block;font-size:15.5px;font-weight:600}.can span{display:block;color:var(--muted);font-size:14.5px;line-height:1.4}.only{margin:0 0 .9rem;font-size:15px;line-height:1.45}form{display:grid;gap:.75rem;margin-top:.4rem}input[name=pairing]{font:600 1.35rem var(--font-mono);letter-spacing:.28em;text-align:center;text-transform:uppercase;width:100%;padding:12px 14px;color:inherit;background:var(--card);border:0;border-radius:14px}button{font:600 16px var(--sans);width:100%;min-height:50px;padding:12px 22px;border-radius:99px;border:0;background:var(--fg);color:var(--on);cursor:pointer}.bad{color:var(--flag);margin:0;font-size:14.5px}.back{color:var(--muted);text-align:center;font-size:13.5px;margin:1rem 0 0}.host{font-family:var(--font-mono);font-size:.9em}`;
const page = (body: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect an app · Life</title><link rel="stylesheet" href="/auth/page.css"><body>${body}</body>`,
    { headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } }
  );

function approvalPage(
  client: Client,
  data: z.infer<typeof Authorize>,
  isRetry: boolean
) {
  const hidden = Object.entries(data)
    .map(
      ([k, v]) =>
        `<input type="hidden" name="${Bun.escapeHTML(k)}" value="${Bun.escapeHTML(v)}">`
    )
    .join("");
  const back = new URL(data.redirect_uri).host;
  const appName = Bun.escapeHTML(client.name);
  const powers = readAssistantPowers();
  const canItems = powers.groups
    .map(
      (g) =>
        `<div class="can"><b>${Bun.escapeHTML(g.title)}</b><span>${Bun.escapeHTML(g.detail)}</span></div>`
    )
    .join("");
  return page(
    `<h1>Connect ${appName} to Life?</h1><p class="sub">Connect only if you started this.</p><div class="sec">${appName} can</div>${canItems}<div class="sec">Only you can, in the Life app</div><p class="only">${Bun.escapeHTML(powers.onlyYou)}</p><div class="sec">Code from Life, in Connected apps</div><form method="post">${hidden}<input name="pairing" autocomplete="one-time-code" maxlength="12" placeholder="ABC123" autofocus>${isRetry ? '<p class="bad">That code did not match, or it expired.</p>' : ""}<button>Connect</button></form><p class="back">You go back to <span class="host">${Bun.escapeHTML(back)}</span></p>`
  );
}

/**
 * The issuer at `<origin>/auth` for `resource` (the connector's /mcp): its routes (`app`)
 * and the check of its own tokens' signature (`jwks`). `fetchDoc` reads client metadata documents (a test's stand-in).
 */
/** The most unspent sign-in codes kept at once: past it, the oldest go (each lives `CODE_MS`). */
const MAX_CODES = 100;

interface AuthCode {
  agent?: string;
  challenge: string;
  client: string;
  expires: number;
  redirect: string;
  pairingId: string;
}

/** In-memory dynamic registrations and unspent authorization codes, shared across minimal-to-full gateway promotion. */
export interface IssuerState {
  codes: Map<string, AuthCode>;
  pending: Map<string, Client>;
}

/** Fresh, isolated in-memory issuer state for one gateway lifecycle. */
export const createIssuerState = (): IssuerState => ({
  codes: new Map(),
  pending: new Map(),
});

export function createIssuer(
  origin: string,
  resource: string,
  {
    fetchDoc = fetch,
    now = () => clock().getTime(),
    onPhonePaired,
    pendingPath = PENDING_OAUTH_PATH,
    state,
  }: {
    fetchDoc?: typeof fetch;
    now?: () => number;
    onPhonePaired?: () => void;
    pendingPath?: string;
    state?: IssuerState;
  } = {}
) {
  const issuer = `${origin}/auth`;
  /** Registered and not paired yet: kept in memory, a few at most, so no caller can fill the disk. */
  const { codes, pending } = state ?? createIssuerState();

  /** Expired codes are already refused; swept before each new one so the map holds only live ones, at most `MAX_CODES`. */
  function sweepCodes() {
    for (const [old, c] of codes) {
      if (c.expires < now() || codes.size >= MAX_CODES) {
        codes.delete(old);
      }
    }
  }

  async function tokens(
    client: string,
    agent: string | undefined,
    pairingId: string | undefined,
    presented?: string
  ) {
    const refreshKey = presented === undefined ? undefined : hash(presented);
    const { key, pub } = await signingKey();
    const at = Math.floor(now() / 1000);
    const currentBefore = read();
    const hasAgent = agent !== undefined && agent !== "";
    const isPhone = !hasAgent && isPhoneClient(currentBefore, client);
    const isSatellite =
      !hasAgent && !isPhone && isSatelliteClient(currentBefore, client);
    const claims = {
      pairingId,
      ...(hasAgent ? { agent } : {}),
      ...(isPhone ? { phone: true } : {}),
      ...(isSatellite ? { satellite: true } : {}),
      ...(currentBefore.clients[client]?.macApp ? { macApp: true } : {}),
    };
    const access = await new SignJWT({
      ...claims,
      client_id: client,
      scope: `${SCOPE} offline_access`,
    })
      .setProtectedHeader({ alg: "EdDSA", kid: String(pub.kid) })
      .setIssuer(issuer)
      .setAudience(resource)
      .setSubject(SUB)
      .setIssuedAt(at)
      .setExpirationTime(at + ACCESS_S)
      .sign(key);

    // Signing yields. Under the lock require the same pairing and, on rotation, the exact source hash.
    const refresh = withState<string | undefined>((s) => {
      const source =
        refreshKey !== undefined ? s.refresh[refreshKey] : undefined;
      if (
        !matchesGrant(s, client, claims, now()) ||
        (refreshKey !== undefined &&
          (!source ||
            source.client !== client ||
            source.pairingId !== pairingId ||
            source.agent !== agent ||
            source.expires < now()))
      )
        return { result: undefined };
      const live = Object.fromEntries(
        Object.entries(s.refresh).filter(
          ([id, r]) =>
            r.expires >= now() &&
            (!isPhone ||
              r.client !== client ||
              (source !== undefined &&
                id !== source.predecessor &&
                id !== refreshKey))
        )
      );
      // Retire only the presented token's predecessor. Existing grants can have more than
      // one live branch after a lost reply. Each branch stays bounded to two generations.
      let predecessor: string | undefined;
      let nextToken = randomBytes(32).toString("base64url");
      if (
        isPhone &&
        source &&
        // A pre-upgrade grant with one use left consumes that last use here, atomically.
        // Its existing successor is independent and must survive either presentation order.
        (source.uses ?? 0) === 0 &&
        refreshKey !== undefined &&
        presented !== undefined
      ) {
        // Only the presented secret and this generation's nonce together reproduce the successor.
        // Racing retries return the same token without extending either deadline. Using the successor
        // drops its predecessor in this same commit. A revoke during signing failed the check above.
        const rotationNonce =
          source.rotationNonce ?? randomBytes(32).toString("base64url");
        nextToken = createHmac("sha256", presented)
          .update(rotationNonce)
          .digest("base64url");
        if (source.rotationNonce !== undefined) {
          const successor = s.refresh[hash(nextToken)];
          return {
            result:
              successor && successor.expires >= now() ? nextToken : undefined,
          };
        }
        live[refreshKey] = { ...source, predecessor: undefined, rotationNonce };
        predecessor = refreshKey;
      }
      live[hash(nextToken)] = {
        predecessor,
        agent,
        client,
        pairingId,
        expires: now() + REFRESH_MS,
      };
      return { next: { ...s, refresh: live }, result: nextToken };
    });
    if (refresh === undefined) {
      return Response.json(
        { error: "invalid_grant", error_description: "client_revoked" },
        { status: 400 }
      );
    }
    if (isPhone) {
      onPhonePaired?.();
    }
    return Response.json(
      {
        access_token: access,
        expires_in: ACCESS_S,
        refresh_token: refresh,
        scope: `${SCOPE} offline_access`,
        token_type: "Bearer",
      },
      { headers: HEADERS }
    );
  }

  const metadata = () =>
    Response.json({
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      issuer,
      registration_endpoint: `${issuer}/oauth2/register`,
      response_types_supported: ["code"],
      scopes_supported: [SCOPE, "offline_access"],
      token_endpoint: `${issuer}/oauth2/token`,
      token_endpoint_auth_methods_supported: ["none"],
    });

  async function authorize(req: Request, url: URL) {
    const form =
      req.method === "POST" ? await req.formData() : url.searchParams;
    const a = Authorize.safeParse(Object.fromEntries(form as URLSearchParams));
    if (!a.success || a.data.resource !== resource) {
      return text("This sign-in request is not one Life can answer.", 400);
    }
    const at = now();
    const client = await readOauthClient(a.data.client_id, {
      fetchDoc,
      now: at,
      pending,
      pendingPath,
    });
    if (!(client && returnsTo(client.redirects, a.data.redirect_uri))) {
      return text("Unknown app or return address.", 400);
    }
    const typed = String(form.get("pairing") ?? "");
    const registered =
      pending.get(a.data.client_id) ??
      readPendingOAuthClients(at, pendingPath)[a.data.client_id];
    const pairing =
      req.method === "POST"
        ? spendPairing(
            typed,
            now,
            a.data.client_id,
            registered,
            a.data.phoneProof,
            a.data.satelliteProof,
            a.data.macAppProof
          )
        : undefined;
    if (!pairing) {
      return approvalPage(client, a.data, req.method === "POST");
    }
    // Paired: a registered client was persisted atomically with spending the pairing.
    if (registered) {
      pending.delete(a.data.client_id);
      deletePendingOAuthClient(a.data.client_id, pendingPath);
    }
    const code = randomBytes(24).toString("base64url");
    sweepCodes();
    codes.set(code, {
      agent: pairing.agent,
      challenge: a.data.code_challenge,
      client: a.data.client_id,
      expires: now() + CODE_MS,
      redirect: a.data.redirect_uri,
      pairingId: pairing.pairingId,
    });
    const back = new URL(a.data.redirect_uri);
    // Answer `http://localhost` on `127.0.0.1` (RFC 8252 §8.3): HSTS cached for `localhost` applies across ports and
    // upgrades callbacks to `https://`, while `/token` still matches the stored `a.data.redirect_uri` verbatim.
    if (back.protocol === "http:" && back.hostname === "localhost") {
      back.hostname = "127.0.0.1";
    }
    back.searchParams.set("code", code);
    back.searchParams.set("iss", issuer);
    if (a.data.state) {
      back.searchParams.set("state", a.data.state);
    }
    return new Response(null, {
      headers: { ...HEADERS, location: back.toString() },
      status: 302,
    });
  }

  async function token(req: Request) {
    const f = Object.fromEntries(await req.formData()) as Partial<
      Record<string, string>
    >;
    if (f.grant_type === "authorization_code") {
      const c = codes.get(f.code ?? "");
      codes.delete(f.code ?? "");
      const challenge = sha256Hasher()
        .update(f.code_verifier ?? "")
        .digest("base64url");
      if (
        !c ||
        c.expires < now() ||
        c.client !== f.client_id ||
        c.redirect !== f.redirect_uri ||
        (f.resource && f.resource !== resource) ||
        !same(challenge, c.challenge)
      ) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return await tokens(c.client, c.agent, c.pairingId);
    }
    if (f.grant_type === "refresh_token") {
      const key = hash(f.refresh_token ?? "");
      type RefreshOutcome =
        | { kind: "client_revoked" | "invalid" | "reauth_required" }
        | {
            kind: "ok";
            record: { agent?: string; client: string };
            pairingId?: string;
          };
      const outcome = withState<RefreshOutcome>((s) => {
        const at = now();
        const r = s.refresh[key];
        if (!r) {
          if (
            typeof f.client_id === "string" &&
            isSatelliteClient(s, f.client_id)
          ) {
            return { result: { kind: "reauth_required" as const } };
          }
          if (typeof f.client_id === "string" && !(f.client_id in s.clients)) {
            return { result: { kind: "client_revoked" as const } };
          }
          return { result: { kind: "invalid" as const } };
        }
        if (r.client !== f.client_id) {
          return { result: { kind: "invalid" as const } };
        }
        // Non-phone clients keep the existing one-minute, single-retry limit.
        const uses = (r.uses ?? 0) + 1;
        if (uses > 2 || r.expires < at) {
          if (isSatelliteClient(s, r.client)) {
            return { result: { kind: "reauth_required" as const } };
          }
          return { result: { kind: "invalid" as const } };
        }
        if (isPhoneClient(s, r.client)) {
          return { result: { kind: "ok", record: r, pairingId: r.pairingId } };
        }
        return {
          next: {
            ...s,
            refresh: {
              ...s.refresh,
              [key]: {
                ...r,
                expires: Math.min(r.expires, at + GRACE_MS),
                uses,
              },
            },
          },
          result: {
            kind: "ok" as const,
            record: r,
            pairingId: r.pairingId,
          },
        };
      });
      if (outcome.kind === "reauth_required") {
        return Response.json(
          { error: "invalid_grant", error_description: "reauth_required" },
          { status: 400 }
        );
      }
      if (outcome.kind === "client_revoked") {
        return Response.json(
          { error: "invalid_grant", error_description: "client_revoked" },
          { status: 400 }
        );
      }
      if (outcome.kind !== "ok") {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return await tokens(
        outcome.record.client,
        outcome.record.agent,
        outcome.pairingId,
        f.refresh_token
      );
    }
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }

  async function register(req: Request) {
    const m = z
      .object({
        client_name: z.string().max(100).default("An app"),
        redirect_uris: z.array(z.string()).min(1),
      })
      .safeParse(await req.json().catch(() => null));
    if (!(m.success && m.data.redirect_uris.every(allowed))) {
      return Response.json({ error: "invalid_redirect_uri" }, { status: 400 });
    }
    const id = randomBytes(16).toString("hex");
    const entry = {
      name: m.data.client_name,
      redirects: m.data.redirect_uris,
    };
    pending.set(id, entry);
    // The oldest goes first past a few: registering is open to anyone, pairing is not.
    for (const old of [...pending.keys()].slice(0, -PENDING)) {
      pending.delete(old);
    }
    // Persisted in a separate small capped file on its own lock (never contending on oauth.lock).
    savePendingOAuthClient(id, entry, now(), pendingPath);
    return Response.json(
      {
        client_id: id,
        client_name: m.data.client_name,
        redirect_uris: m.data.redirect_uris,
        token_endpoint_auth_method: "none",
      },
      { status: 201 }
    );
  }

  const app = new Hono()
    .all("/.well-known/oauth-authorization-server", metadata)
    .all("/.well-known/oauth-authorization-server/auth", metadata)
    .all(
      "/auth/page.css",
      () =>
        new Response(CSS, {
          headers: { ...HEADERS, "content-type": "text/css" },
        })
    )
    .all(
      "/auth/DMSans.ttf",
      () =>
        new Response(DM_SANS_FONT, {
          headers: { ...HEADERS, "content-type": "font/ttf" },
        })
    )
    .all("/auth/jwks", async () =>
      Response.json({ keys: [publicJwk((await signingKey()).pub)] })
    )
    .all("/auth/oauth2/authorize", (c) =>
      authorize(c.req.raw, new URL(c.req.url))
    )
    .post("/auth/oauth2/token", (c) => token(c.req.raw))
    .post("/auth/oauth2/register", (c) => register(c.req.raw));

  /** Its own keys, for `ownerTokens`: no network, never unreachable. */
  const jwks = async (
    ...args: Parameters<ReturnType<typeof createLocalJWKSet>>
  ) =>
    await createLocalJWKSet({ keys: [publicJwk((await signingKey()).pub)] })(
      ...args
    );

  return { app, issuer, jwks, owner: SUB };
}
