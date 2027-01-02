import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { withSyncLock } from "../../core/lock";
import { SECRETS, writePrivate } from "../../core/secret";
import type { Stored } from "./oauth-store";
import {
  isPhoneClient,
  isSatelliteClient,
  isUsableRefresh,
  readOAuthStateAt,
  withOAuthStateAt,
} from "./oauth-store";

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
      macApp: z.boolean().optional(),
      name: z.string(),
      redirects: z.array(z.string()),
    })
  ),
  refresh: z.record(
    z.string(),
    z.object({
      macApp: z.boolean().optional(),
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

const isProbeClient = (clientId: string, client?: { name?: string }): boolean =>
  clientId.startsWith("probe") ||
  client?.name?.toLowerCase() === "probe" ||
  client?.name?.toLowerCase().startsWith("life-probe") === true;

const isMovableOAuthClient = (
  s: Stored,
  id: string,
  client?: { macApp?: boolean; name?: string }
): boolean =>
  !(
    client?.macApp === true ||
    isPhoneClient(s, id) ||
    s.clients[id]?.macApp === true ||
    isSatelliteClient(s, id) ||
    isProbeClient(id, client ?? s.clients[id])
  );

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
    if (!isMovableOAuthClient(s, id, c)) {
      continue;
    }
    clients[id] = { name: c.name, redirects: [...c.redirects] };
  }
  const refresh: MoveOAuthHandoff["refresh"] = {};
  for (const [hash, r] of Object.entries(s.refresh)) {
    if (!isUsableRefresh(r, now) || !isMovableOAuthClient(s, r.client)) {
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
      if (!isMovableOAuthClient(s, id, c)) {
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
      if (!isUsableRefresh(r, now)) {
        continue;
      }
      if (
        s.grants?.[r.client] ||
        r.macApp === true ||
        !isMovableOAuthClient(s, r.client, handoff.clients[r.client])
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
