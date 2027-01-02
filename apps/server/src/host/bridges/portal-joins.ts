import { join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { SourceName } from "../../core/source-name";
import { isoDateTime } from "../../records/fields";

// Portal joins (glossary): the gate on Life's own joins of the bridged rooms he is only invited to. `chat-sync` joins
// them, and a bridge's config carries a double-puppet secret (which joins them too), only once the one-room join proof
// passed (`passedAt`, no `failedWhy`). No file means no join, ever. A card's send joins its one room whatever this says.
// A leaf: `chat-sync` and the bridges' config both read it, and neither imports the other.

/** The gate, in the state folder: written whole by its one writer, `recordPortalJoinProof`. */
export const PORTAL_JOINS = join(LIFE_STATE_DIR, "portal-joins.json");

export const PortalJoins = z
  .object({
    /** The networks double puppeting is on for, one at a time. */
    doublePuppet: z.array(SourceName),
    failedWhy: z.string().min(1).nullable(),
    passedAt: isoDateTime.nullable(),
    /** The rooms the proof joined, by hand, one at a time. */
    proofRooms: z.array(z.string().min(1)),
  })
  .strict();
export type PortalJoins = z.infer<typeof PortalJoins>;

/** The network double puppeting starts on when the proof passes: the rest are widened one at a time by hand. */
export const DOUBLE_PUPPET_FIRST: SourceName = "linkedin";

const NONE: PortalJoins = {
  doublePuppet: [],
  failedWhy: null,
  passedAt: null,
  proofRooms: [],
};

/** The gate as written; none (no proof yet) when the file is absent or unreadable. */
export function readPortalJoins(path = PORTAL_JOINS): PortalJoins {
  const parsed = PortalJoins.safeParse(readJson(path));
  return parsed.success ? parsed.data : NONE;
}

/** Whether Life may join his invited portals: the proof passed and nothing failed since. */
export const isPortalJoinGateOpen = (g: PortalJoins) =>
  g.passedAt !== null && g.failedWhy === null;

/** The networks double puppeting is on for now, in one order: what the bridges are given of the gate. */
export const doublePuppetedOf = (g: PortalJoins): SourceName[] =>
  isPortalJoinGateOpen(g) ? [...g.doublePuppet].toSorted() : [];

/** One change of the gate, by hand (`bun life chat-sync join-proof|double-puppet`). */
export type PortalJoinChange =
  | { kind: "proof-room"; room: string }
  | { at: string; kind: "pass" }
  | { kind: "fail"; why: string }
  | { kind: "double-puppet"; network: SourceName; on: boolean };

/** The gate after `c`: a pass opens it with double puppeting on the networks already listed, else `DOUBLE_PUPPET_FIRST` alone; a fail closes it and turns double puppeting off everywhere. */
export function portalJoinsAfter(
  g: PortalJoins,
  c: PortalJoinChange
): PortalJoins {
  switch (c.kind) {
    case "proof-room":
      return g.proofRooms.includes(c.room)
        ? g
        : { ...g, proofRooms: [...g.proofRooms, c.room] };
    case "pass":
      return {
        ...g,
        doublePuppet:
          g.doublePuppet.length > 0 ? g.doublePuppet : [DOUBLE_PUPPET_FIRST],
        failedWhy: null,
        passedAt: c.at,
      };
    case "fail":
      return { ...g, doublePuppet: [], failedWhy: c.why, passedAt: null };
    case "double-puppet": {
      const rest = g.doublePuppet.filter((n) => n !== c.network);
      return { ...g, doublePuppet: c.on ? [...rest, c.network] : rest };
    }
  }
  throw new Error("unreachable");
}

/** The one writer of `portal-joins.json`: applies `c` and writes the gate whole; answers it. */
export function recordPortalJoinProof(
  c: PortalJoinChange,
  path = PORTAL_JOINS
) {
  const next = portalJoinsAfter(readPortalJoins(path), c);
  writeJson(path, next);
  return next;
}
