// Voice upkeep: the nightly sweep, regrouping of unnamed voices and expiry of samples nobody owns.

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import type { Fields } from "../store/index";
import {
  expireVoiceSamples,
  inTransaction,
  latestSeq,
  ownerClock,
  record,
  recordedOn,
  reportError,
  sampledLiveJobs,
  storeCandidateGroups,
} from "../store/index";
import { readProfiles } from "./profiles";
import { RECOGNITION } from "./recognition";
import type { UnnamedVoice } from "./recognize";
import { nearbyVoices, recognizeJob, unnamedVoices } from "./recognize";
import { averageLinkage } from "./voice-linkage";

// Yield back to the event loop between recognition transactions so HTTP and WS traffic stays responsive.
const SWEEP_SLICE_MS = 16;

const nextTurn = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

// Matches every live transcript again against today's profiles, then rebuilds the unnamed
// groups. Owner rows are never touched; only rows whose result changes are rewritten.
export async function sweep(db: Db, sliceMs = SWEEP_SLICE_MS) {
  const state = { nearby: nearbyVoices(), profiles: readProfiles(db) };
  // Only transcripts with voice samples: before that there is nothing to match, and rows written
  // then ("unknown", no score) let summaries start before recognition (Oct 14: 34 jobs). The
  // excerpts' own recognition writes their first rows (excerpts.ts).
  const jobs = sampledLiveJobs(db);
  let changed = 0;
  let yieldedAt = performance.now();
  for (const { jobId } of jobs) {
    if (performance.now() - yieldedAt >= sliceMs) {
      const seqBeforeYield = latestSeq(db);
      await nextTurn();
      if (latestSeq(db) !== seqBeforeYield) {
        state.profiles = readProfiles(db);
        state.nearby = nearbyVoices();
      }
      yieldedAt = performance.now();
    }
    // One transcript per transaction keeps each write short.
    const done = inTransaction(db, (tx) =>
      recognizeJob(tx, jobId, state.profiles, state.nearby)
    );
    changed += done === true ? 1 : 0;
  }
  return { changed, jobs: jobs.length, regrouped: await regroup(db) };
}

// The groups of `voices` (one model), each with an id: the one most of its voices already
// had, unless a bigger group took it, else a new one.
async function groupIds(voices: UnnamedVoice[]) {
  const used = new Set<string>();
  const grouped = await averageLinkage(
    voices.map((v) => v.vector),
    RECOGNITION.clusterThreshold
  );
  return grouped
    .filter((indices) => indices.length > 1)
    .map((indices) => {
      const members = indices.flatMap((i) => voices[i] ?? []);
      const [kept] = [
        ...Map.groupBy(
          members.flatMap((m) => m.assignment.candidateId ?? []),
          (x) => x
        ).entries(),
      ]
        .filter(([existing]) => !used.has(existing))
        .sort((x, y) => y[1].length - x[1].length);
      const id = kept?.[0] ?? randomUUID();
      used.add(id);
      return [id, members] as const;
    });
}

// Rebuilds every unnamed group from scratch (`averageLinkage`), so groups that drifted come
// apart. A group keeps the id most of its voices already had. Returns the rows it changed.
export async function regroup(db: Db) {
  const voices = unnamedVoices(db);
  const wanted = new Map<string, string | null>(
    voices.flatMap((v) =>
      v.rows.map(
        (r) => [r.id, r.turnIndex === null ? null : r.candidateId] as const
      )
    )
  );
  for (const sameModel of Map.groupBy(voices, (v) => v.model).values()) {
    for (const [id, members] of await groupIds(sameModel)) {
      for (const v of members) {
        for (const row of v.rows) {
          wanted.set(row.id, id);
        }
      }
    }
  }
  // A correction or new sample while grouping yielded makes this snapshot obsolete.
  if (!isDeepStrictEqual(voices, unnamedVoices(db))) {
    return 0;
  }
  const changes = voices
    .flatMap((v) => v.rows)
    .filter((r) => r.candidateId !== wanted.get(r.id));
  return inTransaction(db, (tx) => storeCandidateGroups(tx, changes, wanted));
}

const UPKEEP_HOUR = 3;
const AFTER_CORRECTION_MS = 60_000;

// Voice upkeep, guarded so one run at a time: every night after 03:00 in the owner's zone the
// sweep, then expiry; a minute after the owner's last correction, the sweep alone, so a name given
// today reaches old conversations without waiting for the night.
// ponytail: in-process state and timer; assumes one server replica, like the other loops.
export function voiceUpkeep(db: Db) {
  let lastNight = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = Promise.resolve();
  const run = (work: () => Promise<Fields | null>) => {
    running = running.then(async () => {
      try {
        const fields = await work();
        if (fields) {
          record(db, "voices.upkeep", fields);
        }
      } catch (error: unknown) {
        reportError(db, "voice upkeep", error);
      }
    });
    return running;
  };
  return {
    nightly(at = clock()) {
      const { date, hour } = ownerClock(at);
      if (hour < UPKEEP_HOUR || date === lastNight) {
        return null;
      }
      lastNight = date;
      // Once a day across restarts too: a deploy after 03:00 finds the night's event.
      return run(async () =>
        recordedOn(db, "voices.upkeep", date)
          ? null
          : {
              ...(await sweep(db)),
              day: date,
              expired: expireVoiceSamples(db),
            }
      );
    },
    soon() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void run(() => sweep(db));
      }, AFTER_CORRECTION_MS);
    },
  };
}
export type VoiceUpkeep = ReturnType<typeof voiceUpkeep>;
