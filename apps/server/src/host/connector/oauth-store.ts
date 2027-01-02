import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { clock, DAY, MIN } from "../../core/clock";
import { digest } from "../../core/hash";
import { withSyncLock } from "../../core/lock";
import { notDone } from "../../core/refused";
import { SECRETS, writePrivate, writeSecret } from "../../core/secret";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { recordOwnerChange } from "../health/owner-changes";
import { forgetActivityBinding } from "./activity-binding";
import { createActivityProof, forgetActivityProof } from "./activity-direct";
import { forgetRingingPhone } from "./reminder-ringing-writes";

export const isUsableRefresh = (
  r: { expires: number; uses?: number },
  now: number
): boolean => r.expires >= now && (r.uses ?? 0) < 2;

// File-backed OAuth state (`SECRETS.oauth`): paired apps, refresh grants, signing key and Mac-link phone ids.
// Shared by the HTTP OAuth issuer (`host/connector/oauth.ts`) and non-HTTP host callers without crossing up into `host/http/`.

export const Stored = z.object({
  clients: z.record(
    z.string(),
    z.object({
      macApp: z.literal(true).optional(),
      macAppIds: z.array(z.string()).optional(),
      name: z.string(),
      /** Native-phone authorization from the QR-only proof, never the displayed code. */
      phone: z.literal(true).optional(),
      // Existing Mac-link proof: its endpoint ids remain transport authorization; revoking the client drops them.
      phoneIds: z.array(z.string()).optional(),
      /** Set when a phone pairs, gone once it says it keeps the recovery key (`mayAskForRecoveryKey`). */
      awaitsRecoveryKey: z.literal(true).optional(),
      redirects: z.array(z.string()),
      /** Least-privilege satellite collector authorization from single-use satellite proof, never an ordinary code. */
      satellite: z.literal(true).optional(),
    })
  ),
  // Registered clients key grants by client id. Document clients share a URL, so key their codes by pairing id.
  grants: z
    .record(
      z.string(),
      z.object({
        client: z.string().optional(),
        id: z.string(),
        codeExpires: z.number(),
      })
    )
    .optional(),
  key: z.record(z.string(), z.unknown()).optional(),
  pairing: z
    .object({
      agent: z.string().optional(),
      expires: z.number(),
      hash: z.string(),
      id: z.string().optional(),
      macAppProofHash: z.string().optional(),
      macAppIds: z.array(z.string()).optional(),
      // The endpoint ids this code's proof bound: the app that spends it keeps them (`spendPairing`).
      phoneIds: z.array(z.string()).optional(),
      phoneProofHash: z.string().optional(),
      // The connection that proved this code (`provePairing`): it alone may prove it again.
      prover: z.string().optional(),
      satelliteProofHash: z.string().optional(),
      tries: z.number(),
    })
    .optional(),
  // Committed phone endpoints only. Mac endpoints live on their own clients.
  phoneIds: z.array(z.string()).optional(),
  refresh: z.record(
    z.string(),
    z.object({
      agent: z.string().optional(),
      client: z.string(),
      pairingId: z.string().optional(),
      expires: z.number(),
      uses: z.number().optional(),
      rotationNonce: z.string().optional(),
      predecessor: z.string().optional(),
    })
  ),
  // When the code last used would have run out, never the code: it tells the phone that showed it that it was used.
  usedPairingExpires: z.number().optional(),
});
export type Stored = z.infer<typeof Stored>;

/** How long a refresh token lives unused: each use makes a new one, so an app stays paired while it is used. */
export const SCOPE = "life:read";
export const REFRESH_MS = 90 * DAY;
export const PAIRING_MS = 5 * MIN;
/** How many wrong codes end the one waiting. */
export const PAIRING_TRIES = 5;
export const linkChecks = new Set<(state: Stored) => void>();

/** What a pairing code is made of: no 0/O or 1/I to misread. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const hashPairing = (s: string) => digest("sha256", s, 64);

/** How many mutually exclusive OAuth principal kinds are present among `kinds`. */
export const kindCountOf = (...kinds: readonly unknown[]): number =>
  kinds.filter((k) => k === true || (typeof k === "string" && k !== "")).length;

/** True when at most one mutually exclusive OAuth principal kind is present. */
export const hasSingleKind = (...kinds: readonly unknown[]): boolean =>
  kindCountOf(...kinds) <= 1;

/**
 * A new pairing code (6 letters and digits, 5 minutes, a few tries), for the owner to type on the approval page.
 */
export function pair(
  agent?: string,
  now = clock().getTime(),
  phoneProof?: string,
  satelliteProof?: string,
  macAppProof?: string,
  direct?: { origin: string; activityProof: string }
) {
  if (
    (direct && phoneProof === undefined) ||
    !hasSingleKind(agent, phoneProof, satelliteProof, macAppProof)
  )
    throw new Error("pairing kinds cannot be combined");
  const code = Array.from(
    { length: 6 },
    () => ALPHABET[randomInt(ALPHABET.length)]
  ).join("");
  const id = randomBytes(24).toString("base64url");
  if (direct) createActivityProof(id, direct.origin, direct.activityProof);
  try {
    updateOAuthState((s) => ({
      ...s,
      pairing: {
        agent,
        expires: now + PAIRING_MS,
        hash: hashPairing(code),
        id,
        phoneProofHash:
          phoneProof !== undefined ? hashPairing(phoneProof) : undefined,
        satelliteProofHash:
          satelliteProof !== undefined
            ? hashPairing(satelliteProof)
            : undefined,
        macAppProofHash:
          macAppProof !== undefined ? hashPairing(macAppProof) : undefined,
        tries: 0,
      },
    }));
  } catch (error) {
    if (direct) forgetActivityProof(id);
    throw error;
  }
  return code;
}

/** Mint the enrollment proof independently of the phone proof sent over HTTPS. */
export function pairPhone(directOrigin?: string, now = clock().getTime()) {
  const phoneProof = randomBytes(32).toString("base64url");
  const direct =
    directOrigin !== undefined
      ? {
          origin: directOrigin,
          activityProof: randomBytes(32).toString("base64url"),
        }
      : undefined;
  const code = pair(undefined, now, phoneProof, undefined, undefined, direct);
  return {
    activityProof: direct?.activityProof,
    code,
    expiresAt: new Date(now + PAIRING_MS).toISOString(),
    phoneProof,
  };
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

export function liveProof(s: Stored) {
  const p = s.pairing;
  return p && p.expires >= clock().getTime() && p.tries < PAIRING_TRIES
    ? p
    : undefined;
}

export const readOAuthStateAt = (oauthPath: string): Stored =>
  existsSync(oauthPath)
    ? Stored.parse(JSON.parse(readFileSync(oauthPath, "utf8")))
    : { clients: {}, refresh: {} };

export const readOAuthState = (): Stored => readOAuthStateAt(SECRETS.oauth);

export function withOAuthStateAt<T>(
  oauthPath: string,
  change: (s: Stored) => { next?: Stored; result: T }
): T {
  mkdirSync(dirname(oauthPath), { mode: 0o700, recursive: true });
  const committed = withSyncLock(`${oauthPath}.lock`, () => {
    const previous = readOAuthStateAt(oauthPath);
    const { next, result } = change(previous);
    if (next) {
      const text = `${JSON.stringify(next, null, 2)}\n`;
      if (oauthPath === SECRETS.oauth) {
        writeSecret("oauth", text);
        const pending = previous.pairing?.id;
        if (
          pending !== undefined &&
          pending !== next.pairing?.id &&
          !Object.entries(next.grants ?? {}).some(
            ([id, grant]) => grant.id === pending && isPhoneClient(next, id)
          )
        )
          forgetActivityProof(pending);
        // Revocation and re-pairing change the grant. An obsolete binding is never authorized even if cleanup fails.
        for (const id of Object.keys(previous.clients)) {
          if (
            isPhoneClient(previous, id) &&
            (!isPhoneClient(next, id) ||
              previous.grants?.[id]?.id !== next.grants?.[id]?.id)
          ) {
            forgetActivityBinding(id);
            const grant = previous.grants?.[id]?.id;
            if (grant !== undefined) forgetActivityProof(grant);
          }
        }
      } else {
        writePrivate(oauthPath, text);
      }
    }
    return { result, next };
  });
  if (committed.next && oauthPath === SECRETS.oauth) {
    for (const check of linkChecks) check(committed.next);
  }
  return committed.result;
}

/**
 * Runs `change` against the live on-disk OAuth state under a sibling cross-process lock, writing only when `next` is
 * returned. Every mutation to `SECRETS.oauth` goes here, so CLI (`pair`) and gateway never overwrite each other.
 */
export function withOAuthState<T>(
  change: (s: Stored) => { next?: Stored; result: T }
): T {
  return withOAuthStateAt(SECRETS.oauth, change);
}

/** Changes the state as it is on disk now (under the cross-process lock), for its owner only. */
export const updateOAuthState = (change: (s: Stored) => Stored) =>
  withOAuthState((s) => ({ next: change(s), result: undefined }));

/** The name an app registered under (its `client_name`), or undefined for a client Life doesn't keep. */
export const clientNameOf = (clientId: string) =>
  readOAuthState().clients[clientId]?.name;

/** Whether `id` is a phone that proved a pairing code: no other endpoint id is piped a byte (mac-link.ts). */
export function isPairedPhone(id: string) {
  const s = readOAuthState();
  return (
    s.phoneIds?.includes(id) === true ||
    liveProof(s)?.phoneIds?.includes(id) === true
  );
}

/** A phone client is authorized by a native --link code or its existing proved Mac-link endpoints. */
export function isPhoneClient(s: Stored, clientId: string): boolean {
  const client = s.clients[clientId];
  return (
    client?.phone === true ||
    client?.phoneIds?.some((id) => s.phoneIds?.includes(id) === true) === true
  );
}

/** Whether this pairing may still be told the recovery key. A phone paired before phones kept it never is: pairing
 * again is what gives it. */
export function mayAskForRecoveryKey(clientId: string): boolean {
  const s = readOAuthState();
  return (
    Object.hasOwn(s.clients, clientId) &&
    isPhoneClient(s, clientId) &&
    s.clients[clientId]?.awaitsRecoveryKey === true
  );
}

/** Whether a paired phone is still to take the recovery key by itself, so nobody has to save it. */
export function isPhoneDueRecoveryKey(now = clock().getTime()): boolean {
  const s = readOAuthState();
  return Object.entries(s.clients).some(
    ([id, client]) =>
      client.awaitsRecoveryKey === true &&
      isPhoneClient(s, id) &&
      // Paired a moment ago, its sign-in not made yet, or signed in.
      ((s.grants?.[id]?.codeExpires ?? 0) >= now ||
        Object.values(s.refresh).some(
          (r) =>
            r.client === id && r.agent === undefined && isUsableRefresh(r, now)
        ))
  );
}

/** This phone keeps the key: its pairing is told it no more. */
export const recordRecoveryKeyKept = (clientId: string) =>
  updateOAuthState((s) => {
    const found = s.clients[clientId];
    if (found?.awaitsRecoveryKey === undefined) return s;
    const { awaitsRecoveryKey: _, ...client } = found;
    return { ...s, clients: { ...s.clients, [clientId]: client } };
  });

/** A satellite collector client is authorized only by the single-use satellite pairing proof (never phone or agent). */
export function isSatelliteClient(s: Stored, clientId: string): boolean {
  const client = s.clients[clientId];
  return client?.satellite === true && !isPhoneClient(s, clientId);
}

/** Setup completes only for a live, non-agent refresh belonging to a phone client. */
export function hasPairedPhone(
  now = clock().getTime(),
  oauthPath = SECRETS.oauth
) {
  const s = readOAuthStateAt(oauthPath);
  return Object.values(s.refresh).some(
    (r) =>
      (r.agent === undefined || r.agent === "") &&
      r.expires >= now &&
      (r.uses ?? 0) < 2 &&
      isPhoneClient(s, r.client)
  );
}

/** Whether an owner app (his phone, or the Mac app) can still reach this computer: the only places that list and sign out his kept sign-ins. */
export function hasPairedOwnerApp(
  now = clock().getTime(),
  oauthPath = SECRETS.oauth
) {
  const s = readOAuthStateAt(oauthPath);
  return Object.values(s.refresh).some(
    (r) =>
      r.agent === undefined &&
      isUsableRefresh(r, now) &&
      (isPhoneClient(s, r.client) || s.clients[r.client]?.macApp === true)
  );
}

/** An app's name as he reads it: the one it registered under, else its metadata document's host, else its id. */
const appNameOf = (s: Stored, id: string) =>
  s.clients[id]?.name ?? (URL.canParse(id) ? new URL(id).host : id);

/** Whether `client` is still paired: Life keeps it, or holds an unexpired refresh token for it. Its tokens are refused once not (`ownerTokens`). */
const isPairedIn = (s: Stored, client: string, now = clock().getTime()) =>
  Object.hasOwn(s.clients, client) ||
  Object.entries(s.grants ?? {}).some(
    ([id, g]) => (g.client ?? id) === client && g.codeExpires >= now
  ) ||
  Object.values(s.refresh).some((r) => r.client === client && r.expires >= now);

// One row per revocable client, even when several installations share a metadata URL.
function readPairings(now: number, oauthPath = SECRETS.oauth) {
  const s = readOAuthStateAt(oauthPath);
  const ids = [
    ...new Set([
      ...Object.keys(s.clients),
      ...Object.entries(s.grants ?? {}).map(([id, g]) => g.client ?? id),
      ...Object.values(s.refresh).map((r) => r.client),
    ]),
  ].filter((id) => isPairedIn(s, id, now));
  return ids.map((client) => {
    const live = Object.values(s.refresh).filter(
      (r) => r.client === client && r.expires >= now
    );
    // Any ordinary installation keeps the shared disconnect control visible.
    const agents = new Set(live.map((r) => r.agent));
    const agent = agents.has(undefined) ? undefined : [...agents].join(", ");
    // A used token is cut to its grace minute, so only the unused ones date a use.
    const last = Math.max(
      ...live
        .filter((r) => (r.uses ?? 0) === 0)
        .map((r) => r.expires - REFRESH_MS)
    );
    return {
      hasAccess: live.length > 0,
      app: {
        client,
        name: appNameOf(s, client),
        ...(agent !== undefined && agent !== "" ? { agent } : {}),
        isPhone: isPhoneClient(s, client),
        ...(s.clients[client]?.macApp ? { isMacApp: true as const } : {}),
        ...(isSatelliteClient(s, client) ? { isSatellite: true as const } : {}),
        ...(Number.isFinite(last)
          ? { lastUsedAt: new Date(last).toISOString() }
          : {}),
      },
    };
  });
}

export function readPairedApps(now = clock().getTime()) {
  return readPairings(now).map(({ app }) => app);
}

/** Connected apps excludes agents, phones, satellites and clients without a live refresh. */
export function readConnectedApps(
  now = clock().getTime(),
  oauthPath = SECRETS.oauth
) {
  return readPairings(now, oauthPath).flatMap(({ hasAccess, app }) => {
    const { agent, client, isPhone, isMacApp, isSatellite, name, lastUsedAt } =
      app;
    return !hasAccess || isPhone || isSatellite || agent !== undefined
      ? []
      : [
          {
            client,
            name,
            ...(isMacApp ? { isMacApp } : {}),
            usedAt: new Date(lastUsedAt ?? now),
          },
        ];
  });
}

/** The connected apps' pairings: the same app paired again is a new one, an agent under the same client is none. */
export function readAppPairingIds(
  now = clock().getTime(),
  oauthPath = SECRETS.oauth
): string[] {
  const apps = new Set(
    readConnectedApps(now, oauthPath).map(({ client }) => client)
  );
  return [
    ...new Set(
      Object.values(readOAuthStateAt(oauthPath).refresh)
        .filter(
          (r) => r.agent === undefined && r.expires >= now && apps.has(r.client)
        )
        .map((r) => r.pairingId ?? r.client)
    ),
  ];
}

/**
 * What became of the pairing codes, each told by when it runs out, never by the code: the one waiting to be typed
 * (`open`), the one `PAIRING_TRIES` wrong tries ended before its time (`locked`), and the one last used (`used`).
 */
export function readPairingCodeEnds(now = clock().getTime()): {
  lockedPairingExpiresAt?: string;
  openPairingExpiresAt?: string;
  usedPairingExpiresAt?: string;
} {
  const { pairing: p, usedPairingExpires: used } = readOAuthState();
  const end = p && p.expires >= now ? new Date(p.expires).toISOString() : "";
  return {
    ...(p && end !== ""
      ? p.tries >= PAIRING_TRIES
        ? { lockedPairingExpiresAt: end }
        : { openPairingExpiresAt: end }
      : {}),
    ...(used === undefined
      ? {}
      : { usedPairingExpiresAt: new Date(used).toISOString() }),
  };
}

export const isPairedClient = (client: string, now = clock().getTime()) =>
  isPairedIn(readOAuthState(), client, now);

export function isPairedOwnersApp(client: string) {
  const s = readOAuthState();
  return (
    isPairedIn(s, client, clock().getTime()) &&
    (isPhoneClient(s, client) || s.clients[client]?.macApp === true)
  );
}

/** Whether `client` is a currently paired phone OAuth client (not revoked, not an ordinary app). */
export function isPairedPhoneClient(
  client: string,
  now = clock().getTime()
): boolean {
  const s = readOAuthState();
  return isPairedIn(s, client, now) && isPhoneClient(s, client);
}

/**
 * His revoke of one paired app, the one writer of it: the app, its refresh tokens and the Mac-link ids its pairing
 * bound go at once. Open links close and the next call fails (`isPairedToken`). One owner change. Refused for an app not paired.
 */
export function revokePairedApp(
  client: string,
  allowedBy: string,
  from: OwnerChangeFrom
) {
  const { name, removed } = withOAuthState((s) => {
    if (!isPairedIn(s, client)) {
      const apps = readPairedApps().map((a) => `${a.client} (${a.name})`);
      throw notDone(
        `no paired app \`${client}\`. Paired apps: ${apps.join(", ") || "none"}.`
      );
    }
    const removed = endpointOwners(s, client);
    const next = withoutClients(s, removed);
    const pending = endpointsOf(s.pairing);
    if (
      [...removed].some((id) =>
        endpointsOf(s.clients[id]).some((endpoint) =>
          pending.includes(endpoint)
        )
      )
    ) {
      next.pairing = undefined;
    }
    return { next, result: { name: appNameOf(s, client), removed } };
  });
  const forgottenTokens: Record<string, string> = {};
  for (const id of removed) {
    const token = forgetRingingPhone(id);
    if (token !== undefined && token !== "") {
      forgottenTokens[id] = token;
    }
  }
  recordOwnerChange({
    act: "paired-app",
    allowedBy,
    from,
    ref: client,
    what: `revoked ${name}`,
  });
  return {
    client,
    forgottenTokens,
    name,
    removed: [...removed],
    revoked: true,
  };
}

const endpointsOf = (
  c: Pick<Stored["clients"][string], "phoneIds" | "macAppIds"> | undefined
) => [...(c?.phoneIds ?? []), ...(c?.macAppIds ?? [])];

// Older installations may have several registrations for one endpoint. Cut all its owners in the same write.
export function endpointOwners(
  s: Stored,
  client: string,
  proved: string[] = []
) {
  const endpoints = new Set([...endpointsOf(s.clients[client]), ...proved]);
  const owners = new Set([client]);
  if (endpoints.size === 0) return owners;
  for (const [id, c] of Object.entries(s.clients)) {
    if (endpointsOf(c).some((endpoint) => endpoints.has(endpoint)))
      owners.add(id);
  }
  return owners;
}

export function withoutClients(s: Stored, ids: Set<string>): Stored {
  const clients = Object.fromEntries(
    Object.entries(s.clients).filter(([id]) => !ids.has(id))
  );
  const grants = Object.fromEntries(
    Object.entries(s.grants ?? {}).filter(
      ([id, g]) =>
        !ids.has(g.client ?? id) &&
        (g.client === undefined || g.codeExpires >= clock().getTime())
    )
  );
  const removed = new Set<string>();
  for (const id of ids) {
    for (const endpoint of s.clients[id]?.phoneIds ?? []) removed.add(endpoint);
  }
  for (const c of Object.values(clients))
    for (const endpoint of c.phoneIds ?? []) removed.delete(endpoint);
  return {
    ...s,
    clients,
    grants,
    phoneIds: s.phoneIds?.filter((id) => !removed.has(id)),
    refresh: Object.fromEntries(
      Object.entries(s.refresh).filter(([, r]) => !ids.has(r.client))
    ),
  };
}

export function matchesGrant(
  s: Stored,
  client: string,
  claims: Record<string, unknown>,
  now: number
) {
  const pending =
    typeof claims.pairingId === "string"
      ? s.grants?.[claims.pairingId]
      : undefined;
  return (
    hasSingleKind(
      claims.agent,
      claims.phone,
      claims.macApp,
      claims.satellite
    ) &&
    (Object.hasOwn(s.clients, client)
      ? claims.pairingId === s.grants?.[client]?.id
      : (pending?.client === client && pending.codeExpires >= now) ||
        hasRefresh(s, client, claims, now)) &&
    (claims.phone === true) === isPhoneClient(s, client) &&
    (claims.macApp === true) === (s.clients[client]?.macApp === true) &&
    (claims.satellite === true) === (s.clients[client]?.satellite === true)
  );
}

function hasRefresh(
  s: Stored,
  client: string,
  claims: Record<string, unknown>,
  now: number
) {
  return Object.values(s.refresh).some(
    (r) =>
      r.client === client &&
      r.expires >= now &&
      r.agent === claims.agent &&
      r.pairingId === claims.pairingId
  );
}

export function isPairedToken(
  client: string,
  claims: Record<string, unknown>,
  s = readOAuthState()
) {
  const now = clock().getTime();
  return (
    matchesGrant(s, client, claims, now) && hasRefresh(s, client, claims, now)
  );
}
