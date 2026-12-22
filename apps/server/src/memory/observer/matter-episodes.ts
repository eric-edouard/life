import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { Episode } from "../../records/episode";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import {
  deletionsNow,
  readCorrections,
  refuseIfDeletedSince,
} from "../corrections/corrections";
import { isHiddenUntilRedone, shownKeyOf } from "../corrections/deletions";
import { episodesNow } from "../corrections/status-folds";
import { readEpisodeFiles } from "../episodes/read-episodes";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { isEligibleForMatterReview } from "../matters/matter-events";
import { readOpenMatters } from "../matters/matter-index-reads";
import { begin, chunks, inBatches, readsOf } from "../runs/run";
import { runAt } from "../runs/run-ids";
import { MATTER_LOG } from "../store/memory-paths";
import { dayStart, localDate, localTime } from "../time/zone-store";
import type { Window } from "../time/zone-time";
import { unitDays } from "../time/zone-time";
import type { ObserverAsk } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { sweepMatters } from "./matter-sweep";

// An arrival is read a few lines at a time, before its end is known ("I'll pay him in cash" and no more). What came of
// it is in the episode, written once the whole conversation is read. So the open matters are read against the episodes:
// one call names those a line of which no longer holds, and the observer looks at each of these again, on the words.

const MATTERS_BEHIND_PROMPT = "memory-matters-behind.v1";
/** Measured on a real week (22 Dec 2026): 20 a call finds more of the matters behind than 40. */
const MATTERS_PER_CALL = 20;
const SHOWN = join(LIFE_STATE_DIR, "watch", "matter-episodes.json");

const Behind = z.object({
  behind: z.array(
    z.object({
      accounts: z.array(z.string()).default([]),
      id: z.string(),
      why: z.string(),
    })
  ),
});
type Behind = z.infer<typeof Behind>["behind"][number];

/** What an episode was when shown: told anew, it is shown again. */
const shownAs = (m: Episode) =>
  `${m.id}#${digest("sha256", JSON.stringify([m.title, m.what, m.units]), 16)}`;

/** The episodes of `window` as they stand, none told from words he deleted since. */
async function episodesOf(window: Window) {
  const deleted = deletionsNow();
  const lines = await readEpisodeFiles(unitDays(window));
  return episodesNow(
    lines.map((l) => l.line),
    readCorrections()
  ).filter(
    (m) =>
      !isHiddenUntilRedone(
        shownKeyOf.episode(m.id),
        runAt(m.madeBy.run),
        deleted
      )
  );
}

/** An episode as the observer reads it: Life's own account, and the units that hold the words. */
const itemOf = (
  m: Episode,
  refOf: (ref: string) => string
): MatterBatchItem => {
  const [day = m.day, hm] = (m.end ?? m.start ?? m.day).split(" ");
  return {
    at: dayStart(day, undefined, hm).toISOString(),
    channel: "memory",
    people: m.people.map((p) => refOf(p.ref)),
    ref: m.id,
    text: `Life's own account of ${m.start ?? m.day}${m.end === null ? "" : ` to ${m.end}`}${m.place === null ? "" : `, ${m.place}`}: ${m.title}. ${m.what}\nIts words are in ${m.units.join(", ")}.`,
  };
};

/** When the newest words `m` rests on were written: Life stamps a matter for other reasons, which date nothing it says. */
const newestSourceAtOf = (m: MatterNow) =>
  new Date(
    Math.max(...sourcesOfMatter(m).map((s) => Date.parse(s.at)))
  ).toISOString();

/** What makes `b` look behind, for its look: the line and the reason, then the episodes that show it. */
const shownOf = (
  b: Behind,
  episodes: ReadonlyMap<string, Episode>,
  refOf: (ref: string) => string,
  now: Date
): MatterBatchItem[] => [
  {
    at: now.toISOString(),
    channel: "memory",
    people: [],
    ref: b.id,
    text: `Read against what happened since, this matter looks behind: ${b.why}`,
  },
  ...b.accounts.flatMap((id) => {
    const m = episodes.get(id);
    return m ? [itemOf(m, refOf)] : [];
  }),
];

/** The matters a line of which `episodes` show to be no longer true, by id: one call a batch of them. */
async function mattersBehind(
  matters: MatterNow[],
  episodes: readonly Episode[],
  opts: {
    ask?: ObserverAsk;
    nameOf: (ref: string) => string;
    now: Date;
    /** When the episodes were read: something deleted since may be in them, so no later call shows them. */
    readAt: Date;
  }
): Promise<ReadonlyMap<string, Behind>> {
  const accounts = episodes.map((m) => ({
    id: m.id,
    people: m.people.map((p) => opts.nameOf(p.ref)),
    place: m.place,
    start: m.start ?? m.day,
    title: m.title,
    what: m.what,
  }));
  const step = await begin("matters-behind", "fast", {
    episodes: episodes.length,
    matters: matters.length,
  });
  const behind = new Map<string, Behind>();
  try {
    await inBatches(
      chunks(matters, MATTERS_PER_CALL),
      step,
      async (some, dir) => {
        const input = {
          accounts,
          matters: some.map((m) => ({
            goal: m.goal,
            id: m.id,
            nextStep: m.nextStep?.text ?? null,
            restsOn: localDate(newestSourceAtOf(m)),
            title: titleOfMatter(m),
          })),
          now: localTime(opts.now.toISOString()),
        };
        const reads = readsOf(
          some.map((m) => ({ source: "memory", unit: m.id }))
        );
        refuseIfDeletedSince(opts.readAt);
        const reply = opts.ask
          ? await opts.ask(input, 0)
          : await step.ask({
              dir,
              input,
              prompt: MATTERS_BEHIND_PROMPT,
              reads,
            });
        const asked = new Set(some.map((m) => m.id));
        for (const b of Behind.parse(reply).behind) {
          if (asked.has(b.id)) {
            behind.set(b.id, b);
          }
        }
      }
    );
  } finally {
    step.end({ behind: behind.size });
  }
  return behind;
}

const readShown = (path: string): string[] => {
  try {
    return existsSync(path)
      ? z.array(z.string()).parse(JSON.parse(readFileSync(path, "utf8")))
      : [];
  } catch {
    return []; // unreadable: every episode of the window is shown again
  }
};

/**
 * Reads the open matters against the episodes of `window` written or told anew since they were last read so (`isWhole`:
 * against all of them, the night's second look), and looks again at each one behind.
 */
export async function showEpisodesToMatters(
  window: Window,
  people: { nameOf: (ref: string) => string; refOf: (ref: string) => string },
  opts: {
    ask?: ObserverAsk;
    file?: string;
    isWhole?: boolean;
    /** Asked before the calls and before each look; a no leaves the episodes it would have settled to the next pass. */
    mayStart: () => Promise<boolean>;
    now?: Date;
    readers?: ObserverReaders;
    shownPath?: string;
  }
) {
  const now = opts.now ?? clock();
  const file = opts.file ?? MATTER_LOG;
  const shownPath = opts.shownPath ?? SHOWN;
  const readAt = clock();
  const all = await episodesOf(window);
  const shown = new Set(readShown(shownPath));
  const episodes =
    opts.isWhole === true ? all : all.filter((m) => !shown.has(shownAs(m)));
  if (episodes.length === 0) {
    return { behind: 0, changed: 0, episodes: 0 };
  }
  if (!(await opts.mayStart())) {
    return { behind: 0, changed: 0, episodes: 0 };
  }
  const behind = await mattersBehind(
    readOpenMatters(deletionsNow(), file).filter(isEligibleForMatterReview),
    episodes,
    { ask: opts.ask, nameOf: people.nameOf, now, readAt }
  );
  const byId = new Map(episodes.map((m) => [m.id, m]));
  const { applied, missed } = behind.size
    ? await sweepMatters({
        ask: opts.ask,
        file,
        mayStart: async () => {
          refuseIfDeletedSince(readAt);
          return await opts.mayStart();
        },
        now,
        only: [...behind.keys()],
        readers: opts.readers,
        refOf: people.refOf,
        shownOf: (id) => {
          const b = behind.get(id);
          return b ? shownOf(b, byId, people.refOf, now) : [];
        },
      })
    : { applied: [], missed: [] };
  refuseIfDeletedSince(readAt);
  // Those behind a look that did not end are shown again by the next pass. Only the window's own are kept.
  const again = new Set(missed.flatMap((id) => behind.get(id)?.accounts ?? []));
  writeJson(shownPath, all.filter((m) => !again.has(m.id)).map(shownAs));
  return {
    behind: behind.size,
    changed: new Set(applied.map((m) => m.id)).size,
    episodes: episodes.length,
  };
}
