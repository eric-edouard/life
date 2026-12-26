import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { forgetRingingPhone } from "../../agent-service-reads/reminder-ringing";
import { clock, DAY, MIN } from "../../core/clock";
import { withSyncLock } from "../../core/lock";
import { notDone } from "../../core/refused";
import { SECRETS, writePrivate, writeSecret } from "../../core/secret";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { recordOwnerChange } from "../health/owner-changes";

// File-backed OAuth state (`SECRETS.oauth`): paired apps, refresh grants, signing key and Mac-link phone ids.
// Shared by the HTTP OAuth issuer (`host/http/oauth.ts`) and non-HTTP host callers without crossing up into `host/http/`.

export const Stored = z.object({
  clients: z.record(
    z.string(),
    z.object({
      name: z.string(),
      /** Native-phone authorization from the QR-only proof, never the displayed code. */
      phone: z.literal(true).optional(),
      // Existing Mac-link proof: its endpoint ids remain transport authorization; revoking the client drops them.
      phoneIds: z.array(z.string()).optional(),
      redirects: z.array(z.string()),
      /** Least-privilege satellite collector authorization from single-use satellite proof, never an ordinary code. */
      satellite: z.literal(true).optional(),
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
      satelliteProofHash: z.string().optional(),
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
  // When the code last used would have run out, never the code: it tells the phone that showed it that it was used.
  usedPairingExpires: z.number().optional(),
});
export type Stored = z.infer<typeof Stored>;

/** How long a refresh token lives unused: each use makes a new one, so an app stays paired while it is used. */
export const REFRESH_MS = 90 * DAY;
/** How many wrong codes end the one waiting. */
export const PAIRING_TRIES = 5;
/** Max unauthenticated `/oauth2/register` pending entries persisted across gateway restarts. */
export const MAX_PENDING_CLIENTS = 20;
/** Short TTL for persisted pending `/oauth2/register` entries (DoS-bounded). */
export const PENDING_CLIENT_TTL_MS = 15 * MIN;
/** Separate capped file for pending `/oauth2/register` entries; never contends on `oauth.lock` and never enters exports. */
export const PENDING_OAUTH_PATH = SECRETS.oauthPending;

export const MoveOAuthHandoff = z.object({
  clients: z.record(
    z.string(),
    z.object({
      name: z.string(),
      redirects: z.array(z.string()),
    })
  ),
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
export type MoveOAuthHandoff = z.infer<typeof MoveOAuthHandoff>;

const PendingStore = z.record(
  z.string(),
  z.object({
    expires: z.number(),
    name: z.string(),
    redirects: z.array(z.string()),
  })
);
type PendingStore = z.infer<typeof PendingStore>;

const readOAuthStateAt = (oauthPath: string): Stored =>
  existsSync(oauthPath)
    ? Stored.parse(JSON.parse(readFileSync(oauthPath, "utf8")))
    : { clients: {}, refresh: {} };

export const readOAuthState = (): Stored => readOAuthStateAt(SECRETS.oauth);

function withOAuthStateAt<T>(
  oauthPath: string,
  change: (s: Stored) => { next?: Stored; result: T }
): T {
  mkdirSync(dirname(oauthPath), { mode: 0o700, recursive: true });
  return withSyncLock(`${oauthPath}.lock`, () => {
    const { next, result } = change(readOAuthStateAt(oauthPath));
    if (next) {
      const text = `${JSON.stringify(next, null, 2)}\n`;
      if (oauthPath === SECRETS.oauth) {
        writeSecret("oauth", text);
      } else {
        writePrivate(oauthPath, text);
      }
    }
    return result;
  });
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

const isProbeClient = (clientId: string, client?: { name?: string }): boolean =>
  clientId.startsWith("probe") ||
  client?.name?.toLowerCase() === "probe" ||
  client?.name?.toLowerCase().startsWith("life-probe") === true;

/**
 * Extracts authorized non-phone, non-probe OAuth clients and live refresh hashes for the encrypted move-only handoff.
 * Never exports signing keys, pairing codes, phone trust, or `phoneIds`.
 */
export function exportMoveOAuthHandoff(
  now = clock().getTime(),
  oauthPath = SECRETS.oauth
): MoveOAuthHandoff {
  const s = readOAuthStateAt(oauthPath);
  const clients: MoveOAuthHandoff["clients"] = {};
  for (const [id, c] of Object.entries(s.clients)) {
    if (
      isPhoneClient(s, id) ||
      isSatelliteClient(s, id) ||
      isProbeClient(id, c)
    ) {
      continue;
    }
    clients[id] = { name: c.name, redirects: [...c.redirects] };
  }
  const refresh: MoveOAuthHandoff["refresh"] = {};
  for (const [hash, r] of Object.entries(s.refresh)) {
    if (r.expires < now || (r.uses ?? 0) >= 2) {
      continue;
    }
    if (
      isPhoneClient(s, r.client) ||
      isSatelliteClient(s, r.client) ||
      isProbeClient(r.client, s.clients[r.client])
    ) {
      continue;
    }
    refresh[hash] = {
      ...(r.agent !== undefined ? { agent: r.agent } : {}),
      client: r.client,
      expires: r.expires,
      ...(r.uses !== undefined ? { uses: r.uses } : {}),
    };
  }
  return { clients, refresh };
}

/**
 * Merges non-phone OAuth clients and active refresh hashes from an encrypted move-only handoff into destination
 * `oauth-store` via its locked writer, preserving destination signing `key`, `phoneIds`, and phone trust untouched.
 */
export function mergeMoveOAuthHandoff(
  handoff: MoveOAuthHandoff,
  now = clock().getTime(),
  oauthPath = SECRETS.oauth
): { clientsMerged: number; refreshMerged: number } {
  return withOAuthStateAt(oauthPath, (s) => {
    const nextClients = { ...s.clients };
    let clientsMerged = 0;
    for (const [id, c] of Object.entries(handoff.clients)) {
      if (
        isPhoneClient(s, id) ||
        isSatelliteClient(s, id) ||
        isProbeClient(id, c)
      ) {
        continue;
      }
      if (!(id in nextClients)) {
        nextClients[id] = { name: c.name, redirects: [...c.redirects] };
        clientsMerged += 1;
      }
    }
    const nextRefresh = { ...s.refresh };
    let refreshMerged = 0;
    for (const [hash, r] of Object.entries(handoff.refresh)) {
      if (r.expires < now || (r.uses ?? 0) >= 2) {
        continue;
      }
      if (
        isPhoneClient(s, r.client) ||
        isSatelliteClient(s, r.client) ||
        isProbeClient(
          r.client,
          handoff.clients[r.client] ?? s.clients[r.client]
        )
      ) {
        continue;
      }
      if (!(hash in nextRefresh)) {
        nextRefresh[hash] = {
          ...(r.agent !== undefined ? { agent: r.agent } : {}),
          client: r.client,
          expires: r.expires,
          ...(r.uses !== undefined ? { uses: r.uses } : {}),
        };
        refreshMerged += 1;
      }
    }
    if (clientsMerged === 0 && refreshMerged === 0) {
      return { result: { clientsMerged: 0, refreshMerged: 0 } };
    }
    return {
      next: {
        ...s,
        clients: nextClients,
        refresh: nextRefresh,
      },
      result: { clientsMerged, refreshMerged },
    };
  });
}

function readPendingRaw(path: string): PendingStore {
  if (!existsSync(path)) {
    return {};
  }
  try {
    return PendingStore.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return {};
  }
}

/** Reads unexpired pending `/oauth2/register` clients from the dedicated capped file. */
export function readPendingOAuthClients(
  now = clock().getTime(),
  path = PENDING_OAUTH_PATH
): Record<string, { name: string; redirects: string[] }> {
  const raw = readPendingRaw(path);
  const live: Record<string, { name: string; redirects: string[] }> = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (entry.expires >= now) {
      live[id] = { name: entry.name, redirects: entry.redirects };
    }
  }
  return live;
}

/**
 * Persists one pending `/oauth2/register` client under its own lock (`${path}.lock`, never `oauth.lock`),
 * pruning expired entries and capping at `MAX_PENDING_CLIENTS` (oldest evicted first).
 */
export function savePendingOAuthClient(
  id: string,
  client: { name: string; redirects: string[] },
  now = clock().getTime(),
  path = PENDING_OAUTH_PATH
): void {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  withSyncLock(`${path}.lock`, () => {
    const raw = readPendingRaw(path);
    const liveEntries = Object.entries(raw).filter(
      ([key, entry]) => key !== id && entry.expires >= now
    );
    liveEntries.push([
      id,
      {
        expires: now + PENDING_CLIENT_TTL_MS,
        name: client.name,
        redirects: [...client.redirects],
      },
    ]);
    const capped = liveEntries.slice(-MAX_PENDING_CLIENTS);
    writePrivate(
      path,
      `${JSON.stringify(Object.fromEntries(capped), null, 2)}\n`
    );
  });
}

/** Removes a paired or spent pending `/oauth2/register` client under its own lock. */
export function deletePendingOAuthClient(
  id: string,
  path = PENDING_OAUTH_PATH
): void {
  if (!existsSync(path)) {
    return;
  }
  withSyncLock(`${path}.lock`, () => {
    const raw = readPendingRaw(path);
    if (!(id in raw)) {
      return;
    }
    const { [id]: _, ...rest } = raw;
    writePrivate(path, `${JSON.stringify(rest, null, 2)}\n`);
  });
}

/** Changes the state as it is on disk now (under the cross-process lock), for its owner only. */
export const updateOAuthState = (change: (s: Stored) => Stored) =>
  withOAuthState((s) => ({ next: change(s), result: undefined }));

/** The name an app registered under (its `client_name`), or undefined for a client Life doesn't keep. */
export const clientNameOf = (clientId: string) =>
  readOAuthState().clients[clientId]?.name;

/** Whether `id` is a phone that proved a pairing code: no other endpoint id is piped a byte (mac-link.ts). */
export function isPairedPhone(id: string) {
  return readOAuthState().phoneIds?.includes(id) === true;
}

/** A phone client is authorized by a native --link code or its existing proved Mac-link endpoints. */
export function isPhoneClient(s: Stored, clientId: string): boolean {
  const client = s.clients[clientId];
  return (
    client?.phone === true ||
    client?.phoneIds?.some((id) => s.phoneIds?.includes(id)) === true
  );
}

/** A satellite collector client is authorized only by the single-use satellite pairing proof (never phone or agent). */
export function isSatelliteClient(s: Stored, clientId: string): boolean {
  const client = s.clients[clientId];
  return client?.satellite === true && !isPhoneClient(s, clientId);
}

/** Setup completes only for a live, non-agent refresh belonging to a phone client. */
export function hasPairedPhone(now = clock().getTime()) {
  const s = readOAuthState();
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
 * (none for a plain app), whether it has native-phone or existing Mac-link phone authorization, and when it last asked
 * for its tokens (about hourly while in use; none for one that holds no live refresh token).
 */
export function readPairedApps(now = clock().getTime()) {
  const s = readOAuthState();
  const ids = [
    ...new Set([
      ...Object.keys(s.clients),
      ...Object.values(s.refresh).map((r) => r.client),
    ]),
  ].filter((id) => isPairedIn(s, id, now));
  return ids.map((client) => {
    const live = Object.values(s.refresh).filter(
      (r) => r.client === client && r.expires >= now
    );
    const agent = live.find((r) => r.agent)?.agent;
    // A used token is cut to its grace minute, so only the unused ones date a use.
    const last = Math.max(
      ...live
        .filter((r) => (r.uses ?? 0) === 0)
        .map((r) => r.expires - REFRESH_MS)
    );
    return {
      client,
      name: appNameOf(s, client),
      ...(agent ? { agent } : {}),
      isPhone: isPhoneClient(s, client),
      ...(isSatelliteClient(s, client) ? { isSatellite: true as const } : {}),
      ...(Number.isFinite(last)
        ? { lastUsedAt: new Date(last).toISOString() }
        : {}),
    };
  });
}

/**
 * The apps he connected that can still read, neither his phone nor an agent, each with when it last came back for a new
 * token. One whose tokens all ran out is left out: it can't read, and whether it was an agent is no longer known.
 */
export function readConnectedApps(now = clock().getTime()) {
  const live = Object.values(readOAuthState().refresh).filter(
    (r) => r.expires >= now
  );
  return readPairedApps(now).flatMap(
    ({ agent, client, isPhone, isSatellite, name }) => {
      const mine = live.filter((r) => r.client === client);
      // One already used only lives out its minute: its end says nothing of when it was made.
      const made = mine
        .filter((r) => (r.uses ?? 0) === 0)
        .map((r) => r.expires - REFRESH_MS);
      return isPhone || isSatellite || agent !== undefined || mine.length === 0
        ? []
        : [
            {
              client,
              name,
              usedAt: new Date(made.length > 0 ? Math.max(...made) : now),
            },
          ];
    }
  );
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
 * bound go at once, so its access tokens are refused from the next call (`isPairedClient`) and its phone's link from
 * the next connection; one owner change. Refused for an app not paired.
 */
export function revokePairedApp(
  client: string,
  allowedBy: string,
  from: OwnerChangeFrom
) {
  const name = withOAuthState((s) => {
    if (!isPairedIn(s, client)) {
      const apps = readPairedApps().map((a) => `${a.client} (${a.name})`);
      throw notDone(
        `no paired app \`${client}\`. Paired apps: ${apps.join(", ") || "none"}.`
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
  forgetRingingPhone(client);
  recordOwnerChange({
    act: "paired-app",
    allowedBy,
    from,
    ref: client,
    what: `revoked ${name}`,
  });
  return { client, name, revoked: true };
}
