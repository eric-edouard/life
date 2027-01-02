import type { Database } from "bun:sqlite";

import { digest } from "../../core/hash";

/**
 * Deterministic fingerprint of the open Synapse database from its earliest published event (`stream_ordering <= published`).
 * Returns `undefined` when no published event exists yet.
 */
function homeserverIdOf(hs: Database, published: number): string | undefined {
  if (published <= 0) {
    return undefined;
  }
  const first = hs
    .query<{ id: string; room: string; ts: number }, [number]>(
      "select event_id as id, room_id as room, origin_server_ts as ts from events where stream_ordering <= ? order by stream_ordering asc limit 1"
    )
    .get(published);
  return first
    ? digest("sha256", `${first.id}\0${first.room}\0${first.ts}`, 32)
    : undefined;
}

/** Reads Synapse's newest/published positions, detects generation changes, and throws on same-gen cursor regression. */
export function readSynapseGeneration(
  hs: Database,
  {
    after,
    homeserverId,
    label,
  }: { after: number; homeserverId: string | undefined; label: string }
) {
  const newest =
    hs
      .query<{ n: number | null }, []>(
        "select max(stream_ordering) as n from events"
      )
      .get()?.n ?? 0;
  // Synapse allocates numbers before commit and publishes positions only through finished writes, so a later
  // room's event can show first: the cursor never passes the published one.
  const published =
    hs
      .query<{ n: number | null }, []>(
        "select stream_id as n from stream_positions where stream_name = 'events' and instance_name = 'master'"
      )
      .get()?.n ?? newest;
  const hsId = homeserverIdOf(hs, published);
  const pastNewest = () => {
    throw new Error(
      `${label}: copied past the homeserver's newest event (${after} > ${newest}): was its database made again?`
    );
  };
  if (hsId === undefined) {
    if (newest > 0 && after > newest) pastNewest();
    return {
      homeserverId: undefined,
      isGenerationChange: false,
      newest,
      published,
    };
  }
  const isGenerationChange =
    homeserverId === undefined ? after > newest : homeserverId !== hsId;
  if (!isGenerationChange && after > newest) pastNewest();
  return { homeserverId: hsId, isGenerationChange, newest, published };
}
