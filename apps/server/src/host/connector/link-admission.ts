import { liveProof } from "./oauth-store";
import type { Stored } from "./oauth-store";

export { linkChecks } from "./oauth-store";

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
