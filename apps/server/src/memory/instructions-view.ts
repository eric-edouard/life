import { clock } from "../core/clock";
import { isGone } from "./deletions";
import {
  decidingOf,
  EFFECT_LABELS,
  type Effect,
  effectOf,
  type InstructionSubject,
  instructionsNow,
  instructionsOn,
  MODES,
  modeOf,
  NO_EFFECT_LABEL,
  type OwnerInstruction,
  readInstructions,
} from "./instructions";
import { readMatterNow } from "./matters/matter-folds";
import { readOpenMattersIndexed } from "./matters/matter-index";
import { deletionsNow } from "./memory-files";
import { directoryPartiesOf, loadTruth } from "./read-truth";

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
    ...directoryPartiesOf(truth).map(
      (p) => [`person:${p.id}`, p.name] as const
    ),
    ...truth.projects.map((p) => [`project:${p.id}`, p.name] as const),
    ...readOpenMattersIndexed().flatMap((m) =>
      m.title ? [[`matter:${m.id}`, m.title] as const] : []
    ),
  ]);
}

/**
 * His instructions: those in force, grouped by scope (an empty group left out), each `{id, scope, name, label, effect,
 * text, said, at, until, via, deciding, overriddenFor}`; `query` keeps the lines whose name or words hold it, `scope` those on that scope; `history`
 * adds the lines replaced or ended (`replacedBy`), newest first. One he deleted is in neither.
 */
export async function readInstructionsView(
  q: { history?: boolean; query?: string; scope?: string } = {},
  now = clock()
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
  if (!q.history) {
    return { groups };
  }
  const d = deletionsNow();
  const matterNow = readMatterNow(d);
  // A line on a matter since folded reads on the matter it went into, as `instructionsNow` reads it.
  const all = readInstructions().map((i) =>
    kindOf(i.scope) === "matter"
      ? { ...i, scope: `matter:${matterNow(idOf(i.scope))}` }
      : i
  );
  const inForce = new Set(live.map((i) => i.id));
  const history = all
    .filter((i) => !(inForce.has(i.id) || isGone(i.id, d)) && isFound(i))
    .map((i) => {
      const by = all.find((n) => n.replaces === i.id && !isGone(n.id, d));
      return { ...shown(i), ...(by ? { replacedBy: by.id } : {}) };
    })
    .reverse();
  return { groups, history };
}
