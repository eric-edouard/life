// The ground truth for who spoke inside a voice: every turn with a voice sample and an owner's
// answer, for the turn itself or for its voice. Each answered voice is replayed through `match` as
// if unanswered, with profiles rebuilt without its conversation, and scored against his answers.
// It measures `match` alone, on a first pass: no nearby voices, no several-people candidates, and
// every sample of a voice (production leaves out turns with their own row).
// His answered voices are frozen once in one file beside the archive, never in the repo (it holds
// his voice); the replay's counts are committed in `fixtures/voice-eval-baseline.json`, and the
// gate (`--check`) fails when a change moves them, on the same file. A change to `match`, `decide`
// or `weighProfiles` rewrites the baseline, so the PR shows its effect.
//   DATABASE_PATH=<the archive> bun run --cwd apps/voice-server eval:voices export   # freeze his answers again, then as below
//   bun run --cwd apps/voice-server eval:voices             # replay, print, rewrite the baseline
//   bun run --cwd apps/voice-server eval:voices --check     # the gate

import { join } from "node:path";

import { sha256Of } from "@life/server/src/core/hash";
import { APP_MACHINE_DIR } from "@life/server/src/core/platform";
import type { Db } from "@voice/db";
import { connect } from "@voice/db";
import { people, speakerAssignments, voiceSamples } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { recheckOf } from "../src/naming/sounds-like";
import { likeness, profilesWithout } from "../src/speakers/decide";
import type { ProfilesByModel } from "../src/speakers/profiles";
import { match, weighProfiles } from "../src/speakers/profiles";
import { speakerOf, voiceId } from "../src/store/people/assignments";
import { evidenceRows, strangerRows } from "../src/store/people/profiles";

export type Export = ReturnType<typeof exportVoices>;
type Sample = Export["samples"][number];

const clipSchema = z.object({
  conversationId: z.string(),
  durationSeconds: z.number(),
  embedding: z.array(z.number()),
  modelId: z.string(),
  modelRevision: z.string(),
});

const exportSchema = z.object({
  assignments: z.array(
    z.object({
      candidates: z
        .object({
          people: z.array(z.string()),
          unknown: z.boolean(),
        })
        .nullable(),
      jobId: z.string(),
      personId: z.string().nullable(),
      speakerLabel: z.string(),
      status: z.enum([
        "candidate",
        "media",
        "not_relevant",
        "person",
        "stranger",
        "unknown",
      ]),
      turnIndex: z.number().nullable(),
    })
  ),
  evidence: z.array(
    clipSchema.extend({
      isOwner: z.boolean(),
      personId: z.string(),
      sampleId: z.string(),
    })
  ),
  owner: z.string(),
  samples: z.array(
    clipSchema.extend({
      id: z.string(),
      jobId: z.string(),
      speakerLabel: z.string(),
      turnIndex: z.number(),
    })
  ),
  strangers: z.array(clipSchema),
});

type Outcome =
  | "ownerRight"
  | "ownerMissed"
  | "otherRight"
  | "nobodyRight"
  | "falseOwner"
  | "wrongPerson"
  | "leftUnnamed";

const voiceOf = (s: Sample) => voiceId(s.jobId, s.speakerLabel);

// His answer for a sampled turn, by the one read rule (`speakerOf`): for the turn, else for its
// voice; none when he never answered, answered several people (a fallback, not who spoke) or
// "Not relevant" (maybe someone he knows). A row without a person is "Not anyone I know" or media
// (its `status`): nobody he knows.
export function answers(data: Pick<Export, "assignments">) {
  const byJob = Map.groupBy(data.assignments, (a) => a.jobId);
  return (s: Pick<Sample, "jobId" | "speakerLabel" | "turnIndex">) => {
    const row = speakerOf(byJob.get(s.jobId), s.speakerLabel, s.turnIndex);
    return row?.candidates || row?.status === "not_relevant" ? undefined : row;
  };
}

function outcome(
  owner: string,
  truth: string | null,
  said: string | null
): Outcome {
  if (truth === owner) {
    return said === owner ? "ownerRight" : "ownerMissed";
  }
  if (said === truth) {
    return truth !== null && truth !== "" ? "otherRight" : "nobodyRight";
  }
  if (said === owner) {
    return "falseOwner";
  }
  return said !== null && said !== "" ? "wrongPerson" : "leftUnnamed";
}

// One answered voice replayed: each judged turn's outcome, his likeness for each turn inside a voice
// recognized as him, and whether the voice holds him, him and another, and was credited to him.
function scoreVoice(
  owner: string,
  judged: { s: Sample; truth: string | null }[],
  voice: Sample[],
  profiles: ProfilesByModel
) {
  const r = match(voice, profiles);
  const ownerProfile = profiles
    .get(r.model ?? "")
    ?.people.find((p) => p.isOwner);
  const credited = r.personId === owner;
  const holdsHim = judged.some((j) => j.truth === owner);
  return {
    another: holdsHim && judged.some((j) => j.truth !== owner),
    credited,
    holdsHim,
    turns: judged.map(({ s, truth }) => {
      const turn = r.turns.find((t) => t.turnIndex === s.turnIndex);
      return {
        his: truth === owner,
        likeness:
          credited && ownerProfile
            ? likeness(s.embedding, ownerProfile.exemplars)
            : null,
        outcome: outcome(owner, truth, turn ? turn.personId : r.personId),
      };
    }),
  };
}

// Every model's profiles, to judge a job without any conversation its samples were cut in
// (speakers/decide.ts `profilesWithout`): a sample keeps the conversation it was cut for, and a job's can differ.
export function profilesOf({
  evidence,
  strangers,
}: Pick<Export, "evidence" | "strangers">) {
  const all = weighProfiles(evidence, strangers);
  return (conversations: Set<string>): ProfilesByModel =>
    new Map(
      [...all].map(([m, p]) => [m, profilesWithout(p, conversations)] as const)
    );
}

// Every answered voice, each conversation's against profiles rebuilt without it.
function replay(data: Export) {
  const answerOf = answers(data);
  const without = profilesOf(data);
  const all = without(new Set());
  return [...Map.groupBy(data.samples, (s) => s.jobId).values()].flatMap(
    (inJob) => {
      const profiles = without(new Set(inJob.map((s) => s.conversationId)));
      return [...Map.groupBy(inJob, voiceOf).values()].flatMap((voice) => {
        const judged = voice.flatMap((s) => {
          const answer = answerOf(s);
          return answer ? [{ s, truth: answer.personId }] : [];
        });
        const own = voice.filter((s) => answerOf(s)?.turnIndex === null);
        const namedPersonId = own[0] && answerOf(own[0])?.personId;
        return judged.length > 0
          ? [
              {
                ...scoreVoice(data.owner, judged, voice, profiles),
                recheck:
                  namedPersonId !== undefined &&
                  namedPersonId !== null &&
                  namedPersonId !== "" &&
                  Boolean(
                    recheckOf(
                      own,
                      namedPersonId,
                      all,
                      new Set(own.map((s) => s.conversationId))
                    )
                  ),
              },
            ]
          : [];
      });
    }
  );
}

export function evaluate(data: Export) {
  const voices = replay(data);
  const turns = voices.flatMap((v) => v.turns);
  const counts: Record<Outcome, number> = {
    falseOwner: 0,
    leftUnnamed: 0,
    nobodyRight: 0,
    otherRight: 0,
    ownerMissed: 0,
    ownerRight: 0,
    wrongPerson: 0,
  };
  for (const t of turns) {
    counts[t.outcome] += 1;
  }
  const inside = (his: boolean) =>
    turns.flatMap((t) =>
      t.likeness !== null && t.his === his ? [t.likeness] : []
    );
  return {
    // Voices holding his voice, those also holding another voice or nobody he knows, and of those,
    // the ones credited to him.
    clusters: {
      creditedWithAnother: voices.filter((v) => v.another && v.credited).length,
      holdingHim: voices.filter((v) => v.holdsHim).length,
      holdingHimAndAnother: voices.filter((v) => v.another).length,
    },
    counts,
    // His likeness, per turn inside a voice recognized as him: his own turns and the others'.
    insideHim: { his: inside(true), others: inside(false) },
    rechecks: voices.filter((v) => v.recheck).length,
    turns: turns.length,
  };
}

// What the eval reads, read-only, inside the server's container: voices and his answers, never a
// transcript's text.
export function exportVoices(db: Db) {
  // One snapshot (the script opens the file read-only).
  return db.transaction((tx) => {
    const owner = tx
      .select({ id: people.id })
      .from(people)
      .where(eq(people.isOwner, true))
      .get();
    if (!owner) {
      throw new Error("no owner");
    }
    return {
      assignments: tx
        .select({
          candidates: speakerAssignments.candidates,
          jobId: speakerAssignments.jobId,
          personId: speakerAssignments.personId,
          speakerLabel: speakerAssignments.speakerLabel,
          status: speakerAssignments.status,
          turnIndex: speakerAssignments.turnIndex,
        })
        .from(speakerAssignments)
        .where(eq(speakerAssignments.source, "owner"))
        .all(),
      evidence: evidenceRows(tx),
      owner: owner.id,
      samples: tx
        .select({
          conversationId: voiceSamples.conversationId,
          durationSeconds: voiceSamples.durationSeconds,
          embedding: voiceSamples.embedding,
          id: voiceSamples.id,
          jobId: voiceSamples.jobId,
          modelId: voiceSamples.modelId,
          modelRevision: voiceSamples.modelRevision,
          speakerLabel: voiceSamples.speakerLabel,
          turnIndex: voiceSamples.turnIndex,
        })
        .from(voiceSamples)
        .all(),
      strangers: strangerRows(tx),
    };
  });
}

const quantiles = (xs: number[]) => {
  const sorted = xs.toSorted((a, b) => a - b);
  return [0.1, 0.25, 0.5, 0.75, 0.9].map((q) =>
    (sorted[Math.floor(q * (sorted.length - 1))] ?? Number.NaN).toFixed(2)
  );
};

const ANSWERED = join(APP_MACHINE_DIR, "voice", "answered-voices.json");
const BASELINE = `${import.meta.dir}/../fixtures/voice-eval-baseline.json`;

if (import.meta.main) {
  if (Bun.argv.includes("export")) {
    const url = process.env.DATABASE_PATH;
    if (url === undefined || url === "") {
      throw new Error("DATABASE_PATH is not set");
    }
    await Bun.write(
      ANSWERED,
      JSON.stringify(exportVoices(connect(url, { readonly: true })))
    );
  }
  if (!(await Bun.file(ANSWERED).exists())) {
    process.stdout.write(`voice eval: skipped, no ${ANSWERED}\n`);
    process.exit(0);
  }
  const answered = await sha256Of(ANSWERED);
  const { clusters, counts, insideHim, rechecks, turns } = evaluate(
    exportSchema.parse(await Bun.file(ANSWERED).json())
  );
  const result = { answered, clusters, counts, rechecks, turns };
  if (Bun.argv.includes("--check")) {
    const baseline: unknown = await Bun.file(BASELINE).json();
    const baselineAnswered =
      typeof baseline === "object" &&
      baseline !== null &&
      "answered" in baseline
        ? baseline.answered
        : undefined;
    // His answers frozen again on another branch: that branch's baseline judges them.
    if (baselineAnswered !== answered) {
      process.stdout.write(
        "voice eval: skipped, the baseline was made from other answers\n"
      );
    } else if (!Bun.deepEquals(baseline, result)) {
      process.stderr.write(
        `voice eval: the replay moved; run eval:voices to rewrite the baseline\nbefore ${JSON.stringify(baseline)}\nafter  ${JSON.stringify(result)}\n`
      );
      process.exit(1);
    }
    process.exit(0);
  }
  await Bun.write(BASELINE, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({ clusters, counts, rechecks, turns }, null, 2)}\n`
  );
  process.stdout.write("his likeness inside his voices, 10/25/50/75/90%:\n");
  process.stdout.write(
    `  his turns (${insideHim.his.length}) ${quantiles(insideHim.his).join(" ")}\n`
  );
  process.stdout.write(
    `  others' (${insideHim.others.length}) ${quantiles(insideHim.others).join(" ")}\n`
  );
}
