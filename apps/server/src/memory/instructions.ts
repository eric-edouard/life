import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { clock } from "../core/clock";
import { appendJsonl, readAppended } from "../core/files";
import { digest, newId } from "../core/hash";
import { LIFE_CODE_DIR } from "../core/paths";
import { readOwnerName } from "../models/prompt-parts";
import { isoDateTime } from "../records/fields";
import { MatterMode } from "../records/matter-event";
import { type HoldsDeleted, isGone } from "./deletions";
import { readMatterNow } from "./matters/matter-folds";
import { readOpenMattersIndexed } from "./matters/matter-index";
import { deletionsNow, MEMORY } from "./memory-files";

// What he wants of Life, in his words (an instruction: "never draft to my landlord", "keep it short"), each held to a
// scope and, when code enforces it, one effect of a closed list. Append-only, one synchronous line each, outside the
// lock like a correction (his yes of 25 Nov 2026, question 5). `recordInstruction` is the one writer, `instructionsFor`
// the one reader; a line is never rewritten: a correction is a new line that `replaces` an older one.

export const INSTRUCTIONS = join(MEMORY, "instructions.jsonl");

/** The effects code enforces (an instruction with none is text a model follows): each one's enforcement, by bundle, in the v4 plan. */
export const EFFECTS = [
  "quiet",
  "interrupt",
  "batch",
  "later",
  "drafts",
  "no-drafts",
  "handle",
  "prepare",
  "tell",
  "out",
  "intention",
  "style",
  "sensitive",
  "budget",
  "suppress",
  "catch",
  "offer",
  "private",
  "high-impact",
  "low-impact",
  "direct",
  "no-direct",
] as const;
/** A stored line's effects: `EFFECTS`, and `what-to-ask`, no longer asked for (the start migration turns each into `suppress`). */
const STORED_EFFECTS = [...EFFECTS, "what-to-ask"] as const;
type Effect = (typeof STORED_EFFECTS)[number];

/** Where an instruction holds: everything, or one person, project, matter or channel (a source, or a chat by its key). */
const SCOPE = /^(all|(person|project|matter|channel):\S+)$/;

/** What an asker gives `recordInstruction`: his instruction, its scope and words, and what it replaces. */
export const InstructionRequest = z
  .object({
    effect: z.enum(EFFECTS).optional(),
    /** An instruction it corrects: that one stops; nothing else it does not address changes. */
    replaces: z
      .string()
      .regex(/^ins_[0-9a-f]{12}$/)
      .optional(),
    /** His own words that gave it, verbatim (the door finds them in his ask). */
    said: z.string().min(1).max(2000),
    scope: z.string().regex(SCOPE),
    /** The instruction, as Life holds it, one or two lines. */
    text: z.string().min(1).max(500),
    until: isoDateTime.optional(),
  })
  .strict();
export const OwnerInstruction = InstructionRequest.extend({
  at: isoDateTime,
  effect: z.enum(STORED_EFFECTS).optional(),
  id: z.string().regex(/^ins_[0-9a-f]{12}$/),
  schemaVersion: z.literal(1),
}).strict();
export type OwnerInstruction = z.infer<typeof OwnerInstruction>;
type Instruction = OwnerInstruction;

/** Appends his instruction `r`, stamped now; its line. */
export function recordInstruction(r: z.input<typeof InstructionRequest>) {
  const line: Instruction = {
    ...InstructionRequest.parse(r),
    at: clock().toISOString(),
    id: newId("ins"),
    schemaVersion: 1,
  };
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [line]);
  return line;
}

/** Every instruction line as recorded, oldest first, replaced and deleted ones too: the action log's (`host/action-log.ts`). */
export const readInstructions = () =>
  readAppended(
    INSTRUCTIONS,
    OwnerInstruction,
    (last?: Instruction[]) => [...(last ?? [])],
    (all, i) => {
      all.push(i);
    }
  );

/** What a reader holds an instruction against: the matter, people, projects and channels at hand; `all` always holds. */
export interface InstructionSubject {
  channels?: readonly string[];
  matter?: string;
  people?: readonly string[];
  projects?: readonly string[];
}

const PERSON_PREFIX = /^person:/;
const MATTER_SCOPE = "matter:";
const scopesOf = (s: InstructionSubject) =>
  new Set([
    "all",
    ...(s.matter ? [`matter:${s.matter}`] : []),
    ...(s.people ?? []).map((p) => `person:${p.replace(PERSON_PREFIX, "")}`),
    ...(s.projects ?? []).map((p) => `project:${p}`),
    ...(s.channels ?? []).map((c) => `channel:${c}`),
  ]);

/** Whether `i` is in force now among `all`: no later line replaces it and its `until` has not passed. */
const isLiveOf = (i: Instruction, replaced: ReadonlySet<string>, now: Date) =>
  !(replaced.has(i.id) || (i.until && Date.parse(i.until) <= now.getTime()));

/** Every instruction in force now, oldest first: one he deleted (a `deleted` correction naming its id) is none. */
export function instructionsNow(now = clock()) {
  const all = readInstructions();
  const replaced = new Set(all.flatMap((i) => i.replaces ?? []));
  const d = deletionsNow();
  const matterNow = readMatterNow(d);
  // A line on a matter since folded holds on the matter it went into.
  return all
    .filter((i) => isLiveOf(i, replaced, now) && !isGone(i.id, d))
    .map((i) =>
      i.scope.startsWith(MATTER_SCOPE)
        ? {
            ...i,
            scope: `${MATTER_SCOPE}${matterNow(i.scope.slice(MATTER_SCOPE.length))}`,
          }
        : i
    );
}

/** His standing intentions in force now, oldest first: each opens one assignment (`openIntentions`, the desk's hand-out tick). */
export const intentionsNow = (now = clock()) =>
  instructionsNow(now).filter((i) => i.effect === "intention");

/** The ids of the instructions in force whose words (`said`, `text`) hold what a deletion removes: the door's preview. */
export const instructionsHolding = (holds: HoldsDeleted, now = clock()) =>
  instructionsNow(now).flatMap((i) =>
    holds([i.said, i.text], []) ? [i.id] : []
  );

/** His `suppress` and `catch` attention rules in force now, oldest first. */
export const matterRulesNow = (now = clock()) =>
  instructionsNow(now).filter(
    (i) => i.effect === "suppress" || i.effect === "catch" || i.effect === "out"
  );

const MATTER_OVERRIDES: readonly Effect[] = [
  "offer",
  "private",
  "high-impact",
  "low-impact",
  "direct",
  "no-direct",
];
/** His overrides of a matter's delivery (`offer`, `private`), importance (`high-impact`, `low-impact`) and pace (`direct`, `no-direct`) in force now, applied at read (`withOverridesOf`). */
export const matterOverridesNow = (now = clock()) =>
  instructionsNow(now).filter(
    (i) => i.effect !== undefined && MATTER_OVERRIDES.includes(i.effect)
  );

/** Per-subject 16-hex SHA-256 over the live `suppress`/`catch` rules matching `subject` (`instructionsOn`). Pure when `rules` is given. */
export function matterPolicyHash(
  subject: InstructionSubject,
  rules: readonly Pick<
    Instruction,
    "effect" | "id" | "scope" | "text" | "until"
  >[] = matterRulesNow()
): string {
  const scoped = instructionsOn(rules, subject).map((r) => [
    r.id,
    r.effect ?? null,
    r.scope,
    r.text,
    r.until ?? null,
  ]);
  return digest("sha256", JSON.stringify(scoped), 16);
}

/** Those of `list` on `subject`, in its order: of a scope it names (`all` always). Pure. */
export function instructionsOn<I extends Pick<Instruction, "scope">>(
  list: readonly I[],
  subject: InstructionSubject
) {
  const scopes = scopesOf(subject);
  return list.filter((i) => scopes.has(i.scope));
}

/** The instructions in force now on `subject`, oldest first: of a scope it names (`all` always), not replaced, not past `until`. */
export const instructionsFor = (subject: InstructionSubject, now = clock()) =>
  instructionsOn(instructionsNow(now), subject);

/** How narrow a scope is, by its kind: a matter's, then a person's or a channel's, then a project's, then everything. */
const NARROWNESS: Record<string, number> = {
  all: 3,
  channel: 1,
  matter: 0,
  person: 1,
  project: 2,
};
const narrowness = (scope: string) =>
  NARROWNESS[scope.split(":")[0] ?? ""] ?? 3;

type Ranked = Pick<Instruction, "at" | "effect" | "scope">;

/**
 * The one precedence among his instructions (pure), in time order (Nod's "a later correction changes only what it
 * addresses"): of those in `list` with one of `effects`, in each scope only its latest line stands ("no drafts to Kit",
 * then "you can draft to Kit again", grants), and a later line of a narrower scope kind replaces an earlier broader one
 * ("quiet this week", then "always interrupt me about the visa"). A later broader line never lifts an earlier narrower
 * one: both stand, and the reader's refusal-beats-grant decides (a later "quiet on everything" holds over an older
 * matter's "interrupt"; a later "drafts on the boat" never undoes "no drafts to Kit"). Oldest first; none given, none.
 */
export function decidingOf<I extends Ranked>(
  list: readonly I[],
  effects: readonly Effect[]
) {
  const latest = new Map<string, I>();
  for (const i of list
    .filter((x) => x.effect && effects.includes(x.effect))
    .toSorted((x, y) => x.at.localeCompare(y.at))) {
    // Moved to the end: lines of the same instant keep their file order.
    latest.delete(i.scope);
    latest.set(i.scope, i);
  }
  const lines = [...latest.values()];
  return lines.filter(
    (i, k) =>
      !lines
        .slice(k + 1)
        .some((later) => narrowness(later.scope) < narrowness(i.scope))
  );
}

/**
 * Whether the grant (`drafts`, `interrupt`) or its refusal (`no-drafts`, `quiet`) holds among `list` (`decidingOf`):
 * across the lines left a refusal beats a grant; undefined when neither is given. Pure.
 */
export function effectOf(
  list: readonly Ranked[],
  grant: Effect,
  refusal: Effect
): boolean | undefined {
  const deciding: Ranked[] = decidingOf(
    DIRECT_MEANS.includes(grant) ? withDirectOf(list, grant) : list,
    [grant, refusal]
  );
  return deciding.length === 0
    ? undefined
    : !deciding.some((i) => i.effect === refusal);
}

/**
 * What his `direct` ("answer their messages directly", his decision of 7 Dec 2026) reads as where it holds over
 * `no-direct`: its matters interrupt (`offer`, `high-impact`), its cards go at once (`interrupt`), and its events wake
 * their agent at once (`readIsDirect`). Never a send: a card's draft still waits for his answer.
 */
const DIRECT_MEANS: readonly Effect[] = ["interrupt", "offer", "high-impact"];

/** Whether his `direct` holds among `list` (one subject's), over `no-direct` (`effectOf`). Pure. */
export const isDirectOn = (list: readonly Ranked[]) =>
  effectOf(list, "direct", "no-direct") === true;

/** `list` with each deciding `direct` line read as `grant`, at its own time and scope, while `direct` holds. Pure. */
function withDirectOf(
  list: readonly Ranked[],
  grant: Effect
): readonly Ranked[] {
  if (!isDirectOn(list)) {
    return list;
  }
  const deciding = new Set(decidingOf(list, ["direct"]));
  return list.map((i) => (deciding.has(i) ? { ...i, effect: grant } : i));
}

/**
 * Whether his `direct` holds on a desk event, read once (a tick's): on its assignment's matter (merged ids followed;
 * its people and projects) or the event's own person, people, chat, source or matter. Without a `direct` line, false
 * at no cost. Its wake skips the settle (`nextWakeOf`); its matter's watch hears each message of its people
 * (`openWatchesOf`).
 */
export function readIsDirect(now = clock()) {
  if (!readInstructions().some((i) => i.effect === "direct")) {
    return () => false;
  }
  const lines = instructionsNow(now).filter(
    (i) => i.effect === "direct" || i.effect === "no-direct"
  );
  // ponytail: folds the matter log again beside `instructionsNow`'s, only while a `direct` line exists; share one fold if a tick feels it.
  const matterNow = readMatterNow(deletionsNow());
  const open = new Map(readOpenMattersIndexed().map((m) => [m.id, m]));
  return (matter: string | null | undefined, payload = "{}") => {
    const m = matter ? open.get(matterNow(matter)) : undefined;
    const e = payloadSubjectOf(payload);
    return isDirectOn(
      instructionsOn(lines, {
        channels: e.channels,
        matter: m?.id ?? (e.matter && matterNow(e.matter)),
        people: [...(m?.people ?? []), ...e.people],
        projects: m?.projects,
      })
    );
  };
}

/** Who and where a desk event is about, from its payload's facts (`person`, `people`, `chat`, `source`, `matter`). Pure. */
function payloadSubjectOf(payload: string) {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(payload) ?? {};
  } catch {
    // Not JSON: about nothing.
  }
  const text = (v: unknown) => (typeof v === "string" ? [v] : []);
  return {
    channels: [...text(p.chat), ...text(p.source)],
    matter: typeof p.matter === "string" ? p.matter : undefined,
    people: [
      ...text(p.person),
      ...(Array.isArray(p.people) ? p.people.flatMap(text) : []),
    ],
  };
}

/**
 * What Life may do on a matter unasked, by his word (a mode, the most restrained first): `out` stays silent, `tell`
 * delivers what he asked once, `prepare` stops at a draft or the facts he needs, `handle` does the next step its powers
 * allow. Sends stay his tap and payments his in every mode.
 */
export const MODES = MatterMode.options;
export type Mode = (typeof MODES)[number];

/**
 * The mode in force among `list` (`decidingOf`): across the lines left the most restrained; `handle` when he gave
 * none (he wants everything handled, his word of 3 Dec 2026). Other effects (`no-drafts`, `quiet`) are untouched by a
 * mode: each is its own precedence. Pure.
 */
export const modeOf = (list: readonly Ranked[]): Mode =>
  MODES.find((m) => decidingOf(list, MODES).some((i) => i.effect === m)) ??
  "handle";

/** Life's voice (`prompts/life-voice.md`), his name in it: how Life talks to him, an ask in the same voice as an answer. */
export const lifeVoice = () =>
  readFileSync(join(LIFE_CODE_DIR, "prompts", "life-voice.md"), "utf8")
    .trim()
    .replaceAll("{{owner}}", readOwnerName());

/**
 * What holds on every request a session makes, read fresh each time so it never fades in a long session or at a
 * compaction: Life's voice, then each `style` and `sensitive` instruction in force, whatever its scope.
 */
export const inForceOf = (now = clock()) =>
  [
    lifeVoice(),
    ...instructionsNow(now).flatMap((i) =>
      i.effect === "style" || i.effect === "sensitive"
        ? [
            `${i.effect === "sensitive" ? "Never bring this up yourself" : "How to talk to {{owner}}"}${i.scope === "all" ? "" : ` (${i.scope})`}: ${i.text}`.replaceAll(
              "{{owner}}",
              readOwnerName()
            ),
          ]
        : []
    ),
  ].join("\n");
