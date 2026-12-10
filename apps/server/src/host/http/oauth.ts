import { createHash, randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { Hono } from "hono";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
  SignJWT,
} from "jose";
import { z } from "zod";
import { clock, DAY, MIN } from "../../core/clock";
import { withSyncLock } from "../../core/lock";
import {
  type OwnerChangeFrom,
  recordOwnerChange,
} from "../../core/owner-changes";
import { SECRETS, same, writeSecret } from "../../core/secret";
import { SCOPE } from "./auth";
import { HEADERS, TOKENS, text } from "./http";

// Life's sign-in for one owner, the only issuer of its tokens: the endpoints ChatGPT and Claude look for, under
// `<origin>/auth`. An app is approved by a pairing code Life shows (Life's menu, "Pair an app"):
// whoever holds the Mac approves. PKCE is required, an authorization code serves once, a refresh token is replaced each
// time it is used (and works one more time within a minute, for an answer that never arrived), and every token is for this one resource and owner.
// The state also holds the endpoint ids of the phones that proved a pairing code on the Mac link (`provePairing`): those
// ids alone are piped. A separate QR-only phoneProof, never the displayed six-character code, authorizes new phone
// clients and endpoint proofs. isPhoneClient also preserves existing endpoint-bound phones without re-pairing.

/** The one subject the issuer signs for. */
const SUB = "owner";

const ACCESS_S = 3600;
const CODE_MS = MIN;
const PAIRING_MS = 5 * MIN;
const PAIRING_TRIES = 5;
/** How many endpoint ids one proof may bind: the phone's processes, and a few to spare. */
const BOUND_PHONE_IDS = 4;
/** How long a used refresh token still works, once more: for an app that missed the answer. */
const GRACE_MS = MIN;
/** How many registered apps may wait for their pairing at once. */
const PENDING = 20;
/** Where a client may be sent back: ChatGPT's and Claude's callbacks, and a desktop app's loopback. */
const REDIRECTS = [
  /^https:\/\/chatgpt\.com\/connector_platform_oauth_redirect$/,
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/,
  /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w/-]*$/,
];
/** Who may name itself by a client ID metadata document: ChatGPT and Claude. */
const DOCUMENT_HOSTS = new Set(["chatgpt.com", "claude.ai", "claude.com"]);

const Stored = z.object({
  clients: z.record(
    z.string(),
    z.object({
      name: z.string(),
      /** Native-phone authorization from the QR-only proof, never the displayed code. */
      phone: z.literal(true).optional(),
      // Existing Mac-link proof: its endpoint ids remain transport authorization; revoking the client drops them.
      phoneIds: z.array(z.string()).optional(),
      redirects: z.array(z.string()),
    })
  ),
  key: z.record(z.string(), z.unknown()).optional(),
  pairing: z
    .object({
      agent: z.string().optional(),
      expires: z.number(),
      hash: z.string(),
      // The endpoint ids this code's proof bound: the app that spends it keeps them (`spendPairing`).
      phoneIds: z.array(z.string()).optional(),
      phoneProofHash: z.string().optional(),
      // The connection that proved this code (`provePairing`): it alone may prove it again.
      prover: z.string().optional(),
      tries: z.number(),
    })
    .optional(),
  // The endpoint ids of every phone that proved a pairing code: alone the ones the Mac link pipes a byte.
  phoneIds: z.array(z.string()).optional(),
  refresh: z.record(
    z.string(),
    z.object({
      agent: z.string().optional(),
      client: z.string(),
      expires: z.number(),
      uses: z.number().optional(),
    })
  ),
});
type Stored = z.infer<typeof Stored>;

const read = (): Stored =>
  existsSync(SECRETS.oauth)
    ? Stored.parse(JSON.parse(readFileSync(SECRETS.oauth, "utf8")))
    : { clients: {}, refresh: {} };

/**
 * Runs `change` against the live on-disk OAuth state under a sibling cross-process lock, writing only when `next` is
 * returned. Every mutation to `SECRETS.oauth` goes here, so CLI (`pair`) and gateway never overwrite each other.
 */
function withState<T>(change: (s: Stored) => { next?: Stored; result: T }): T {
  mkdirSync(dirname(SECRETS.oauth), { mode: 0o700, recursive: true });
  return withSyncLock(`${SECRETS.oauth}.lock`, () => {
    const { next, result } = change(read());
    if (next) {
      writeSecret("oauth", `${JSON.stringify(next, null, 2)}\n`);
    }
    return result;
  });
}

/** Changes the state as it is on disk now (under the cross-process lock), for its owner only. */
const update = (change: (s: Stored) => Stored) =>
  withState((s) => ({ next: change(s), result: undefined }));
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
/** Only the QR capability, never the displayed code, grants new phone authority. */
function hasPhoneProof(pairing: Stored["pairing"], proof?: string): boolean {
  return (
    !!pairing?.phoneProofHash &&
    !pairing.agent &&
    !!proof &&
    same(hash(proof), pairing.phoneProofHash)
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
const HTML_SPECIAL = /[&<>"]/g;

/**
 * A new pairing code (6 letters and digits, 5 minutes, a few tries), for the owner to type on the approval page. Paired
 * with an agent's name, the app's tokens carry it (the `agent` claim). A --link QR also holds a separate phone proof;
 * its hash is kept here. The displayed code alone approves an ordinary app, never new phone authority.
 */
export function pair(
  agent?: string,
  now = clock().getTime(),
  phoneProof?: string
) {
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
      ...(phoneProof && !agent ? { phoneProofHash: hash(phoneProof) } : {}),
      tries: 0,
    },
  }));
  return code;
}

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
  now: number,
  id: string,
  registered?: Client,
  phoneProof?: string
) {
  return withState((s) => {
    const { next, pairing: p } = checkPairing(s, code, now);
    if (!p) {
      return { next, result: undefined };
    }
    const native = hasPhoneProof(p, phoneProof);
    // A typed code grants ordinary app access, never a phone identity or a phone client id.
    if ((phoneProof && !native) || (!native && isPhoneClient(s, id))) {
      return { next, result: undefined };
    }
    const client = registered ?? s.clients[id];
    const phoneIds = [
      ...new Set([
        ...(client?.phoneIds ?? []),
        ...(native ? (p.phoneIds ?? []) : []),
      ]),
    ];
    return {
      next: {
        ...s,
        ...(client
          ? {
              clients: {
                ...s.clients,
                [id]: {
                  ...client,
                  ...(native ? { phone: true as const } : {}),
                  ...(phoneIds.length > 0 && { phoneIds }),
                },
              },
            }
          : {}),
        pairing: undefined,
      },
      result: { agent: p.agent },
    };
  });
}

/**
 * The phone's code and QR-only secret proof (`life/pair/1`, host/http/mac-link.ts): the live pairing's rules, and the first
 * right proof binds the endpoint ids it names — `ids[0]` is the proving connection's, the rest its sibling processes
 * (the app and the notifications, each with its own key). They stay bound: no sign-in touches them. The code itself
 * stays for the sign-in: the same proving id again is ok, any other phone is refused, a wrong code spends a try, and a
 * pairing made for an agent binds nothing (a phone reaches Life with its own tokens instead). At most
 * `BOUND_PHONE_IDS` distinct ids: more is refused. Never spends the code.
 */
export function provePairing(
  code: string,
  ids: string[],
  now = clock().getTime(),
  phoneProof?: string
) {
  return withState((s) => {
    // The code is checked first, so a wrong one spends a try however many ids the proof names.
    const { next, pairing: p } = checkPairing(s, code, now);
    const [prover] = ids;
    if (
      !(p && prover && hasPhoneProof(p, phoneProof)) ||
      new Set(ids).size > BOUND_PHONE_IDS
    ) {
      return { next, result: false };
    }
    if (p.prover) {
      return { result: prover === p.prover };
    }
    const kept = s.phoneIds ?? [];
    // A phone names its own id among its siblings: each one is bound once.
    const fresh = ids.filter(
      (id, at) => ids.indexOf(id) === at && !kept.includes(id)
    );
    return {
      next: {
        ...s,
        pairing: { ...p, phoneIds: [...new Set(ids)], prover },
        phoneIds: [...kept, ...fresh],
      },
      result: true,
    };
  });
}

/** The name an app registered under (its `client_name`), or undefined for a client Life doesn't keep. */
export const clientNameOf = (clientId: string) =>
  read().clients[clientId]?.name;

/** Whether `id` is a phone that proved a pairing code: no other endpoint id is piped a byte (mac-link.ts). */
export function isPairedPhone(id: string) {
  return read().phoneIds?.includes(id) === true;
}

/** A phone client is authorized by a native --link code or its existing proved Mac-link endpoints. */
function isPhoneClient(s: Stored, clientId: string): boolean {
  const client = s.clients[clientId];
  return (
    client?.phone === true ||
    client?.phoneIds?.some((id) => s.phoneIds?.includes(id)) === true
  );
}

/** Setup completes only for a live, non-agent refresh belonging to a phone client. */
export function hasPairedPhone(now = clock().getTime()) {
  const s = read();
  return Object.values(s.refresh).some(
    (r) =>
      !r.agent &&
      r.expires >= now &&
      (r.uses ?? 0) < 2 &&
      isPhoneClient(s, r.client)
  );
}

/** An app's name as he reads it: the one it registered under, else its metadata document's host, else its id. */
const appNameOf = (s: Stored, id: string) =>
  s.clients[id]?.name ?? (URL.canParse(id) ? new URL(id).host : id);

/** Whether `client` is still paired: Life keeps it, or holds an unexpired refresh token for it. Its tokens are refused once not (`ownerTokens`). */
const isPairedIn = (s: Stored, client: string, now = clock().getTime()) =>
  client in s.clients ||
  Object.values(s.refresh).some((r) => r.client === client && r.expires >= now);

/**
 * His paired apps: each client Life keeps or holds a live refresh token for, with its name, the agent it was paired as
 * (none for a plain app), and whether it has native-phone or existing Mac-link phone authorization.
 */
export function readPairedApps(now = clock().getTime()) {
  const s = read();
  const ids = [
    ...new Set([
      ...Object.keys(s.clients),
      ...Object.values(s.refresh).map((r) => r.client),
    ]),
  ].filter((id) => isPairedIn(s, id, now));
  return ids.map((client) => {
    const agent = Object.values(s.refresh).find(
      (r) => r.client === client && r.expires >= now && r.agent
    )?.agent;
    return {
      client,
      name: appNameOf(s, client),
      ...(agent ? { agent } : {}),
      isPhone: isPhoneClient(s, client),
    };
  });
}

export const isPairedClient = (client: string, now = clock().getTime()) =>
  isPairedIn(read(), client, now);

/**
 * His revoke of one paired app, the one writer of it: the app, its refresh tokens and the Mac-link ids its pairing
 * bound go at once, so its access tokens are refused from the next call (`isPairedClient`) and its phone's link from
 * the next connection; one owner change. Refused for an app not paired.
 */
export function revokePairedApp(
  client: string,
  allowedBy: string,
  from: OwnerChangeFrom
) {
  const name = withState((s) => {
    if (!isPairedIn(s, client)) {
      const apps = readPairedApps().map((a) => `${a.client} (${a.name})`);
      throw new Error(
        `Not done: no paired app \`${client}\`. Paired apps: ${apps.join(", ") || "none"}.`
      );
    }
    const { [client]: gone, ...clients } = s.clients;
    // Its ids, but those another app's pairing also bound.
    const kept = new Set(
      Object.values(clients).flatMap((c) => c.phoneIds ?? [])
    );
    const bound = new Set(gone?.phoneIds?.filter((id) => !kept.has(id)));
    return {
      next: {
        ...s,
        clients,
        phoneIds: s.phoneIds?.filter((id) => !bound.has(id)),
        refresh: Object.fromEntries(
          Object.entries(s.refresh).filter(([, r]) => r.client !== client)
        ),
      },
      result: appNameOf(s, client),
    };
  });
  recordOwnerChange({
    act: "paired-app",
    allowedBy,
    from,
    ref: client,
    what: `revoked ${name}`,
  });
  return { client, name, revoked: true };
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
async function clientOf(
  id: string,
  {
    fetchDoc,
    pending,
  }: { fetchDoc: typeof fetch; pending: Map<string, Client> }
): Promise<Client | null> {
  const known = read().clients[id] ?? pending.get(id);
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
  phoneProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  redirect_uri: z.string(),
  resource: z.string(),
  response_type: z.literal("code"),
  scope: z.string().default(SCOPE),
  state: z.string().optional(),
});

/** The approval page's look, in Life's brand (its CSP takes no inline style). */
const CSS = `${TOKENS}
body{font:17px/1.55 var(--sans);max-width:30rem;margin:4rem auto;padding:0 16px;background:var(--bg);color:var(--fg)}h1{font:250 36px/1.1 var(--sans);margin:0 0 .5rem}input[name=pairing]{font:1.4rem var(--font-mono);letter-spacing:.2em;width:8em;padding:8px 12px;color:inherit;background:var(--card);border:0;border-radius:var(--control-radius)}button{font:700 16px var(--sans);padding:11px 22px;border-radius:var(--control-radius);border:1px solid var(--fg);background:var(--fg);color:var(--on)}.bad::before{content:"● ";color:var(--flag)}code,.host{font-family:var(--font-mono);font-size:.86em}`;
const page = (body: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Life</title><link rel="stylesheet" href="/auth/page.css"><body>${body}</body>`,
    { headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } }
  );
const escapeHtml = (s: string) =>
  s.replace(
    HTML_SPECIAL,
    (c) => ({ '"': "&quot;", "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c
  );

function approvalPage(
  client: Client,
  data: z.infer<typeof Authorize>,
  isRetry: boolean
) {
  const hidden = Object.entries(data)
    .map(
      ([k, v]) =>
        `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(String(v))}">`
    )
    .join("");
  const back = new URL(data.redirect_uri).host;
  return page(
    `<h1>Connect ${escapeHtml(client.name)} to Life?</h1><p>It will read your memory, and it goes back to <span class="host">${escapeHtml(back)}</span>. Type the pairing code Life shows (Pair an app, in Life's menu), only if you started this.</p>${isRetry ? '<p class="bad">That code did not match, or it expired.</p>' : ""}<form method="post">${hidden}<input name="pairing" autocomplete="one-time-code" autofocus> <button>Connect</button></form>`
  );
}

/**
 * The issuer at `<origin>/auth` for `resource` (the connector's /mcp): its routes (`app`)
 * and the check of its own tokens' signature (`jwks`). `fetchDoc` reads client metadata documents (a test's stand-in).
 */
export function createIssuer(
  origin: string,
  resource: string,
  { fetchDoc = fetch, now = () => clock().getTime() } = {}
) {
  const issuer = `${origin}/auth`;
  /** Registered and not paired yet: kept in memory, a few at most, so no caller can fill the disk. */
  const pending = new Map<string, Client>();
  const codes = new Map<
    string,
    {
      agent?: string;
      challenge: string;
      client: string;
      expires: number;
      redirect: string;
    }
  >();

  async function tokens(client: string, agent: string | undefined) {
    const { key, pub } = await signingKey();
    const at = Math.floor(now() / 1000);
    // Re-read at every exchange and refresh: the stored client alone holds the claim, so its removal ends it.
    const isPhone = !agent && isPhoneClient(read(), client);
    const access = await new SignJWT({
      ...(agent ? { agent } : {}),
      ...(isPhone ? { phone: true } : {}),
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
    const refresh = randomBytes(32).toString("base64url");
    update((s) => ({
      ...s,
      // Expired ones go as a new one comes.
      refresh: {
        ...Object.fromEntries(
          Object.entries(s.refresh).filter(([, r]) => r.expires >= now())
        ),
        [hash(refresh)]: { agent, client, expires: now() + 90 * DAY },
      },
    }));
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
    const client = await clientOf(a.data.client_id, { fetchDoc, pending });
    if (!(client && returnsTo(client.redirects, a.data.redirect_uri))) {
      return text("Unknown app or return address.", 400);
    }
    const typed = String(form.get("pairing") ?? "");
    const registered = pending.get(a.data.client_id);
    const pairing =
      req.method === "POST"
        ? spendPairing(
            typed,
            now(),
            a.data.client_id,
            registered,
            a.data.phoneProof
          )
        : undefined;
    if (!pairing) {
      return approvalPage(client, a.data, req.method === "POST");
    }
    // Paired: a registered client was persisted atomically with spending the pairing.
    if (registered) {
      pending.delete(a.data.client_id);
    }
    const code = randomBytes(24).toString("base64url");
    codes.set(code, {
      agent: pairing.agent,
      challenge: a.data.code_challenge,
      client: a.data.client_id,
      expires: now() + CODE_MS,
      redirect: a.data.redirect_uri,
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
      const challenge = createHash("sha256")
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
      return tokens(c.client, c.agent);
    }
    if (f.grant_type === "refresh_token") {
      const key = hash(f.refresh_token ?? "");
      const at = now();
      const matched = withState((s) => {
        const r = s.refresh[key];
        if (!r || r.client !== f.client_id) {
          return { result: null };
        }
        // Used, it lives on for a minute and serves once more: an app that missed the answer (a dropped connection) asks again and still has its pairing.
        const uses = (r.uses ?? 0) + 1;
        if (uses > 2 || r.expires < at) {
          return { result: null };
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
          result: r,
        };
      });
      if (!matched) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return tokens(matched.client, matched.agent);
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
    pending.set(id, {
      name: m.data.client_name,
      redirects: m.data.redirect_uris,
    });
    // The oldest goes first past a few: registering is open to anyone, pairing is not.
    for (const old of [...pending.keys()].slice(0, -PENDING)) {
      pending.delete(old);
    }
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
    createLocalJWKSet({ keys: [publicJwk((await signingKey()).pub)] })(...args);

  return { app, issuer, jwks, owner: SUB };
}
