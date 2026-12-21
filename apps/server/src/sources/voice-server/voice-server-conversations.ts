import { DAY } from "../../core/clock";
import type { Store } from "./voice-store";
import type { VoiceTurn, VoiceTurnRow } from "./voice-turns";
import { LIVE, nameOf, voiceTurnOf } from "./voice-turns";

// The live conversations Life lists by who spoke or when, each with what its label needs (`conversationLabel`).

export interface LiveConversationRef {
  endedAt: string;
  id: string;
  startedAt: string;
  state: string;
}

/** Whether conversation `id` is present in the store and live (not dictation, silence or retired), plus its state. */
export const conversationMetaOf = (
  store: Store,
  id: string
): { id: string; isLive: boolean; state: string } | null => {
  const row = store.db
    .query<
      { id: string; kind: string; state: string; successor: string | null },
      [string]
    >("select id, kind, successor, state from conversations where id = ?")
    .get(id);
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    isLive:
      row.successor === null &&
      (row.kind === "conversation" || row.kind === "imported"),
    state: row.state,
  };
};

/**
 * The most recent live conversation (`LIVE`: never dictation, silence or retired) that started at or before `at` and
 * ended within `maxAgeMs` before `at` (default 24 h: covers same-day and midnight-crossing speech before nightly
 * units exist). Compares instants numerically (`Date.parse`) so offsets and midnight edges stay exact.
 */
export function latestLiveConversationBefore(
  store: Store,
  at: string,
  {
    isExcluded,
    maxAgeMs = DAY,
  }: { isExcluded?: (id: string) => boolean; maxAgeMs?: number } = {}
): LiveConversationRef | undefined {
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) {
    return undefined;
  }
  const floorMs = atMs - maxAgeMs;
  const rows = store.db
    .query<{ end_at: string; id: string; start_at: string; state: string }, []>(
      `select c.id, c.start_at, c.end_at, c.state from conversations c where ${LIVE}`
    )
    .all();
  let best:
    | {
        endMs: number;
        endedAt: string;
        id: string;
        startMs: number;
        startedAt: string;
        state: string;
      }
    | undefined;
  for (const r of rows) {
    if (isExcluded?.(r.id) === true) {
      continue;
    }
    const startMs = Date.parse(r.start_at);
    const endMs = Date.parse(r.end_at);
    if (
      !(
        Number.isFinite(startMs) &&
        Number.isFinite(endMs) &&
        startMs <= atMs &&
        endMs >= floorMs
      )
    ) {
      continue;
    }
    if (
      best === undefined ||
      endMs > best.endMs ||
      (endMs === best.endMs &&
        (startMs > best.startMs ||
          (startMs === best.startMs && r.id > best.id)))
    ) {
      best = {
        endMs,
        endedAt: r.end_at,
        id: r.id,
        startMs,
        startedAt: r.start_at,
        state: r.state,
      };
    }
  }
  return (
    best && {
      endedAt: best.endedAt,
      id: best.id,
      startedAt: best.startedAt,
      state: best.state,
    }
  );
}

/**
 * The live conversations (`c`) matching `rest` (a `where` tail and `order by`), each with the names of the people other
 * than the owner who spoke in it, as the directory names them (`byId`, `voiceNames`) else as the voice server does.
 */
function conversationRows(
  store: Store,
  byId: Map<string, string>,
  rest: string,
  ...args: (string | number)[]
) {
  return store.db
    .query<
      { id: string; people: string; start_at: string },
      (string | number)[]
    >(
      `select c.id, c.start_at, (select json_group_array(distinct json_object('id', person_id, 'name', person_name))
        from turns where conversation_id = c.id and is_owner = 0 and (person_id is not null or person_name is not null))
        as people from conversations c where ${LIVE} and ${rest}`
    )
    .all(...args)
    .map((r) => ({
      id: r.id,
      names: (
        JSON.parse(r.people) as { id: string | null; name: string | null }[]
      ).flatMap((p) => nameOf(p.id, p.name, byId) ?? []),
      start_at: r.start_at,
    }));
}

/** The live conversations where the voice server's person (or one of the people) `personIds` spoke, newest first. */
export const conversationsWith = (
  store: Store,
  personIds: string[],
  byId: Map<string, string>
) =>
  conversationRows(
    store,
    byId,
    `c.id in (select conversation_id from turns where person_id in (select value from json_each(?)))
      order by c.start_at desc`,
    JSON.stringify(personIds)
  );

/** The live conversations that overlap [from, to), with who spoke. */
export const conversationsBetween = (
  store: Store,
  from: string,
  to: string,
  byId: Map<string, string>
) =>
  conversationRows(
    store,
    byId,
    "c.start_at < ?1 and c.end_at > ?2 order by c.start_at",
    to,
    from
  );

/**
 * Every turn of the live conversations, oldest first, each with its recorded conversation (the voice store's, so the
 * words of one fetch and the voices it heard are asked of it). The spoken conversations are cut from these
 * (`memory/people/spoken-conversations.ts`), whatever conversation the voice server put them in.
 */
export const readSpokenTurns = (store: Store, byId: Map<string, string>) =>
  store.db
    .query<VoiceTurnRow, []>(
      `select t.* from turns t join conversations c on c.id = t.conversation_id where ${LIVE}
        order by t.start_at, t.job_id, t.turn_index`
    )
    .all()
    .map((t): VoiceTurn & { conversation: string } => ({
      ...voiceTurnOf(t, byId),
      conversation: t.conversation_id,
    }));
