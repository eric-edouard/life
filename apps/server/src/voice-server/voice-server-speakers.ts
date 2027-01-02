import { existsSync } from "node:fs";

import { z } from "zod";

import { DAY } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import {
  call,
  voiceServerMissing,
  writeVoiceServer,
} from "./voice-server-call";
import type { Store } from "./voice-store";
import { openStore, readStore, storeFiles, withStore } from "./voice-store";
import { dbOf } from "./voice-store-db";
import { LIVE, parseTurnRef } from "./voice-turns";

// What the voice server says of the voices of its recordings: how a conversation's voices were heard (`readVoiceKinds`) and who
// answered or recognised each (`readSpeakerVoices`). Read-only.

export const ConversationAnswer = z.object({
  latestRun: z
    .object({
      result: z
        .object({
          speakerIdentities: z
            .array(
              z.object({
                jobId: z.string(),
                kind: z.enum(["live", "phone", "media", "announcement"]),
                speakerLabel: z.string(),
                withOwner: z.boolean().nullable(),
              })
            )
            .optional(),
        })
        .nullable(),
    })
    .nullable(),
});
export interface VoiceKind {
  kind: string;
  withOwner: boolean | null;
}

/**
 * What the voice server's latest summary of a conversation heard of each voice it could not name, by `voiceKey`: how it was heard
 * (live in the room, over a phone, from a screen, an announcement) and whether it talked with him. None for a conversation
 * the voice server no longer has. Read-only.
 */
export async function readVoiceKinds(conversationId: string) {
  const answer = await call(
    `/conversations/${encodeURIComponent(conversationId)}`
  ).catch((error: unknown) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      error.status === 404
    ) {
      return { latestRun: null };
    }
    throw error;
  });
  return new Map<string, VoiceKind>(
    (
      ConversationAnswer.parse(answer).latestRun?.result?.speakerIdentities ??
      []
    ).map((s) => [
      voiceKey(s.jobId, s.speakerLabel),
      { kind: s.kind, withOwner: s.withOwner },
    ])
  );
}
/** A recording's voice: its job and the transcript's speaker label. */
export const voiceKey = (jobId: string, label: string | null) =>
  `${jobId} ${label}`;

/** One voice of a recording, as `GET /speakers/voices` gives it: who named it (`basis`: his answer, the voice server's sound, nobody), who, and whom it sounds like. */
export const Voices = z.array(
  z.object({
    basis: z.string().nullable(),
    jobId: z.string(),
    likeness: z.array(z.object({ personId: z.string(), score: z.number() })),
    mixed: z.boolean(),
    personId: z.string().nullable(),
    speakerLabel: z.string(),
    status: z.string().nullable(),
  })
);
export type VoiceRow = z.infer<typeof Voices>[number];

/**
 * What his own answer on a voice row is (`basis: owner`), the one place that says: a person, not relevant, "Not anyone I
 * know" (`unknown`), any other answer that names no one (`other`, media), or null when he did not answer it.
 */
export function ownAnswerOf(row?: VoiceRow) {
  if (row?.basis !== "owner") {
    return null;
  }
  if (row.status === "person" && row.personId !== null && row.personId !== "") {
    return { kind: "person", personId: row.personId } as const;
  }
  if (row.status === "not_relevant" || row.status === "unknown") {
    return { kind: row.status } as const;
  }
  return { kind: "other" } as const;
}

/**
 * Every voice of the recordings with a turn starting in [from, to), in windows of the 24 hours the voice server answers at most.
 * An older voice server has no such route (404): that throws.
 */
export async function readSpeakerVoices(from: Date, to: Date) {
  const starts = Array.from(
    { length: Math.max(1, Math.ceil((to.getTime() - from.getTime()) / DAY)) },
    (_, i) => from.getTime() + i * DAY
  );
  const windows = await Promise.all(
    starts.map((at) => {
      const [start, end] = [at, Math.min(at + DAY, to.getTime())].map((t) =>
        encodeURIComponent(new Date(t).toISOString())
      );
      return call(`/speakers/voices?from=${start}&to=${end}`)
        .then((rows) => Voices.parse(rows))
        .catch((error: unknown) => {
          throw typeof error === "object" &&
            error !== null &&
            "status" in error &&
            error.status === 404
            ? new Error("voice naming needs a newer voice server", {
                cause: error,
              })
            : error;
        });
    })
  );
  return windows.flat();
}

/** Every turn someone other than the owner spoke in a live conversation since `since`, by the voice server's own speaker (never a model's): who and when. */
export function speakerTurns(store: Store, since: Date) {
  return dbOf(store)
    .query<
      {
        at: string;
        conversation: string;
        until: string | null;
        id: string;
        job: string;
        name: string | null;
      },
      [string]
    >(
      `select t.person_id as id, t.person_name as name, t.start_at as at, t.end_at as until, t.job_id as job, t.conversation_id as conversation from turns t
        join conversations c on c.id = t.conversation_id
        where ${LIVE} and t.person_id is not null and t.is_owner = 0 and t.start_at >= ?`
    )
    .all(since.toISOString());
}

/** The newest name the voice server gave each person id, from `speakerTurns`' rows. */
export function voiceNamesOf(
  rows: { at: string; id: string; name: string | null }[]
) {
  const newest = new Map<string, { at: string; name: string }>();
  for (const { at, id, name } of rows) {
    if (name !== null && name !== "" && at >= (newest.get(id)?.at ?? "")) {
      newest.set(id, { at, name });
    }
  }
  return new Map([...newest].map(([id, { name }]) => [id, name]));
}

/**
 * The newest name the voice server gave each of these person ids (`ids`), and each id it gave any of these names (`named`, any
 * case), with its newest name: who an id is when Life's directory does not know it (`voicePersonOf`). Indexed reads
 * (`turns_person`, `turns_person_name`), one per id and name; none without ids or names.
 */
export async function readVoiceNames(
  ids: readonly string[],
  named: readonly string[] = []
): Promise<Record<string, string>> {
  if (ids.length === 0 && named.length === 0) {
    return {};
  }
  return await withStore((store) => {
    const newest = dbOf(store).query<{ name: string }, [string]>(
      "select person_name as name from turns where person_id = ? and person_name is not null order by start_at desc limit 1"
    );
    const idsNamed = dbOf(store).query<{ id: string }, [string]>(
      "select distinct person_id as id from turns where person_name = ? collate nocase and person_id is not null"
    );
    const all = new Set([
      ...ids,
      ...named.flatMap((n) => idsNamed.all(n).map((r) => r.id)),
    ]);
    return Object.fromEntries(
      [...all].flatMap((id) => {
        const name = newest.get(id)?.name;
        return name !== undefined && name !== "" ? [[id, name]] : [];
      })
    );
  });
}

/** Every person id the store's owner turns carry. */
export const ownerPersonIdsOf = (store: Store): Set<string> =>
  new Set(
    dbOf(store)
      .query<{ id: string }, []>(
        "select distinct person_id as id from turns where is_owner = 1 and person_id is not null"
      )
      .all()
      .map((r) => r.id)
  );

/** The person id the voice server gives the owner (the newest of its owner's turns), none before it has heard him. */
export async function readOwnerVoiceId(): Promise<string | undefined> {
  return await withStore(
    (store) =>
      dbOf(store)
        .query<{ id: string }, []>(
          "select person_id as id from turns where is_owner = 1 and person_id is not null order by start_at desc limit 1"
        )
        .get()?.id
  );
}

/** Whether the voice server has ever named one of his turns his own. A fresh install has none until he sets up his voice, so no wake can be verified as his before then. */
export function hasHeardOwner(dir?: string): boolean {
  if (!existsSync(storeFiles(dir).file)) {
    return false;
  }
  try {
    const store = readStore(dir);
    try {
      return (
        dbOf(store)
          .query("select 1 from turns where is_owner = 1 limit 1")
          .get() !== null
      );
    } finally {
      store.close();
    }
  } catch {
    // A store not readable now (busy, half made) never stalls the intake: the old line stands.
    return true;
  }
}

/** Whether the voice server now names the speaker of a turn (a turn ref): one he answered turn by turn has a name on the turn and no answer on its voice. */
export function isTurnNamed(store: Store, ref: string) {
  const t = parseTurnRef(ref);
  return Boolean(
    t &&
    dbOf(store)
      .query<{ n: number }, [string, number]>(
        "select count(*) as n from turns where job_id = ? and turn_index = ? and (person_id is not null or person_name is not null)"
      )
      .get(t.jobId, t.turnIndex)?.n
  );
}

/** The immediately preceding visible turn in the same conversation, as the voice server's REST contract exposes it (IDs only; Life resolves display labels). */
export const ClipBefore = z.object({
  at: z.string(),
  jobId: z.string(),
  personId: z.string().nullable(),
  text: z.string(),
  turnIndex: z.number(),
});
export type ClipBefore = z.infer<typeof ClipBefore>;

/** A clip of a recording: where it is in the job's audio (`audio`), when, its words and their timings (`TimedWords`: each word's [start, end] in ms from the clip's start and its length in `text`, with the spacing before it). */
export const Clip = z.object({
  at: z.string().nullable(),
  audio: z
    .object({ end: z.number(), jobId: z.string(), start: z.number() })
    .nullable(),
  before: ClipBefore.nullable().optional(),
  conversationId: z.string().optional(),
  jobId: z.string().optional(),
  speakerLabel: z.string().nullable().optional(),
  text: z.string(),
  turnIndex: z.number().optional(),
  until: z.string().nullable(),
  words: z.array(z.array(z.number())),
});

/** The clip of one turn of a recording, as the voice server cuts it for its cards (`GET /turns/clip`); null once the voice server has no such turn. */
export const readTurnClip = (jobId: string, turnIndex: number) =>
  call(
    `/turns/clip?jobId=${encodeURIComponent(jobId)}&turnIndex=${turnIndex}`
  ).then(
    (clip) => Clip.parse(clip),
    (error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "status" in error &&
        error.status === 404
      ) {
        return null;
      }
      throw error;
    }
  );

/** One voice the voice server asks him to name, as `GET /naming-queue` gives it (`QueueItem`): what Life shows of it and sends back. */
export const NamingQueueItem = z.object({
  clips: z.array(Clip),
  conversations: z.number(),
  evidence: z.array(
    z.object({
      at: z.string().nullable(),
      conversationId: z.string(),
      text: z.string(),
    })
  ),
  id: z.string(),
  isLikely: z.boolean(),
  kind: z.enum(["new_person", "known_person", "several", "same_person"]),
  likely: z.array(z.string()),
  name: z.string().nullable(),
  personId: z.string().nullable(),
  voices: z.array(
    z.object({
      conversationId: z.string(),
      jobId: z.string(),
      speakerLabel: z.string(),
    })
  ),
  words: z.number(),
});
export type NamingQueueItem = z.infer<typeof NamingQueueItem>;

// A partial snapshot must never replace the open requests, or be used for different recordings.
interface QueueRead {
  kept?: NamingQueueItem[];
  reading?: Promise<NamingQueueItem[]>;
}
const unnamed: QueueRead = {};
let recent: QueueRead & { key: string } = { key: "" };
let answered = 0;
let isDown = false;

// One snapshot even for a large backfill: use the complete queue when the recording list exceeds
// the server's GET bound. Older servers ignore the optional filter and return the same full groups.
const MAX_NAMING_JOBS = 128;
export const readNamingQueueNow = async (
  jobs?: Set<string>,
  o: { stale?: boolean } = {}
): Promise<NamingQueueItem[]> => {
  if (voiceServerMissing() !== undefined || jobs?.size === 0) {
    return [];
  }
  const query =
    jobs &&
    jobs.size <= MAX_NAMING_JOBS &&
    [...jobs].every((job) => z.uuid().safeParse(job).success)
      ? `?jobs=${encodeURIComponent([...jobs].join(","))}`
      : "";
  return z.array(NamingQueueItem).parse(
    await call(`/naming-queue${query}`, {
      ...(o.stale === true ? { headers: { "X-Naming-Stale": "1" } } : {}),
      timeoutS: 90,
    })
  );
};

/**
 * The one writer of the kept queue: one read at a time, kept unless an answer was sent since it started (its list may
 * hold the answered voice); a failure is logged once while the voice server stays down, and the next read tries again.
 */
const refresh = (
  cache: QueueRead,
  jobs?: Set<string>
): Promise<NamingQueueItem[]> => {
  const since = answered;
  cache.reading ??= readNamingQueueNow(jobs, { stale: true })
    .then((queue) => {
      if (since === answered) {
        cache.kept = queue;
      }
      isDown = false;
      return since === answered ? queue : (cache.kept ?? []);
    })
    .catch((error: unknown) => {
      if (!isDown) {
        log("run.error", { ...errorOf(error), step: "naming-queue" });
      }
      isDown = true;
      throw error;
    })
    .finally(() => {
      cache.reading = undefined;
    });
  return cache.reading;
};

/**
 * The voices the voice server asks him to name (`GET /naming-queue`), for the open requests: the last list read, at once, with a read
 * started behind it (the voice server can take seconds to rebuild it), so a changed queue shows on the next read; the first read
 * waits. While the voice server fails the last list stands (none before any), so the open requests never fails or waits on it.
 * With `coldWaitMs` the first read waits no longer than that, then gives none: for a read that only shows, since its
 * caller can't tell a queue still being read from an empty one. The read goes on and its list shows on the next.
 */
export const readNamingQueue = async (
  jobs?: Set<string>,
  coldWaitMs?: number
): Promise<NamingQueueItem[]> => {
  const key =
    jobs && JSON.stringify([...jobs].sort((a, b) => a.localeCompare(b)));
  if (key !== undefined && key !== recent.key) {
    recent = { key };
  }
  const cache = jobs ? recent : unnamed;
  const next = refresh(cache, jobs).catch(
    () => cache.kept ?? unnamed.kept ?? []
  );
  if (cache.kept || coldWaitMs === undefined) {
    return cache.kept ?? (await next);
  }
  const waited = Promise.withResolvers<NamingQueueItem[]>();
  const timer = setTimeout(() => waited.resolve([]), coldWaitMs);
  return await Promise.race([next, waited.promise]).finally(() =>
    clearTimeout(timer)
  );
};

/** The voice server's people a queue item's voice may be, its best guess first: the card offers them, his answer assigns to one. */
export const namingQueueGuessesOf = (item: NamingQueueItem) => [
  ...new Set(
    [item.personId, ...item.likely].filter(
      (x): x is string => x !== null && x !== ""
    )
  ),
];

/** The owner's answer to a queue item's voices (`POST /naming-queue/answer`): who they are, or that they are not worth naming. */
export async function answerNamingQueue(
  voices: { jobId: string; speakerLabel: string }[],
  answer:
    | { kind: "confirm"; name: string }
    | { kind: "assign"; personId: string }
    | { kind: "stranger" | "media" | "not_relevant" }
    | { kind: "several"; people: string[]; unknown: boolean }
    | {
        fromPersonId: string;
        intoPersonId: string;
        kind: "same_person" | "different_people";
      }
) {
  const done = await writeVoiceServer({
    body: { answer, voices },
    method: "POST",
    path: "/naming-queue/answer",
  });
  // His answered voice leaves the kept list now, and no read started before it can put it back.
  answered += 1;
  const sent = new Set(voices.map((v) => voiceKey(v.jobId, v.speakerLabel)));
  const samePersonId =
    answer.kind === "same_person" || answer.kind === "different_people"
      ? `same-person:${answer.intoPersonId}:${answer.fromPersonId}`
      : undefined;
  for (const cache of [unnamed, recent]) {
    cache.kept = cache.kept?.filter(
      (i) =>
        (samePersonId === undefined || i.id !== samePersonId) &&
        i.voices.every((v) => !sent.has(voiceKey(v.jobId, v.speakerLabel)))
    );
  }
  return done;
}

/**
 * The UTC months (`YYYY-MM`) a read of these jobs' speech can be filed under (a reply goes in its first message's month):
 * from their first conversation's start to their last turn. A job the store does not hold has none.
 */
export const readJobMonths = (jobIds: readonly string[], open = openStore) =>
  withStore((store) => {
    const span = dbOf(store).query<
      { from: string | null; to: string | null },
      [string]
    >(
      `select min(c.start_at) as "from", max(t.start_at) as "to" from turns t
        join conversations c on c.id = t.conversation_id where t.job_id = ?`
    );
    return [
      ...new Set(
        jobIds.flatMap((job) => {
          const { from, to } = span.get(job) ?? {};
          if (
            from === undefined ||
            from === null ||
            from === "" ||
            to === undefined ||
            to === null ||
            to === ""
          ) {
            return [];
          }
          const endMonth = to.slice(0, 7);
          const months: string[] = [];
          for (let m = from.slice(0, 7); m <= endMonth;) {
            months.push(m);
            const [y = 0, mo = 0] = m.split("-").map(Number);
            m =
              mo === 12
                ? `${y + 1}-01`
                : `${y}-${String(mo + 1).padStart(2, "0")}`;
          }
          return months;
        })
      ),
    ];
  }, open);
