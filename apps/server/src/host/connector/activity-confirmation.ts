import { clock } from "../../core/clock";
import { hostPlatform } from "../platform/host-platform";
import { needsActivityProof, stageActivityProof } from "./activity-direct";
import { connectorOrigin, phonePairProblemOf } from "./connector-http";
import type { Stored } from "./oauth-store";
import {
  PAIRING_MS,
  readOAuthState,
  REFRESH_MS,
  withOAuthState,
} from "./oauth-store";

/** Only a direct iPhone needs this scan. A client name is a display hint, never phone authority. */
export function directIPhoneOf(s: Stored, clientId: string) {
  const client = s.clients[clientId];
  const grant = s.grants?.[clientId]?.id;
  // Without an immutable grant id, an old client id alone cannot distinguish re-pairing.
  if (
    !hostPlatform.phoneNeedsReachableAddress ||
    grant === undefined ||
    grant === "" ||
    client?.phone !== true ||
    client.name !== "Life for iPhone" ||
    (client.phoneIds?.length ?? 0) > 0 ||
    client.macApp === true ||
    client.satellite === true
  )
    return undefined;
  const now = clock().getTime();
  const live = Object.values(s.refresh).filter(
    (r) =>
      r.client === clientId &&
      r.pairingId === grant &&
      r.agent === undefined &&
      r.expires >= now &&
      (r.uses ?? 0) < 2
  );
  if (!live.length) return undefined;
  const origin = connectorOrigin();
  if (
    origin === undefined ||
    phonePairProblemOf(origin, { windows: true, hasMacLink: false }) !== null
  )
    return undefined;
  const last = Math.max(
    ...live
      .filter((r) => (r.uses ?? 0) === 0)
      .map((r) => r.expires - REFRESH_MS)
  );
  return {
    grant,
    origin: origin.replace(/\/+$/, ""),
    ...(Number.isFinite(last)
      ? { lastUsedAt: new Date(last).toISOString() }
      : {}),
  };
}

/** A read-only hint. Issuance and confirmation independently recheck the grant under the OAuth lock. */
export function readActivityConfirmations() {
  if (!hostPlatform.phoneNeedsReachableAddress) return [];
  try {
    const s = readOAuthState();
    const phones = [];
    for (const clientId of Object.keys(s.clients)) {
      const phone = directIPhoneOf(s, clientId);
      if (!phone) continue;
      const required = needsActivityProof(phone.grant);
      if (required === undefined) return undefined;
      if (required) phones.push({ clientId, lastUsedAt: phone.lastUsedAt });
    }
    return phones;
  } catch {
    // A failed read must not look like the last phone just finished scanning.
    return undefined;
  }
}

/** Only used by the local setup QR renderer. This is never an OAuth pairing code. */
export function issueActivityConfirmation(clientId: string) {
  return withOAuthState((s) => {
    const phone = directIPhoneOf(s, clientId);
    const pending =
      phone && stageActivityProof(phone.grant, phone.origin, PAIRING_MS);
    if (!phone || !pending) return { result: undefined };
    const link = new URLSearchParams({
      origin: phone.origin,
      clientId,
      activityProof: pending.activityProof,
    });
    return {
      result: {
        link: `life://activity-confirm?${link}`,
        expiresAt: new Date(pending.pendingUntil).toISOString(),
      },
    };
  });
}
