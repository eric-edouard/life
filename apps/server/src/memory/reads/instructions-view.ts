import { clock } from "../../core/clock";
import type { CollectionPage } from "../../core/collection-page";
import { collectionPageOf } from "../../core/collection-page";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { directoryPartiesOf, loadTruth } from "../identity/read-truth";
import type {
  Effect,
  InstructionSubject,
  OwnerInstruction,
} from "../ledger/instructions";
import {
  decidingOf,
  EFFECT_LABELS,
  EFFECTS,
  effectOf,
  instructionsNow,
  instructionsOn,
  MODES,
  modeOf,
  NO_EFFECT_LABEL,
  readInstructions,
} from "../ledger/instructions";
import { readMergedInto, readOpenMatters } from "../matters/matter-index-reads";

// His instructions as he reads them (`read_instructions`, `bun life instructions list`): the lines in force grouped by
// scope, each with its effect in his words and whether it decides, and, asked for, the lines replaced or ended. A read:
// nothing stored.

/** The grant and refusal pairs `effectOf` reads, grant first. */
const PAIRS: readonly (readonly [Effect, Effect])[] = [
  ["interrupt", "quiet"],
  ["drafts", "no-drafts"],
  ["offer", "private"],
  ["high-impact", "low-impact"],
  ["direct", "no-direct"],
];
/** Effects their readers take all of, none beating another (`matterRulesNow`, `inForceOf`, `intentionsNow`). */
const ADDITIVE: readonly Effect[] = [
  "suppress",
  "catch",
  "style",
  "sensitive",
  "intention",
];

/** The effects line `i` competes with: its pair, the modes, or its own; none for an additive one. */
const rivalsOf = (e: Effect): readonly Effect[] =>
  ADDITIVE.includes(e)
    ? []
    : (PAIRS.find((p) => p.includes(e)) ??
      (MODES.includes(e as (typeof MODES)[number]) ? MODES : [e]));

/**
 * Whether line `i` holds among `on` (one subject's lines), as its readers decide: a pair by `effectOf` (a refusal beats
 * a grant), a mode by `modeOf` (the most restrained), any other by `decidingOf`; an additive one always. Pure.
 */
function holdsAmong(i: OwnerInstruction, on: readonly OwnerInstruction[]) {
  const e = i.effect as Effect;
  if (ADDITIVE.includes(e)) {
    return true;
  }
  const rivals = rivalsOf(e);
  if (!decidingOf(on, rivals).includes(i)) {
    return false;
  }
  const pair = PAIRS.find((p) => p.includes(e));
  if (pair) {
    return effectOf(on, pair[0], pair[1]) === (e === pair[0]);
  }
  return rivals === MODES ? modeOf(on) === e : true;
}

/** Every effect he can pick, in its words, for the screen's pills. */
const EFFECT_CHOICES = EFFECTS.map((effect) => ({
  effect,
  label: EFFECT_LABELS[effect],
}));

/**
 * His two defaults on Everything, Settings' General's first rows (words: the settings copy deck, Gemini's): each
 * family's choices in the screen's order, its one `effect: null` choice its default, no line (a mode absent is
 * `handle`, `modeOf`; Normal is no loudness line).
 */
const DEFAULT_ROWS = [
  {
    choices: [null, "prepare", "tell", "out"],
    effects: ["handle", "prepare", "tell", "out"],
    family: "mode",
    info: {
      default:
        "Handle it, so routine work finishes quietly while you stay in charge of anything sent out.",
      effect:
        "In Prepare, Life drafts replies and plans for your tap. In Handle it, Life finishes safe steps on its own, while sends still wait for you. Choosing “Stop handling these matters” closes matching open matters immediately.",
      title: "Default mode",
      what: "Sets how far Life goes on your matters before asking you.",
    },
    label: "Default mode",
    nullLabel: EFFECT_LABELS.handle,
    section: "general",
  },
  {
    caption:
      "Cards wait until you are free, up to 12 hours, and never past 3 hours before due.",
    choices: ["interrupt", null, "quiet", "batch"],
    effects: ["interrupt", "quiet", "batch"],
    family: "loudness",
    info: {
      default:
        "Normal, so Life holds cards during calls, events, or Focus and delivers them once you are free.",
      effect:
        "Choose Interrupt me to notify right away, Limit interruptions to leave cards silent in your inbox, or Group into one for a single daily bundle.",
      title: "Card alerts",
      what: "Controls how Life notifies you when a card needs your answer.",
    },
    label: "Card alerts",
    nullLabel: "Normal",
    section: "general",
  },
] as const;

/**
 * Each default row with its pick now: the newest deciding line on `all` of its family (`line`, its id, to replace or
 * end), read as its effect, the default's (`handle`) as `null`. Pure.
 */
function defaultsOf(
  live: readonly OwnerInstruction[],
  decision: ReturnType<typeof decidingIn>
) {
  return DEFAULT_ROWS.map(({ choices, effects, nullLabel, ...row }) => {
    const line = live
      .filter(
        (i) =>
          i.scope === "all" &&
          (effects as readonly string[]).includes(i.effect ?? "") &&
          decision(i).deciding
      )
      .at(-1);
    return {
      ...row,
      choices: choices.map((effect) => ({
        effect,
        label: effect ? EFFECT_LABELS[effect] : nullLabel,
      })),
      effect: line?.effect === "handle" ? null : (line?.effect ?? null),
      ...(line === undefined ? {} : { line: line.id }),
    };
  });
}

/** The groups, in the screen's order, by a scope's kind. */
const GROUPS = [
  ["all", "Everything"],
  ["person", "People and organizations"],
  ["project", "Projects"],
  ["matter", "Matters"],
  ["channel", "Chats"],
] as const;

const kindOf = (scope: string) => scope.split(":")[0] ?? "all";
const idOf = (scope: string) => scope.slice(scope.indexOf(":") + 1);

/** What a line on `scope` is held against: that one subject (`all`: none but everything). */
const subjectOf = (scope: string): InstructionSubject => {
  const id = idOf(scope);
  switch (kindOf(scope)) {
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
 * Whether each line in `live` holds on its own scope (`holdsAmong`), and the narrower scopes where a rival line holds
 * instead: a line on `all` reaches every scope, so where it no longer holds it is "overridden for" that one. Pure.
 */
function decidingIn(live: readonly OwnerInstruction[]) {
  const holdsOn = (i: OwnerInstruction, scope: string) =>
    holdsAmong(i, instructionsOn(live, subjectOf(scope)));
  return (
    i: OwnerInstruction
  ): { deciding?: boolean; overriddenFor?: string[] } => {
    if (!i.effect) {
      return {};
    }
    const deciding = holdsOn(i, i.scope);
    // Any narrower scope with a line of its own: `holdsAmong` says whether a rival (a `direct` read as a grant too) wins.
    const overriddenFor = [
      ...new Set(
        live
          .filter(
            (n) =>
              deciding &&
              rivalsOf(i.effect as Effect).length > 0 &&
              n.scope !== i.scope &&
              instructionsOn([i], subjectOf(n.scope)).length > 0 &&
              !holdsOn(i, n.scope)
          )
          .map((n) => n.scope)
      ),
    ];
    return {
      deciding,
      ...(overriddenFor.length > 0 ? { overriddenFor } : {}),
    };
  };
}

/** The names his scopes read as: people and organizations, projects, open matters. */
async function readScopeNames() {
  const truth = await loadTruth();
  return new Map<string, string>([
    ...readOpenMatters().flatMap((m) =>
      m.title ? [[`matter:${m.id}`, m.title] as const] : []
    ),
    ...truth.projects.map((p) => [`project:${p.id}`, p.name] as const),
    ...directoryPartiesOf(truth).map(
      (p) => [`person:${p.id}`, p.name] as const
    ),
  ]);
}

/**
 * His instructions: those in force, grouped by scope (an empty group left out), each `{id, scope, name, label, effect,
 * text, said, at, until, via, deciding, overriddenFor}`; `query` keeps the lines whose name or words hold it, `scope` those on that scope; `history`
 * adds the lines replaced or ended (`replacedBy`), newest first; `effects`, every effect he can pick, in his words;
 * `defaults`, his two defaults on Everything as Settings draws them (`defaultsOf`). One
 * he deleted is in neither.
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
    const name = names.get(i.scope);
    return {
      at: i.at,
      ...(i.effect ? { effect: i.effect } : {}),
      id: i.id,
      label: i.effect ? EFFECT_LABELS[i.effect] : NO_EFFECT_LABEL,
      ...(name ? { name } : {}),
      said: i.said,
      scope: i.scope,
      text: i.text,
      ...(i.until ? { until: i.until } : {}),
      ...(i.via ? { via: i.via } : {}),
    };
  };
  const isFound = (i: OwnerInstruction) =>
    (!q.scope || i.scope === q.scope) &&
    (!needle ||
      [names.get(i.scope) ?? "", i.scope, i.text, i.said].some((w) =>
        w.toLowerCase().includes(needle)
      ));
  const groups = GROUPS.flatMap(([kind, title]) => {
    const lines = live
      .filter((i) => kindOf(i.scope) === kind && isFound(i))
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
  const defaults = defaultsOf(live, decision);
  if (!q.history) {
    return { defaults, effects: EFFECT_CHOICES, groups };
  }
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  // A line on a matter since folded reads on the matter it went into, as `instructionsNow` reads it.
  const all = readInstructions().map((i) =>
    kindOf(i.scope) === "matter"
      ? { ...i, scope: `matter:${matterNow(idOf(i.scope))}` }
      : i
  );
  const inForce = new Set(live.map((i) => i.id));
  const history = all
    .filter((i) => !(inForce.has(i.id) || isGone(i.id, d)) && isFound(i))
    .reverse();
  const { items, next } = collectionPageOf(history, page);
  return {
    defaults,
    effects: EFFECT_CHOICES,
    groups,
    history: items.map((i) => {
      const by = all.find((n) => n.replaces === i.id && !isGone(n.id, d));
      return { ...shown(i), ...(by ? { replacedBy: by.id } : {}) };
    }),
    ...(next === undefined ? {} : { next }),
  };
}
