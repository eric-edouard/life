import { existsSync } from "node:fs";

import { filtersOf } from "../../agent-service-reads/agent-service-read";
import {
  activeMatterMeaningWatchOf,
  assignmentMeaningSinceOf,
  isReminderListening,
  parseMatterMeaningWaitId,
} from "../../agent-service-reads/meaning-wait-reads";
import { listeningAssignments } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import {
  CONVERSATION_RECORDED,
  isOnOrAfter,
  SEEN_FOR,
} from "../../events/event-channels";
import type { Matchable } from "../../events/event-match";
import { matcherOf } from "../../events/event-match";
import { MESSAGE_RECEIVED } from "../../events/events";
import type { MatterWake } from "../../host/matters/matter-waits";
import { wakeForMeaningWatchHit } from "../../host/matters/matter-waits";
import { deletionsNow } from "../../memory/corrections/corrections";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { sourceOfChannel } from "../../memory/matters/matter-subject";
import {
  assignmentIdOfWait,
  hasExactKeysBesideMeaning,
  isMeaningRefAllowed,
  MEANING_HITS_PATH,
  meaningEventIdOf,
  meaningHitLineKeyOf,
  meaningKeyOf,
  readMeaningHits,
  trimMeaningHits,
  type MeaningHit,
} from "../../memory/observer/meaning-waits";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import type { EventFilter } from "../../records/registered-agent";
import type { AgentService } from "../store/agent-service-writes";
import {
  queue,
  runAgentServiceTransaction,
} from "../store/agent-service-writes";
import { sentByAssignmentOf } from "./agent-service-polls";
import { routeMatterWakes } from "./arrival-route";
import type { ReadPeople } from "./event-queue";
import { holdersOf, routeOf } from "./event-queue";

// Picks up saved meaning hits from `meaning-hits.jsonl`, feeds Matter watch hits through `wakeForMeaningWatchHit`
// + `routeMatterWakes` (keeping unleased hits within `SEEN_FOR`), queues SQL assignment hits via `routeOf` +
// `sentByAssignmentOf` using the message's own event id, then trims handled lines so the file stays bounded.

const payloadOf = (h: MeaningHit): unknown =>
  h.channel === "voice"
    ? {
        at: h.at,
        people: h.people ?? [],
        ref: h.ref,
        source: "voice",
        turn: h.ref,
      }
    : {
        at: h.at,
        chat: h.chat ?? "",
        id: h.eventId ?? h.ref,
        people: h.people ?? [],
        person: h.sender ?? null,
        ref: h.ref,
        source: h.channel,
      };

const hitMatchableOf = (h: MeaningHit): Matchable => ({
  at: h.at,
  channel: sourceOfChannel(h.channel),
  chat: h.chat,
  fromMe: h.channel === "voice" ? undefined : h.sender === undefined,
  people: h.sender !== undefined && h.sender !== "" ? [h.sender] : h.people,
});

const hitMatchesFilter = (
  h: MeaningHit,
  f: EventFilter,
  people: People | undefined
): boolean =>
  !hasExactKeysBesideMeaning(f) ||
  (people !== undefined &&
    // `text_matches` was already checked before saving the hit; `meaning-hits.jsonl` never stores words.
    (matcherOf(
      { ...f, meaning: undefined, text_matches: undefined },
      people
    )?.(hitMatchableOf(h)) ??
      false));

/**
 * Queues valid saved meaning hits into `event` / `routeMatterWakes`, then trims handled lines from the file.
 * Unleased Matter wakes stay in the file for `SEEN_FOR` (same expiry as word wakes in `matter-waits.ts`).
 * A crash before commit keeps every hit; a crash after commit replays under `UNIQUE(assignment_id, event_id)` and trims.
 */
export async function pollMeaningHits(
  agentService: AgentService,
  readPeopleNow?: ReadPeople,
  hitsPath = MEANING_HITS_PATH,
  opts: { matterFile?: string; now?: Date } = {}
): Promise<number> {
  if (!existsSync(hitsPath)) {
    return 0;
  }
  const hits = readMeaningHits(hitsPath);
  if (hits.length === 0) {
    return 0;
  }
  const now = opts.now ?? clock();
  const people = readPeopleNow ? await readPeopleNow() : undefined;
  const { db } = agentService;
  const openList = listeningAssignments(db);
  const open = new Map(openList.map((s) => [s.id, s]));
  const d = deletionsNow();
  const hidden = hiddenSourcesNow();
  const rawMessages: {
    assignment: string;
    eventId: string;
    fromMe: boolean;
    payload: unknown;
  }[] = [];
  const rawVoices: { assignment: string; eventId: string; payload: unknown }[] =
    [];
  const matterHits: { at: string; key: string; wake: MatterWake }[] = [];
  const handled = new Set<string>();
  for (const h of hits) {
    const key = meaningHitLineKeyOf(h);
    handled.add(key);
    if (!isMeaningRefAllowed(h, d, hidden)) {
      continue;
    }
    if (h.waitId.startsWith("matter:")) {
      const parsed = parseMatterMeaningWaitId(h.waitId);
      const active = parsed
        ? activeMatterMeaningWatchOf(
            db,
            parsed.matterId,
            parsed.watchWaitId,
            opts.matterFile
          )
        : undefined;
      const wake =
        parsed && active
          ? wakeForMeaningWatchHit(
              active.matter,
              parsed.watchWaitId,
              active.watch,
              {
                at: h.at,
                channel: sourceOfChannel(h.channel),
                ref: h.ref,
              },
              hitMatchableOf(h),
              (m) => meaningKeyOf(m) === h.meaningKey,
              active.sinceOf,
              people,
              opts.matterFile
            )
          : undefined;
      if (wake) {
        matterHits.push({ at: h.at, key, wake });
      }
      continue;
    }
    const assignmentId = assignmentIdOfWait(h.waitId);
    const s = open.get(assignmentId);
    if (!s || !isReminderListening(db, s)) {
      continue;
    }
    const sinceOf = assignmentMeaningSinceOf(db, s);
    const stillWants = filtersOf(s).some(
      (f) =>
        f.meaning !== undefined &&
        meaningKeyOf(f.meaning) === h.meaningKey &&
        isOnOrAfter({ at: h.at, day: h.at.slice(0, 10) }, sinceOf(f.meaning)) &&
        hitMatchesFilter(h, f, people)
    );
    if (!stillWants) {
      continue;
    }
    const eventId = meaningEventIdOf(h);
    if (h.channel === "voice") {
      rawVoices.push({
        assignment: assignmentId,
        eventId,
        payload: payloadOf(h),
      });
    } else {
      rawMessages.push({
        assignment: assignmentId,
        eventId,
        fromMe: h.sender === undefined,
        payload: payloadOf(h),
      });
    }
  }
  const holders = holdersOf(db, openList);
  const ownSent = rawMessages.some((m) => m.fromMe)
    ? sentByAssignmentOf(db, openList, agentQuestionsNow())
    : new Set<string>();
  const messages = routeOf(
    rawMessages.filter((m) => !ownSent.has(`${m.assignment}\0${m.eventId}`)),
    holders
  );
  const voices = routeOf(rawVoices, holders);
  let queuedMatter = 0;
  if (matterHits.length > 0) {
    const routed = routeMatterWakes(
      agentService,
      matterHits.map((x) => x.wake),
      { matterFile: opts.matterFile, people }
    );
    queuedMatter = routed.queued.length;
    const unleasedIds = new Set(routed.unleased.map((w) => w.eventId));
    for (const x of matterHits) {
      if (
        unleasedIds.has(x.wake.eventId) &&
        now.getTime() - Date.parse(x.at) < SEEN_FOR
      ) {
        handled.delete(x.key);
      }
    }
  }
  runAgentServiceTransaction(db, () => {
    if (messages.length > 0) {
      queue(db, MESSAGE_RECEIVED, messages);
    }
    if (voices.length > 0) {
      queue(db, CONVERSATION_RECORDED, voices);
    }
  });
  // Trim handled lines only so concurrent appends and unexpired unleased Matter hits stay intact.
  trimMeaningHits((h) => !handled.has(meaningHitLineKeyOf(h)), hitsPath);
  return messages.length + voices.length + queuedMatter;
}
