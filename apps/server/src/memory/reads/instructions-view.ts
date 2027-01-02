import { clock } from "../../core/clock";
import type { CollectionPage } from "../../core/collection-page";
import { collectionPageOf } from "../../core/collection-page";
import type { Preferences } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { directoryPartiesOf, loadTruth } from "../identity/read-truth";
import type {
  Effect,
  InstructionSubject,
} from "../matters/instruction-schemas";
import {
  EFFECT_LABELS,
  EFFECTS,
  NO_EFFECT_LABEL,
} from "../matters/instruction-schemas";
import type { OwnerInstruction } from "../matters/instructions";
import {
  decidingOf,
  effectOf,
  instructionHistoryOf,
  instructionsNow,
  instructionsOn,
  lifePreferencesOf,
  onMattersNow,
  readInstructions,
} from "../matters/instructions";
import { CARD_MAX_HOLD_HOURS } from "../matters/interruption-level";
import { readMergedInto, readOpenMatters } from "../matters/matter-index-reads";

// His instructions as he reads them (`read_instructions`, `bun life instructions list`): the lines in force grouped by
// what their code effect is about (words alone under Everything), each with its effect in his words and whether it
// decides, and, asked for, the lines replaced or ended. A read: nothing stored. Every deciding model reads them as
// `standingInstructionsFor` (`memory/matters/instructions.ts`) gives them.

/** The grant and refusal pairs `effectOf` reads, grant first. */
const PAIRS: readonly (readonly [Effect, Effect])[] = [
  ["interrupt", "quiet"],
  ["drafts", "no-drafts"],
  ["offer", "private"],
  ["high-impact", "low-impact"],
  ["direct", "no-direct"],
  ["send-on-ask", "ask-before-send"],
];
/** Effects their readers take all of, none beating another (`exactAlertsNow`, the gate's `sensitive`). */
const ADDITIVE: ReadonlySet<Effect> = new Set(["alert", "sensitive"]);

/** The effects a line of effect `e` competes with: its pair, or its own; none for an additive one. */
const rivalsOf = (e: Effect): readonly Effect[] =>
  ADDITIVE.has(e) ? [] : (PAIRS.find((p) => p.includes(e)) ?? [e]);

type Coded = OwnerInstruction & {
  effect: NonNullable<OwnerInstruction["effect"]>;
};

// holdsAmong checks membership by identity, so narrow the original line in place.
const hasEffect = (i: OwnerInstruction): i is Coded => i.effect !== undefined;

/**
 * Whether code-effect line `i` holds among `on` (one subject's lines), as its readers decide: a pair by `effectOf` (a
 * refusal beats a grant), any other by `decidingOf`; an additive one always. Pure.
 */
function holdsAmong(i: Coded, on: readonly OwnerInstruction[]) {
  const e = i.effect.kind;
  if (ADDITIVE.has(e)) {
    return true;
  }
  if (!decidingOf(on, rivalsOf(e)).includes(i)) {
    return false;
  }
  const pair = PAIRS.find((p) => p.includes(e));
  return pair ? effectOf(on, pair[0], pair[1]) === (e === pair[0]) : true;
}

/** Every effect he can pick, in its words, for the screen's pills. */
const EFFECT_CHOICES = EFFECTS.map((effect) => ({
  effect,
  label: EFFECT_LABELS[effect],
}));

/**
 * His default on Everything, Settings' General's first row (words: the settings copy deck, Gemini's): its choices in
 * the screen's order, its one `effect: null` choice its default, no line (Normal is no loudness line).
 */
const DEFAULT_ROWS = [
  {
    choices: ["interrupt", null, "quiet", "batch"],
    effects: ["interrupt", "quiet", "batch"],
    family: "loudness",
    info: {
      default:
        "Normal, so Life holds cards during calls, events, or Focus and delivers them once you are free.",
      effect:
        "Choose Interrupt me to notify right away, Limit interruptions to let cards wait quietly in Life (Life's notifications only, not other apps'), or Group into one for a single daily bundle at 9:00.",
      title: "Card alerts",
      what: "Controls how Life notifies you when a card needs your answer.",
    },
    label: "Card alerts",
    nullLabel: "Normal",
    section: "general",
  },
] as const;

/**
 * Each default row with its pick now: the newest deciding line about `all` of its family (`line`, its id, to replace
 * or end), read as its effect, captioned with his own card holds. Pure.
 */
function defaultsOf(
  live: readonly OwnerInstruction[],
  decision: ReturnType<typeof decidingIn>,
  holds: Pick<Required<Preferences>, "cardDeadlineMarginHours">
) {
  return DEFAULT_ROWS.map(({ choices, effects, nullLabel, ...row }) => {
    const line = live.findLast(
      (i) =>
        i.effect?.about === "all" &&
        (effects as readonly string[]).includes(i.effect.kind) &&
        decision(i).deciding === true
    );
    return {
      ...row,
      caption: `Cards wait until you are free, up to ${CARD_MAX_HOLD_HOURS} hours, and never past ${holds.cardDeadlineMarginHours} hours before due.`,
      choices: choices.map((effect) => ({
        effect,
        label: effect ? EFFECT_LABELS[effect] : nullLabel,
      })),
      effect: line?.effect?.kind ?? null,
      ...(line === undefined ? {} : { line: line.id }),
    };
  });
}

/** The groups, in the screen's order, by the kind of subject a code effect is about; words alone go under Everything. */
const GROUPS = [
  ["all", "Everything"],
  ["person", "People and organizations"],
  ["project", "Projects"],
  ["matter", "Matters"],
  ["channel", "Chats"],
] as const;

const kindOf = (about: string) => about.split(":")[0] ?? "all";
const idOf = (about: string) => about.slice(about.indexOf(":") + 1);
const aboutOf = (i: OwnerInstruction) => i.effect?.about ?? "all";

/** What a line about `about` is held against: that one subject (`all`: none but everything). */
const subjectOf = (about: string): InstructionSubject => {
  const id = idOf(about);
  switch (kindOf(about)) {
    case "person":
      return { people: [id] };
    case "project":
      return { projects: [id] };
    case "matter":
      return { matter: id };
    case "channel":
      return { channels: [id] };
    default:
      return {};
  }
};

/**
 * Whether each code-effect line in `live` holds on its own subject (`holdsAmong`), and the narrower subjects where a
 * rival line holds instead: a line about `all` reaches every subject, so where it no longer holds it is "overridden
 * for" that one. Words alone: neither (a model weighs them). Pure.
 */
function decidingIn(live: readonly OwnerInstruction[]) {
  const holdsOn = (i: Coded, about: string) =>
    holdsAmong(i, instructionsOn(live, subjectOf(about)));
  return (
    coded: OwnerInstruction
  ): { deciding?: boolean; overriddenFor?: string[] } => {
    if (!hasEffect(coded)) {
      return {};
    }
    const deciding = holdsOn(coded, coded.effect.about);
    // Any narrower subject with a line of its own: `holdsAmong` says whether a rival (a `direct` read as a grant too) wins.
    const overriddenFor = [
      ...new Set(
        live
          .filter(
            (n): n is Coded =>
              deciding &&
              rivalsOf(coded.effect.kind).length > 0 &&
              hasEffect(n) &&
              n.effect.about !== coded.effect.about &&
              instructionsOn([coded], subjectOf(n.effect.about)).length > 0 &&
              !holdsOn(coded, n.effect.about)
          )
          .map((n) => n.effect.about)
      ),
    ];
    return {
      deciding,
      ...(overriddenFor.length > 0 ? { overriddenFor } : {}),
    };
  };
}

/** The names his subjects read as: people and organizations, projects, open matters. */
async function readScopeNames() {
  const truth = await loadTruth();
  return new Map<string, string>([
    ...readOpenMatters().flatMap((m) =>
      typeof m.title === "string" && m.title !== ""
        ? [[`matter:${m.id}`, m.title] as const]
        : []
    ),
    ...truth.projects.map((p) => [`project:${p.id}`, p.name] as const),
    ...directoryPartiesOf(truth).map(
      (p) => [`person:${p.id}`, p.name] as const
    ),
  ]);
}

/**
 * His instructions: those in force, grouped by what their code effect is about (an empty group left out), each `{id,
 * scope (his words), about, name, label, effect, text, understood, said, at, until, via, deciding, overriddenFor}`; `query` keeps
 * the lines whose name or words hold it, `scope` those whose scope words or subject are it; `history` adds the lines
 * replaced or ended (`replacedBy`), newest first; `effects`, every effect he can pick, in his words; `defaults`, his
 * default on Everything as Settings draws it (`defaultsOf`). One he deleted is in neither.
 */
export async function readInstructionsView(
  q: { history?: boolean; query?: string; scope?: string } = {},
  now = clock(),
  page?: CollectionPage
) {
  const live = instructionsNow(now);
  const names = await readScopeNames();
  const decision = decidingIn(live);
  const needle = q.query?.trim().toLowerCase();
  const shown = (i: OwnerInstruction) => {
    const name = names.get(i.effect?.about ?? i.scope);
    return {
      ...(i.effect ? { about: i.effect.about } : {}),
      at: i.at,
      ...(i.effect ? { effect: i.effect.kind } : {}),
      id: i.id,
      ...(i.effect?.into ? { into: i.effect.into } : {}),
      label: i.effect ? EFFECT_LABELS[i.effect.kind] : NO_EFFECT_LABEL,
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      said: i.said,
      scope: i.scope,
      text: i.text,
      ...(i.understood === undefined ? {} : { understood: i.understood }),
      ...(typeof i.until === "string" && i.until !== ""
        ? { until: i.until }
        : {}),
      ...(i.via ? { via: i.via } : {}),
    };
  };
  const isFound = (i: OwnerInstruction) =>
    (typeof q.scope !== "string" ||
      q.scope === "" ||
      i.scope === q.scope ||
      i.effect?.about === q.scope) &&
    (typeof needle !== "string" ||
      needle === "" ||
      [
        names.get(i.effect?.about ?? i.scope) ?? "",
        i.effect?.into?.name ?? "",
        i.effect?.into?.chat ?? "",
        i.scope,
        i.text,
        i.said,
        i.understood ?? "",
      ].some((w) => w.toLowerCase().includes(needle)));
  const groups = GROUPS.flatMap(([kind, title]) => {
    const lines = live
      .filter((i) => kindOf(aboutOf(i)) === kind && isFound(i))
      .map((i) => {
        const { overriddenFor, ...rest } = decision(i);
        return {
          ...shown(i),
          ...rest,
          ...(overriddenFor
            ? {
                overriddenFor: overriddenFor.map((scope) => ({
                  scope,
                  ...(names.has(scope) ? { name: names.get(scope) } : {}),
                })),
              }
            : {}),
        };
      });
    return lines.length > 0 ? [{ kind, lines, title }] : [];
  });
  const preferences = lifePreferencesOf(live);
  const defaults = defaultsOf(live, decision, readPreferences());
  if (q.history !== true) {
    return { defaults, effects: EFFECT_CHOICES, groups, preferences };
  }
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  const all = readInstructions().map((i) => onMattersNow(i, matterNow));
  const inForce = new Set(live.map((i) => i.id));
  const successor = instructionHistoryOf(all, d);
  const history = all
    .filter((i) => !(inForce.has(i.id) || isGone(i.id, d)) && isFound(i))
    .toReversed();
  const { items, next } = collectionPageOf(history, page);
  return {
    defaults,
    effects: EFFECT_CHOICES,
    groups,
    preferences,
    history: items.map((i) => Object.assign(shown(i), successor(i.id))),
    ...(next === undefined ? {} : { next }),
  };
}
