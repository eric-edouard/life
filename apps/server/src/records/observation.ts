import { z } from "zod";
import { digest } from "../core/hash";
import { SourceName } from "../core/names";
import {
  Birthday,
  ContentHash,
  EpisodeId,
  isoDate,
  isoDateTime,
  MadeBy,
  PersonRef,
  SubjectRef,
  slug,
  UnitId,
} from "./fields";
import { GoalText, NextStep, PINNED } from "./matter";
import { MatterIconKey } from "./matter-icon";
import { MemoryType } from "./unit";

// Memory's observations (memory/observations/, docs/SCHEMA.md) and what reads or corrects them: extractions,
// supersessions, corrections, inferred people and repos, imports, closeness.

/** How a claim was said: as true, as settled for later, about a third person, or only conditionally (a hypothesis, a quote). */
export const Modality = z.enum(["fact", "plan", "reported", "conditional"]);

const Correcting = {
  at: isoDateTime,
  note: z.string().optional(),
  schemaVersion: z.literal(1),
};

export const ObservationId = z.string().regex(/^obs_[0-9a-f]{12}$/);

/** Inferred people below this confidence are remembered but not linked to; the next day that sees them asks again. */
export const INFERRED_USE_AT = 0.5;

/** Inferred people at or above this confidence are taken as who Life says, never asked about (his decision of 20 Nov 2026). */
export const INFERRED_SURE_AT = 0.85;

/** Whether a guess is settled and never asked about: Life is sure of it, or it is an organization (his OK of 20 Nov 2026). */
export const isSettledGuess = (
  r: Pick<InferredPerson, "confidence" | "isOrganization">
) => r.confidence >= INFERRED_SURE_AT || r.isOrganization === true;

/** The people outside the directory (inferred, or named by his Contacts) not folded into another (`foldsOf`): one id per person. */
export const unfoldedOf = <P extends { id: string }>(
  people: P[],
  canon: (ref: string) => string
) => people.filter((p) => canon(`person:${p.id}`) === `person:${p.id}`);

/** L2: one small dated claim, cited to the exact place in its source. memory/observations/<yyyy-mm>.jsonl. */
export const Observation = z
  .object({
    /** The one person or project the claim is about (from memory-extract.v3; `subjects` also lists who it mentions). */
    about: SubjectRef.optional(),
    /** An id from truth/areas.yaml, or null when none fits. */
    area: slug.nullable(),
    /** When it was said or written (the cited line's time). */
    at: isoDateTime,
    confidence: z.number().min(0).max(1),
    /** Local day of `at` in `tz`. */
    date: isoDate,
    /** obs_ + hash of unit, type, quote and claim: re-extracting the same thing gives the same id. */
    id: ObservationId,
    importance: z.int().min(1).max(3),
    madeBy: MadeBy.extend({ unitHash: z.string() }).strict(),
    modality: Modality.optional(),
    /** Verbatim from the source text the model read; code checked it is there. */
    quote: z.string().min(1).max(600),
    schemaVersion: z.literal(1),
    source: z
      .object({
        channel: SourceName,
        // The voice server: jobId:turnIndex@capturedAt; chats and mail: the message id.
        ref: z.string().min(1),
      })
      .strict(),
    /** Who said or wrote the cited line: person:<slug>, unknown:<label>, or agent:<name> (an agent's report, never a person). */
    speaker: z.string(),
    /**
     * The handle or name the cited line's author came from (a chat sender; for a voice, the voice server's id, else its name), from
     * 21 Oct 2026: readers resolve it again (`aboutNow`), so a later identity fix needs no new reading.
     */
    speakerFrom: z.string().optional(),
    /** A readable name for an unknown speaker (the 1:1 chat's title), next to the raw id in `speaker`. */
    speakerName: z.string().optional(),
    /** People and projects the claim is about. */
    subjects: z.array(SubjectRef),
    text: z.string().min(1).max(500),
    type: MemoryType.exclude(["nothing"]),
    tz: z.string(),
    unit: UnitId,
    validFrom: isoDate.nullable(),
    validTo: isoDate.nullable(),
    /** A date or deadline the claim carries. */
    when: isoDate.nullable(),
  })
  .strict();

export type Observation = z.infer<typeof Observation>;

/** Which units an extractor version has read: memory/extracted.jsonl, one line per unit and run. */
export const Extracted = z
  .object({
    at: isoDateTime,
    /** This reading kept the readings before it and read only the lines after theirs (`lines` of the last standing one). */
    continues: z.literal(true).optional(),
    /**
     * How many of a unit's lines this reading covered; only a chat or mail day continues from it
     * (`continuedFrom`). Rows written before it lack it, and such a unit is read whole.
     */
    lines: z.int().min(1).optional(),
    observations: z.int().min(0),
    /** Written 21 Oct 2026 only (the unit's people then); ignored since: who someone is is resolved when read. */
    people: z.array(z.string()).optional(),
    prompt: z.string(),
    run: z.string(),
    schemaVersion: z.literal(1),
    unit: z.string(),
    unitHash: z.string(),
    /** Not read: a unit read before that its latest verdict no longer keeps; its facts are replaced by none. */
    unkept: z.literal(true).optional(),
  })
  .strict();

export type Extracted = z.infer<typeof Extracted>;

/** A name Life could not map to truth/: memory/unresolved.jsonl. */
export const Unresolved = z
  .object({
    at: isoDateTime,
    date: isoDate,
    nameAsWritten: z.string().min(1),
    observation: z.string().optional(),
    schemaVersion: z.literal(1),
    unit: z.string(),
    via: z.enum(["model", "speaker"]),
  })
  .strict();

export type Unresolved = z.infer<typeof Unresolved>;

/**
 * memory/supersessions.jsonl: an observation a newer one replaces, written by code (the ledger itself is never edited):
 * by extraction, when later lines of an episode show it is no longer true, or (before memory-extract.v3) while
 * consolidating a `page`. The older one holds until `validTo`.
 */
export const Supersession = z
  .object({
    at: isoDateTime,
    by: ObservationId,
    madeBy: MadeBy,
    observation: ObservationId,
    page: SubjectRef.optional(),
    schemaVersion: z.literal(1),
    validTo: isoDate,
    why: z.string().max(300),
  })
  .strict();

export type Supersession = z.infer<typeof Supersession>;

/** How close someone is to the owner, in his personal life or his work: `faded` was close, not any more. */
export const ClosenessLevel = z.enum([
  "inner",
  "regular",
  "acquaintance",
  "faded",
]);

export type ClosenessLevel = z.infer<typeof ClosenessLevel>;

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
 * `matter-direction` is his goal or next step for a matter, pinned by its steps (all of them, as `read_matter` lists
 * them): his goal always wins over Life's draft, his next step until the matter gets a new step (`directionsOf`).
 * `new-matter-dismissed` is his Dismiss on a new matter check, pinned by its steps: that matter is never offered again.
 * `decision-dismissed` is his word that one of Life's own questions (`DISMISSABLE_DECISIONS`) is not worth asking, by its ref
 * (his "I don't care", tapped or said): it is never asked again (`decisionsNow`); his word only. A name's is `name:<nameKey>`.
 * `matter-important` is his one mark on a matter, on or off, pinned by its steps: the latest for a matter wins
 * (`importantIdsOf`); his word only, never Life's or an agent's. `matter-icon` is his pick of a matter's icon, pinned by
 * its steps: the latest for a matter wins, null gives it back to Life's pick (`chosenIconsOf`); his word only.
 * `matter-project` is his word of which project of his directory a matter is of, pinned by its steps: the latest for a
 * matter wins, and its projects are that one alone (`matterBookOf`), so the worker that takes it follows (`agentForMatterOf`);
 * his word only. `matter-reopened` is his Reopen on a closed matter, pinned by its steps: every `outdated` on them
 * before it is lifted (`outdatedBy`), a link whose evidence came before it ends nothing (`readMatterRecords`), and a
 * Life draft reading the matter over before it is dropped (`readMatterPins`); a later `outdated` closes them again.
 * These five keep the matter's id beside its steps (`PINNED`): between matters holding the same steps,
 * the one he picked. `deferred` is his Later on any check, by its `ref`: until `until` (an instant Life picked, or a
 * `later` instruction's; one naming home, 24 hours, ended when read once he arrived home), the latest for a ref wins (replaced `your-move-not-now` on 25 Nov 2026). `not-at-organization` is
 * his No on an at organization card: `person` is not at `organization`, and that pair is never asked again (life#874).
 * `move-ended` is what his Mark as done or Drop on a your move card (`ref`) closed: its `steps`, their to-do `items`, and the
 * matter log's revision it left (`matterRev`; lines before #2443's E2b-2 hold a version's `rev`); his Undo takes back exactly that (`moveEndToUndoOf`), never read as an ending.
 * `deleted` is his word that something goes from his memory: `refs` (units, facts, episodes, messages, turns, files, matters,
 * cards) whose line is gone, and `cuts` (words inside a line, by their places and a digest, never the words themselves).
 * `oldHashes` are the hashes of the units it changed, so a fact read from those words is deleted, not replaced; `shown`
 * the derived reads (a persona, a history's month, a situation) it was shown to, which must be redone before they show
 * again. `withSources`: his word covers the copies in the sources too (raw text in an app's store, the voice server, a backup
 * stays as it is until code can purge it). Never a person, a project or an area: those are `change_directory_entry`'s.
 */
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
        goal: GoalText.optional(),
        kind: z.literal("matter-direction"),
        nextStep: NextStep.optional(),
        ...PINNED,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("decision-dismissed"),
        ref: z.string().min(1),
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("new-matter-dismissed"),
        steps: z.array(z.string().min(1)).min(1),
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
        important: z.boolean(),
        kind: z.literal("matter-important"),
        ...PINNED,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        icon: MatterIconKey.nullable(),
        kind: z.literal("matter-icon"),
        ...PINNED,
      })
      .strict(),
    z
      .object({
        ...Correcting,
        kind: z.literal("matter-project"),
        project: z.string().min(1),
        ...PINNED,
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
        /** The matter store's version his tap wrote, when it wrote one: his Undo puts back the one before it. */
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
         * The matter versions it reached (`matter:<id>:<rev>`) whose own words don't hold the deleted words: each
         * reads on without the refs it drops. Absent on deletions before 6 Dec 2026: every version they reached is hidden.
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
  .refine((c) => c.kind !== "matter-direction" || !!(c.goal || c.nextStep), {
    message: "a matter-direction gives a goal, a next step or both",
  })
  .refine((c) => c.kind !== "closeness" || !!(c.personal || c.work), {
    message: "a closeness correction names a personal or a work level",
  });

export type Correction = z.infer<typeof Correction>;

/** What a person outside the directory goes by: handles (a phone, an email, a network's id) or names, at least one. */
const NamesOrHandles = z.array(z.string().min(1)).min(1);

/** The id prefix of people Life inferred; truth ids never start with it, so the two never collide. */
export const INFERRED_PREFIX = "inf_";

/**
 * memory/people-inferred.jsonl: who Life thinks an unknown handle or name is, from the messages and observations
 * around it. Model-owned and append-only (the latest record for a name or handle wins); used automatically below truth/ and
 * the owner's corrections, and never written into truth/.
 */
export const InferredPerson = z
  .object({
    area: slug.nullable(),
    at: isoDateTime,
    confidence: z.number().min(0).max(1),
    /** Quotes from the messages the guess rests on, each in a unit: code checked every quote is in it. */
    evidence: z
      .array(z.object({ quote: z.string().min(1), unit: z.string() }).strict())
      .min(1),
    id: z.string().regex(/^inf_[a-z0-9-]+$/),
    /** A business, a bot or a notification sender (never asked about, `isSettledGuess`); absent on guesses made before v9, asked once more (`answeredBy`). */
    isOrganization: z.boolean().optional(),
    madeBy: MadeBy,
    /** A name when the messages give one, else a short description ("the plumber changing the shop sink"). */
    name: z.string().min(1),
    /** Handles (phone, WhatsApp id, a network's id) or names this person goes by. */
    namesAndHandles: NamesOrHandles,
    /**
     * The person it is, anyone on the call's map (truth/, his Contacts or an earlier guess), when the call judged it is
     * them (used as them from INFERRED_USE_AT, `foldsOf`); null when it judged no one there is.
     */
    person: PersonRef.nullable().optional(),
    project: slug.nullable(),
    relation: z.string().min(1),
    schemaVersion: z.literal(1),
  })
  .strict();

export type InferredPerson = z.infer<typeof InferredPerson>;

/** The id prefix of the people his Contacts name (`ContactPerson`); truth ids never start with it either. */
export const CONTACT_PREFIX = "con_";

/**
 * memory/people-contacts.jsonl: a card of his Contacts whose handle appears in his messages, as Contacts name it. Written
 * by code (the night's `writeContactPeople`), append-only: a card's latest line gives its name, and its handles only
 * grow. Who it is does not rest on the card any more: a card he deletes keeps its person (his answer, 12 Nov 2026).
 * Used below truth/ and above Life's own guesses (`readingOf`): his Contacts are his word on who a number is.
 */
export const ContactPerson = z
  .object({
    at: isoDateTime,
    /** The card's birthday when Contacts held one; a line without it is a card whose birthday Life did not hold. */
    birthday: Birthday.optional(),
    /** The card's own id in Contacts; the person's id is derived from it (`contactIdOf`), never from a name. */
    card: z.string().min(1),
    /** The card's phones and emails, as written. */
    handles: NamesOrHandles,
    name: z.string().min(1),
    schemaVersion: z.literal(1),
  })
  .strict();
export type ContactPerson = z.infer<typeof ContactPerson>;

/** A contact person's id: the prefix and a digest of its card's id. */
export const contactIdOf = (card: string) =>
  `${CONTACT_PREFIX}${digest("sha1", card, 12)}`;

/**
 * memory/imported.jsonl: whether a conversation of his claude.ai or ChatGPT export is about his life (people, plans,
 * decisions, himself) or only work with the assistant, as the fast model judged it from his pruned messages
 * (`memory/imports.ts`). Model-owned and append-only, the latest line per conversation wins; only kept ones are read
 * (`sources/assistants.ts`).
 */
export const Imported = z
  .object({
    at: isoDateTime,
    conversation: z.string().min(1),
    /** A hash of the conversation's latest version as the model reads it (its title and the start of his kept messages), before twins in other conversations are dropped; lines from before have none. */
    hash: z.string().optional(),
    keep: z.boolean(),
    madeBy: MadeBy,
    schemaVersion: z.literal(1),
    why: z.string().min(1).max(300),
  })
  .strict();

export type Imported = z.infer<typeof Imported>;

/**
 * memory/closeness.jsonl: how close each person is to the owner, personal and work apart, as the fast model judged it
 * from what code counted (`closeness.ts`): `service` is a business or a bot, not a person. `counts` is the counts it
 * judged, rounded, so it is asked again only when they move. The latest line per person holds; his `closeness`
 * correction wins over it.
 */
export const Closeness = z
  .object({
    at: isoDateTime,
    counts: z.string(),
    madeBy: MadeBy,
    person: PersonRef,
    personal: ClosenessLevel,
    schemaVersion: z.literal(1),
    service: z.boolean(),
    why: z.string().min(1).max(300),
    work: ClosenessLevel,
  })
  .strict();

export type Closeness = z.infer<typeof Closeness>;

/** Someone outside the directory, as every listing of people needs them: a contact person, or one Life inferred. */
export interface PersonOutsideDirectory {
  /** A guess's confidence; a contact person has none. */
  confidence?: number;
  id: string;
  kind: "contact" | "inferred";
  name: string;
  namesAndHandles: string[];
  relation: string;
}

/** What Life says of someone it knows only from his Contacts: a card names them, nothing tells what they are to him. */
export const IN_CONTACTS = "in his Contacts";

/** Everyone outside the directory, folded or not (`unfoldedOf` for one id per person): the contact people, then the inferred. */
export const peopleOutsideDirectoryOf = (
  contacts: { handles: string[]; id: string; name: string }[],
  inferred: InferredPerson[]
): PersonOutsideDirectory[] => [
  ...contacts.map((c) => ({
    id: c.id,
    kind: "contact" as const,
    name: c.name,
    namesAndHandles: c.handles,
    relation: IN_CONTACTS,
  })),
  ...inferred.map((p) => ({
    confidence: p.confidence,
    id: p.id,
    kind: "inferred" as const,
    name: p.name,
    namesAndHandles: p.namesAndHandles,
    relation: p.relation,
  })),
];
