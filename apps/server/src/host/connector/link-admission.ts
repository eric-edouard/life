import { clock } from "../../core/clock";
import type { Stored } from "./oauth-store";

export const PAIRING_TRIES = 5;
export const linkChecks = new Set<(state: Stored) => void>();

export function liveProof(s: Stored) {
  const p = s.pairing;
  return p && p.expires >= clock().getTime() && p.tries < PAIRING_TRIES
    ? p
    : undefined;
}

/** A provisional connection follows its proof into the successful sign-in, never into another pairing. */
export function linkGrant(s: Stored, id: string) {
  const p = liveProof(s);
  if (p?.phoneIds?.includes(id) === true || p?.macAppIds?.includes(id) === true)
    return p.id ?? p.hash;
  for (const [client, c] of Object.entries(s.clients)) {
    if (
      (c.macApp && c.macAppIds?.includes(id) === true) ||
      (c.phoneIds?.includes(id) === true && s.phoneIds?.includes(id) === true)
    )
      return s.grants?.[client]?.id ?? client;
  }
  return undefined;
}
