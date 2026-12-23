import { HOUR } from "../../core/clock";
import type { StoreShape } from "../../core/sqlite";
import {
  ARCHIVE,
  incomingArchived,
  newestArchived,
  readArchivedMessageAt,
} from "../archive/archived";
import {
  bridgeStampOf,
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

type Portals = Map<string, NonNullable<ChatOpenFacts["portal"]>>;
/** Each bridge's portals as last read well, and its database's stamp then. */
const portalReads = new Map<string, { stamp: string; rooms: Portals }>();

/**
 * A bridge's portals by room, read whole again only once its database moved (`bridgeStampOf`: a list page asks one per
 * row); none for a bridge not on this Mac. A read that fails keeps the last good rows and is tried again; undefined
 * while there are none.
 */
function portalsByRoom(bridge: string, bridges: string): Portals | undefined {
  const key = `${bridges}/${bridge}`;
  const kept = portalReads.get(key);
  try {
    const stamp = bridgeStampOf(bridge, bridges);
    if (kept?.stamp === stamp) {
      return kept.rooms;
    }
    const rooms = new Map(readPortalRows(bridge, bridges));
    portalReads.set(key, { rooms, stamp });
    return rooms;
  } catch {
    return kept?.rooms;
  }
}

/**
 * A bridged room's portal (its own id on the network, the other person's id and that ghost's identifiers); none for a
 * room the bridge has no portal for, or a bridge not on this Mac or never read.
 */
export function portalOf(bridge: string, room: string, bridges = BRIDGES) {
  return portalsByRoom(bridge, bridges)?.get(room);
}

/**
 * What the bridge's own record says of a room: a group (a portal with no one other person) or a 1:1; undefined with no
 * portal for it. A record never yet read says group: no room is a private chat on a failed read.
 */
export function recordedGroupOf(
  bridge: string,
  room: string,
  bridges = BRIDGES
) {
  const rooms = portalsByRoom(bridge, bridges);
  if (!rooms) {
    return true;
  }
  const portal = rooms.get(room);
  return portal && (portal.other ?? "") === "";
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
      (db) =>
        db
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
          ),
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
    onMap: network.onMap,
    activity: { saved: `${label} conversation` },
    messageAt: (id) => readArchivedMessageAt(name, id),
    name,
    newest: () => newestBridged(name),
    pictures: () =>
      isBridgeAdded(name)
        ? [...ghostPicturesOf(name), ...chatPicturesOf(name)]
        : [],
    isPortalGroup: (room) => recordedGroupOf(name, room) === true,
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
