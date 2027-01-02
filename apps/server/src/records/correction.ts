import { z } from "zod";

import { ClosenessLevel } from "./closeness-line";
import {
  ContentHash,
  EpisodeId,
  isoDateTime,
  PersonRef,
  SubjectRef,
  UnitId,
} from "./fields";
import { GoalText, NextStep, PINNED } from "./matter";
import { ObservationId } from "./observation";

const Correcting = {
  at: isoDateTime,
  note: z.string().optional(),
  schemaVersion: z.literal(1),
};

/** A page's sections, in page order (`SECTIONS`, page-format.ts): views and health on the owner's page only, between_us on a close person's (`layoutOf`). */
export const PageSection = z.enum([
  "views",
  "health",
  "between_us",
  "now",
  "earlier",
]);

/**
 * Words removed from the middle of one line, identified by their places in it and the digest of what was there (never the
 * words themselves): a read blanks `from` to `to` when the digest is the words it finds there, and nothing otherwise.
 */
export const Cut = z
  .object({
    digest: ContentHash,
    from: z.int().min(0),
    ref: z.string().min(1),
    to: z.int().min(0),
  })
  .strict()
  .refine((c) => c.to > c.from, {
    message: "a cut removes at least one character",
  });

export type Cut = z.infer<typeof Cut>;

/**
 * memory/corrections.jsonl: what the owner told Life, append-only, written by a Claude session when he says it in
 * conversation (`bun life memory correct`) and by the pages step when it finds him editing a page file. Every
 * rebuild respects it. `wrong` and `not-important` hide observations (on one page when `page` is set, else
 * everywhere); `outdated` says observations were true and are not anymore (a promise kept, a to-do done; `outcome` `dropped`: his
 * word that it won't be done and is no longer wanted, his Drop; absent, the reason is not said): each is retired as history, by itself; `keep-mine` is a page line that stays as written; `this-is` says a handle or name is a person (everywhere, or only in the one conversation `inConversation` names),
 * `not-this-person` that it is not, `same-person` that two person refs are one (`from` folds into `to`); `reread`
 * says units were read wrong (a fact under the wrong person, say): each is extracted again when its day is next read.
 * `owner-request-dismissed` is his word that one of Life's own questions (`DISMISSIBLE_OWNER_REQUESTS`) is not worth asking, by its ref
 * (his "I don't care", tapped or said): it is never asked again (`readRequestsForOwner`); his word only. A name's is `name:<nameKey>`.
 * `matter-reopened` is historical observation restoration, identified by steps (`PINNED`, read only): every `outdated` on them
 * before it is lifted (`outdatedBy`), and a link whose evidence came before it ends nothing (`readMatterRecords`);
 * a later `outdated` closes them again. `matter-direction` and `matter-important` are retired (Life picks goal,
 * next step, importance, icon and projects itself): kept parse-only so historical `corrections.jsonl` lines still read,
 * ignored by every reader, refused by writers (`RETIRED_MATTER_CORRECTION_KINDS`).
 * `deferred` is his Later on any check, by its `ref`: until `until` (an instant Life picked, or a
 * `later` instruction's; one naming home, 24 hours, ended when read once he arrived home), the latest for a ref wins (replaced `your-move-not-now` on 25 Nov 2026). `step-not-yet` is his "Not yet" on a `your move` or `ending` check: keeps the step and matter open with its due date unchanged (never a deferral or snooze on the matter log) and persists the exact `until` when Life asks again. `not-at-organization` is
 * his No on an at organization card: `person` is not at `organization`, and that pair is never asked again (life#874).
 * `move-ended` is what his Mark step done or Drop on a your move card (`ref`) closed: its `steps`, their to-do `items`, and the
 * accepted end event id (`matterEventId`; historical matterRev is never Undo authority); his Undo takes back exactly that (`moveEndToUndoOf`), never read as an ending.
 * `deleted` is his word that something goes from his memory: `refs` (units, facts, episodes, messages, turns, files, matters,
 * cards) whose line is gone, and `cuts` (words inside a line, by their places and a digest, never the words themselves).
 * `oldHashes` are the hashes of the units it changed, so a fact read from those words is deleted, not replaced; `shown`
 * the derived reads (a persona, a history's month, a situation) it was shown to, which must be redone before they show
 * again. `withSources` preserves prior requests. New writes set it false. Originals are never purged.
 */
export const isMatterCardRef = (ref: string): boolean =>
  ref.startsWith("move:") || ref.startsWith("matter_");

/** Retired matter-override and dismissal correction kinds: ignored at read, refused by writers. */
export const RETIRED_MATTER_CORRECTION_KINDS: ReadonlySet<string> = new Set([
  "matter-direction",
  "matter-feedback",
  "matter-icon",
  "matter-important",
  "matter-project",
  "new-matter-dismissed",
]);

/** Parse-only schemas for historical `corrections.jsonl` lines whose kinds are retired (ignored at read). */
const RETIRED_MATTER_KINDS = [
  z
    .object({
      ...Correcting,
      goal: GoalText.optional(),
      kind: z.literal("matter-direction"),
      nextStep: NextStep.optional(),
      ...PINNED,
    })
    .strict(),
  z
    .object({
      ...Correcting,
      important: z.boolean(),
      kind: z.literal("matter-important"),
      ...PINNED,
    })
    .strict(),
] as const;

export const Correction = z
  .discriminatedUnion("kind", [
    z
      .object({
        ...Correcting,
        kind: z.enum(["wrong", "not-important"]),
        // Observations (obs_…) and, from 18 Oct, episodes (ep_…).
        observations: z.array(z.union([ObservationId, EpisodeId])).min(1),
        page: SubjectRef.optional(),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("outdated"),
        observations: z.array(ObservationId).min(1),
        outcome: z.literal("dropped").optional(),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("keep-mine"),
        page: SubjectRef,
        section: PageSection,
        text: z.string().min(1),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        // `source|key` of the conversation he said it in (`conversationKeyOf`): then the name reads so only there.
        inConversation: z.string().min(1).optional(),
        kind: z.literal("this-is"),
        nameOrHandle: z.string().min(1),
        person: PersonRef,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("not-this-person"),
        nameOrHandle: z.string().min(1),
        person: PersonRef,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        from: PersonRef,
        kind: z.literal("same-person"),
        to: PersonRef,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("reread"),
        units: z.array(UnitId).min(1),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("observations-restored"),
        observations: z.array(z.string().startsWith("obs_")).min(1),
      })
      .strict(),
    ...RETIRED_MATTER_KINDS,
    z
      .object({
        ...Correcting,
        kind: z.literal("owner-request-dismissed"),
        ref: z.string().min(1),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        /** His `later` instruction named home: it ends at his next arrival home (`laterUntilOf`), else at `until`. */
        home: z.literal(true).optional(),
        kind: z.literal("deferred"),
        /** The matter his Later held (`laterOnOf`, at his answer): his Undo lifts it, wherever it was folded since. */
        matter: z.string().min(1).optional(),
        ref: z.string().min(1),
        until: isoDateTime,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("step-not-yet"),
        /** The matter holding the step, kept open (never deferred or snoozed). */
        matter: z.string().min(1).optional(),
        /** The card ref (`move:<matter>/<step>` or `matter_<id>`). */
        ref: z.string().min(1),
        /** The step ref kept open, with its due date unchanged. */
        step: z.string().min(1).optional(),
        /** Persisted return time for when Life asks again (never after a known future deadline). */
        until: isoDateTime,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("matter-reopened"),
        ...PINNED,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        /** Its context and the line that raised it (`said`), as he saw them, for that row too. */
        context: z.string().nullable().optional(),
        dropped: z.literal(true).optional(),
        /** Its to-do items (ledger keys): ticked, or removed on his Drop (`dropped`). */
        items: z.array(z.string().min(1)),
        kind: z.literal("move-ended"),
        matter: z.string().min(1),
        matterEventId: z.string().min(1).optional(),
        /** Historical revision, parsed only; new Undo uses the accepted event id. */
        matterRev: z.number().int().optional(),
        ref: z.string().startsWith("move:"),
        said: z
          .object({
            at: z.string().nullable(),
            by: z.string().nullable(),
            channel: z.string().nullable(),
            text: z.string(),
            to: z.string().nullable(),
          })
          .strict()
          .nullable()
          .optional(),
        steps: z.array(z.string().min(1)).min(1),
        /** The card's title as he saw it (its step's words), for its settled row while his Undo shows. */
        title: z.string(),
        /** When its `context` and `said` were read for his tap: a deletion at or after it hides them. */
        wordsReadAt: isoDateTime.optional(),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("not-at-organization"),
        organization: PersonRef,
        person: PersonRef,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("closeness"),
        person: PersonRef,
        personal: ClosenessLevel.optional(),
        work: ClosenessLevel.optional(),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        cuts: z.array(Cut).default([]),
        /**
         * Historical version keys, parsed for stored lines only. New deletions name matter events instead.
         */
        keptMatterVersions: z
          .array(
            z
              .object({
                dropped: z.array(z.string().min(1)).min(1),
                key: z.string().min(1),
              })
              .strict()
          )
          .min(1)
          .optional(),
        kind: z.literal("deleted"),
        /** The hashes of the units it changed, as they stood before it. */
        oldHashes: z.array(ContentHash).default([]),
        refs: z.array(z.string().min(1)).default([]),
        /** A digest of his words (`deleteFromMemory`): they could quote what he deleted, so they are never stored. */
        said: z.string().trim().min(1).max(300),
        /** The derived reads shown those words (a persona, a history's month, a situation), by their keys. */
        shown: z.array(z.string().min(1)).default([]),
        withSources: z.boolean(),
      })
      .strict(),
  ])
  .refine((c) => c.kind !== "deleted" || c.refs.length + c.cuts.length > 0, {
    message: "a deletion names refs, cuts or both",
  })
  .refine(
    (c) =>
      c.kind !== "matter-direction" ||
      (c.goal !== undefined && c.goal !== "") ||
      (c.nextStep !== undefined && c.nextStep !== ""),
    {
      message: "a matter-direction gives a goal, a next step or both",
    }
  )
  .refine(
    (c) =>
      c.kind !== "closeness" ||
      c.personal !== undefined ||
      c.work !== undefined,
    {
      message: "a closeness correction names a personal or a work level",
    }
  );

/** Historical matter corrections still parse, but no new writer can append them. */
const READ_ONLY_CORRECTION_KINDS = new Set([
  ...RETIRED_MATTER_CORRECTION_KINDS,
  "matter-reopened",
]);

export const WritableCorrection = Correction.refine(
  (c) => !READ_ONLY_CORRECTION_KINDS.has(c.kind),
  { message: "a historical matter correction cannot be written" }
);

export type Correction = z.infer<typeof Correction>;
