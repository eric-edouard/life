import { BoundedCache } from "../../core/cached";
import { readChangeStamp } from "../../core/file-stamp";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { SETTINGS } from "../../core/settings";
import { lap } from "../../core/trace";
import { KEEP_AT } from "../../records/unit";
import type { readNamingQueue } from "../../voice-server/voice-server-speakers";
import { storeFiles } from "../../voice-server/voice-store";
import { ACCESS_STATUSES } from "../asks/access";
import { COMPUTER_HANDOFFS } from "../asks/computer-handoff";
import { deletionsNow } from "../corrections/corrections";
import { readObservationsForIdsAndSubjects } from "../index/memory-reads";
import { ICON_PICKS } from "../ledger/icon-picks";
import { INSTRUCTIONS } from "../matters/instructions";
import { readGateMatters } from "../matters/matter-delivery";
import {
  liveMatterBook,
  matterBookStampOf,
  ownerStepsAgain,
  readMatterRecords,
  retiredObservationIdsOf,
} from "../matters/matters";
import { ASK_VISUALS_DIR } from "../owner-requests/ask-visual-cache";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import { PROJECT_SITUATIONS } from "../pages/situation-parts";
import { readAtOrganizationPairs } from "../people/at-organization";
import { pagedNow } from "../people/closeness";
import { peopleReadsOf } from "../people/people-reads";
import { readPeopleStamp } from "../people/people-stamp";
import {
  peopleStampOf,
  readPeople,
  readUnresolvedPeople,
} from "../people/read-people";
import { samePersonPairsOf } from "../people/same-person";
import { withConversations, withVoiceGuesses } from "../people/voice-guesses";
import { letWaitingRequestsRun } from "../store/event-loop";
import {
  APPOINTMENTS,
  CLOSENESS,
  EPISODES,
  PAGES,
  READ_REPLIES,
  ZONES,
} from "../store/memory-paths";
import { readUnitsWithHisWords } from "../units/read-units";
import { isOneOfHis, isParkedMatterOf } from "./matter-list";
import type { RequestInputs, Where } from "./owner-request-context";
import { nameGroupsOf, readSentences } from "./owner-request-sentences";
import { moveGateNow, readPlaces, yourMoveStepsOf } from "./your-move";

/**
 * Declared input paths per poll slice (verified by the key-completeness test in `owner-requests-key.test.ts`).
 * Exemption (`units/`): `memory/units/` is intentionally excluded from poll keys because the watcher rewrites today's
 * units every few minutes; checks read units only for inferred-person evidence / sentences, which refresh on any
 * observation, episode, people, or day change.
 */
export const POLL_SLICE_INPUTS = {
  base: [APPOINTMENTS, CLOSENESS, INSTRUCTIONS, PAGES, ZONES],
  exempt: ["memory/units/"],
  openRequests: [
    ACCESS_STATUSES,
    ASK_VISUALS_DIR,
    COMPUTER_HANDOFFS,
    OWNER_REQUESTS,
    ICON_PICKS,
    PROJECT_SITUATIONS,
    SETTINGS,
  ],
  voices: [EPISODES, READ_REPLIES],
} as const;

export const CHECKS_READ = [
  ...POLL_SLICE_INPUTS.base,
  ...POLL_SLICE_INPUTS.openRequests,
];

export type BaseProjection = Awaited<ReturnType<typeof buildBaseProjection>>;

// Stamp-keyed live projections only ever hit on the current filesystem stamp; retaining >1 Promise pins stale snapshots (v8.serialize falls back to 64 B on Promises).
const voicesCache = new BoundedCache<string, Promise<RequestInputs["voices"]>>(
  1
);
const baseCache = new BoundedCache<string, Promise<BaseProjection>>(1);
const contactsCache = new BoundedCache<
  string,
  ReturnType<typeof readAtOrganizationPairs>
>(1);

const voicesKeyOf = (queue: Awaited<ReturnType<typeof readNamingQueue>>) =>
  JSON.stringify([
    queue,
    readPeopleStamp(),
    readChangeStamp([...POLL_SLICE_INPUTS.voices, storeFiles().file]),
  ]);

/** Scoped `voices` projection: skips `readPeople`, `withVoiceGuesses` and `withConversations` on unchanged polls. */
export function readVoicesScoped(
  queue: Awaited<ReturnType<typeof readNamingQueue>>
) {
  if (queue.length === 0) {
    return Promise.resolve([] as RequestInputs["voices"]);
  }
  const key = voicesKeyOf(queue);
  const hit = voicesCache.get(key);
  if (hit) {
    return hit;
  }
  const task = (async () => {
    const guessed = await readPeople()
      .then((p) => withVoiceGuesses(queue, undefined, undefined, undefined, p))
      .catch((e: unknown) => {
        log("run.error", { ...errorOf(e), step: "voice.guesses" });
        return queue;
      });
    await letWaitingRequestsRun();
    return await withConversations(guessed).catch((e: unknown) => {
      log("run.error", { ...errorOf(e), step: "voice.conversations" });
      return guessed;
    });
  })();
  voicesCache.set(key, task);
  task.catch(() => {
    if (voicesCache.get(key) === task) {
      voicesCache.delete(key);
    }
  });
  return task;
}

/** Scoped `base` projection (people, matter book, owner steps, name groups, sentences): reused across card-only / fix-only / contact-only changes. */
export function readBaseScoped(today: string, force = false) {
  const key = JSON.stringify([
    matterBookStampOf(POLL_SLICE_INPUTS.base),
    today,
    isOn("agentService"),
  ]);
  if (!force) {
    const hit = baseCache.get(key);
    if (hit) {
      return hit;
    }
  }
  const task = buildBaseProjection(today);
  baseCache.set(key, task);
  task.catch(() => {
    if (baseCache.get(key) === task) {
      baseCache.delete(key);
    }
  });
  return task;
}

/** Each step holds the process until it is done: one at a time, his live words let in between. */
async function buildBaseProjection(today: string) {
  const people = await readPeople();
  lap("requests.people");
  await letWaitingRequestsRun();
  const records = await readMatterRecords(people);
  lap("requests.records");
  await letWaitingRequestsRun();
  const [unresolved, paged] = await Promise.all([
    readUnresolvedPeople(),
    pagedNow(people),
  ]);
  await letWaitingRequestsRun();
  const samePersons = samePersonPairsOf(people);
  const extraObs = await readObservationsForIdsAndSubjects(
    {
      ids: unresolved.flatMap((r) =>
        r.observation !== undefined && r.observation !== ""
          ? [r.observation]
          : []
      ),
      subjects: [
        ...people.inferred.map((p) => `person:${p.id}`),
        ...people.ambiguousCards.map((a) => a.card),
        ...samePersons.flatMap((p) => [p.guess, p.other]),
        ...people.truth.people.map((p) => `person:${p.id}`),
      ],
    },
    peopleReadsOf(people)
  );
  await letWaitingRequestsRun();
  const storedMatters = readGateMatters(deletionsNow(), people.refOf);
  await letWaitingRequestsRun();
  const matters = liveMatterBook(records, today);
  const ownerSteps = ownerStepsAgain(records, matters, today);
  const isParked = isParkedMatterOf(people.truth);
  const parked = new Set(matters.filter(isParked).map((v) => v.id));
  const forAutomaticAssignment = new Set(
    isOn("agentService")
      ? matters.filter((v) => isOneOfHis(v, people)).map((v) => v.id)
      : []
  );
  const extraRetired = retiredObservationIdsOf(people, extraObs);
  const seenIds = new Set(records.observations.map((o) => o.id));
  const lines = [
    ...records.observations,
    ...extraObs.observations.filter((o) => !seenIds.has(o.id)),
  ];
  const kept = new Set(
    lines
      .filter(
        (o) =>
          o.importance >= KEEP_AT &&
          !(records.retired.has(o.id) || extraRetired.has(o.id))
      )
      .map((o) => o.id)
  );
  const nameGroups = nameGroupsOf({
    hisUnitsOf: readUnitsWithHisWords,
    kept,
    lines,
    people,
    unresolved,
  });
  const ask = moveGateNow(storedMatters);
  lap("requests.matters", matters.length);
  await letWaitingRequestsRun();
  const { deletedEvidence, nameContexts, titles, where } = await readSentences({
    lines,
    names: nameGroups,
    people,
    steps: new Set(yourMoveStepsOf(matters, ask)),
  });
  // The last pause: from here to the cards nothing else runs, so a write never lands between a built base and its use.
  await letWaitingRequestsRun();
  return {
    ask,
    deletedEvidence,
    forAutomaticAssignment,
    kept,
    lines,
    matters,
    nameContexts,
    nameGroups,
    ownerSteps,
    paged,
    parked,
    people,
    places: readPlaces(),
    records,
    samePersons,
    storedMatters,
    titles,
    today,
    where: new Map([
      ...where,
      ...records.episodes.map((m): [string, Where] => [
        m.id,
        { at: m.day, channel: "an episode", isHeard: false },
      ]),
    ]),
  };
}

/** Scoped `contacts` projection (`readAtOrganizationPairs`): keyed strictly on the stamp of the `people` it reads (never a newer one: his answer may land after they were read) + AddressBook SQLite stores. */
export function readContactsScoped(
  people: BaseProjection["people"],
  contactStores: readonly string[]
) {
  const key = JSON.stringify([
    peopleStampOf(people) ?? readPeopleStamp(),
    readChangeStamp(contactStores),
  ]);
  const hit = contactsCache.get(key);
  if (hit) {
    return hit;
  }
  const pairs = readAtOrganizationPairs(people);
  contactsCache.set(key, pairs);
  return pairs;
}
