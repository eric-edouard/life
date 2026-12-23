import { clock, HOUR } from "../../core/clock";
import type { StoreShape } from "../../core/sqlite";
import {
  ARCHIVE,
  incomingArchived,
  newestArchived,
  readArchivedMessageAt,
} from "../archive/archived";
import {
  BRIDGES,
  chatPicturesOf,
  ghostPicturesOf,
  homeserverRoomOf,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import { isBridgeAdded } from "../matrix/matrix-login";
import { matrixSend } from "../matrix/matrix-send";
import type { Descriptor, Newest } from "../shared/contract";
import type { ChatOpenFacts, Network } from "../shared/networks";
import { copyBridged } from "./bridged-copy";
import { readBridged, readEndedBridgedCalls } from "./bridged-reads";

// Bridged network portal lookups and source descriptor (`bridgedSource`); archive copying lives in `bridged-copy.ts`.

/** The bridge's portals by the network's own id (`portalsOf`), and with their ghosts (`portalOf`). */
export const BRIDGE_PORTAL_IGID_SHAPE: StoreShape = {
  portal: ["metadata", "mxid", "other_user_id"],
};
export const BRIDGE_PORTAL_FACTS_SHAPE: StoreShape = {
  ghost: ["id", "identifiers", "bridge_id"],
  portal: ["mxid", "id", "other_user_id", "bridge_id"],
};

/**
 * The bridge's chats by the network's own id for them (Instagram's `igid`): each one's room and, for a one-to-one,
 * the other person's id as the bridge writes it. None when the bridge was never added on this Mac.
 */
export function portalsOf(bridge: string, bridges = BRIDGES) {
  return new Map(
    withBridgeDb(
      bridge,
      (db) =>
        db
          .query<{ igid: string; other: string | null; room: string }, []>(
            `select cast(json_extract(metadata, '$.igid') as text) as igid, mxid as room, other_user_id as other from portal
            where mxid is not null and json_extract(metadata, '$.igid') is not null`
          )
          .all()
          .map((p) => [p.igid, { other: p.other, room: p.room }] as const),
      BRIDGE_PORTAL_IGID_SHAPE,
      bridges
    )
  );
}

/** How long a bridge's portals are read whole for its open links: a list page asks one per row. */
const PORTALS_FRESH_MS = 60_000;
const portalReads = new Map<
  string,
  { at: number; rooms: Map<string, NonNullable<ChatOpenFacts["portal"]>> }
>();

/**
 * A bridged room's portal (its own id on the network, the other person's id and that ghost's identifiers), the bridge's
 * portals read whole at most once a minute; none for a room it has no portal for, or a bridge not on this Mac.
 */
export function portalOf(
  bridge: string,
  room: string,
  now = clock().getTime(),
  bridges = BRIDGES
) {
  const key = `${bridges}/${bridge}`;
  const kept = portalReads.get(key);
  if (kept && now - kept.at < PORTALS_FRESH_MS) {
    return kept.rooms.get(room);
  }
  const rooms = new Map(portalRowsOf(bridge, bridges));
  portalReads.set(key, { at: now, rooms });
  return rooms.get(room);
}

/** Whether the bridge's own record names a room a group: a portal with no one other person. False for a 1:1, and for a room it has no portal for. */
export function isPortalGroup(bridge: string, room: string, bridges = BRIDGES) {
  const portal = portalOf(bridge, room, undefined, bridges);
  return portal !== undefined && (portal.other ?? "") === "";
}

/** A bridge's portals by room; none from one that can't be read: its chats open at the app's root, and a page is still read. */
function portalRowsOf(bridge: string, bridges: string) {
  try {
    return readPortalRows(bridge, bridges);
  } catch {
    return [];
  }
}

/** A ghost may have JSON null instead of a list. A bad field affects only this ghost's optional identifiers. */
const identifiersOf = (raw: string | null): string[] => {
  if (raw === null || raw === "") {
    return [];
  }
  try {
    const values: unknown = JSON.parse(raw);
    return Array.isArray(values)
      ? values.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
};

function readPortalRows(bridge: string, bridges: string) {
  return (
    withBridgeDb(
      bridge,
      (db) => {
        try {
          return db
            .query<
              {
                id: string;
                identifiers: string | null;
                other: string | null;
                room: string;
              },
              []
            >(
              `select p.mxid as room, p.id as id, p.other_user_id as other, g.identifiers as identifiers from portal p
              left join ghost g on g.id = p.other_user_id and g.bridge_id = p.bridge_id where p.mxid is not null`
            )
            .all()
            .map(
              (p) =>
                [
                  p.room,
                  {
                    id: p.id,
                    identifiers: identifiersOf(p.identifiers),
                    other: p.other,
                  },
                ] as const
            );
        } catch {
          // A bridge on another schema: its chats open at the app's root.
          return [];
        }
      },
      BRIDGE_PORTAL_FACTS_SHAPE,
      bridges
    ) ?? []
  );
}

export const newestBridged = (name: Network["name"], dir = ARCHIVE): Newest =>
  newestArchived(name, "select max(at) as at from messages", dir);

/** A bridged network as a source: its archive's copy, its reading and newest. */
export const bridgedSource = (network: Network): Descriptor => {
  const { appOpenUrl, chatLinkOf, chatOpenOf, label, name } = network;
  return {
    appOpenUrl,
    bridge: network,
    capturesOnItsOwn: true,
    chatLinkOf,
    ...(chatOpenOf
      ? {
          chatOpenOf: (c: ChatOpenFacts) =>
            chatOpenOf({ ...c, portal: portalOf(name, c.chat) }),
        }
      : {}),
    incoming: (from?: number) => incomingArchived(name, "eventId", from),
    integration: network.integration,
    kind: "chat",
    label,
    messageAt: (id) => readArchivedMessageAt(name, id),
    name,
    newest: () => newestBridged(name),
    pictures: () =>
      isBridgeAdded(name)
        ? [...ghostPicturesOf(name), ...chatPicturesOf(name)]
        : [],
    isPortalGroup: (room) => isPortalGroup(name, room),
    portalHandleOf: (room) => portalOf(name, room)?.other ?? undefined,
    ...(network.reach ? { reach: network.reach } : {}),
    read: (since, before) => readBridged(network, since, before),
    ...("callOf" in network
      ? {
          readEnded: (since: Date, through: Date) =>
            readEndedBridgedCalls(network, since, through),
        }
      : {}),
    // A chat the bridge copied is its room; one an earlier import or export copied is not the bridge's.
    send: matrixSend(name, {
      roomOf: homeserverRoomOf,
    }),
    silentAfter: 72 * HOUR,
    store: {
      copies: "messages",
      copy: () => copyBridged(name),
      deleted: {},
    },
  };
};
