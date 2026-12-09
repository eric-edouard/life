import { clock } from "../core/clock";
import { isGone } from "./deletions";
import {
  decidingOf,
  EFFECT_LABELS,
  type Effect,
  type InstructionSubject,
  instructionsNow,
  instructionsOn,
  MODES,
  NO_EFFECT_LABEL,
  type OwnerInstruction,
  readInstructions,
} from "./instructions";
import { readOpenMattersIndexed } from "./matters/matter-index";
import { deletionsNow } from "./memory-files";
import { directoryPartiesOf, loadTruth } from "./read-truth";

// His instructions as he reads them (`read_instructions`, `bun life instructions list`): the lines in force grouped by
// scope, each with its effect in his words and whether it decides, and, asked for, the lines replaced or ended. A read:
// nothing stored.

/** The effects that decide against each other (`decidingOf`): any other effect stands alone. */
const RIVALS: readonly (readonly Effect[])[] = [
  ["quiet", "interrupt"],
  ["drafts", "no-drafts"],
  MODES,
  ["offer", "private"],
  ["high-impact", "low-impact"],
  ["direct", "no-direct"],
  ["suppress", "catch"],
];
const rivalsOf = (e: Effect) => RIVALS.find((r) => r.includes(e)) ?? [e];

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
 * Whether each line in `live` decides on its own scope, and the narrower scopes where a later line overrides it: a line
 * on `all` reaches every scope, so on a scope whose own rival line decides there it is "overridden for" that one. Pure.
 */
function decidingIn(live: readonly OwnerInstruction[]) {
  const decides = (i: OwnerInstruction, scope: string) =>
    decidingOf(
      instructionsOn(live, subjectOf(scope)),
      rivalsOf(i.effect as Effect)
    ).includes(i);
  return (
    i: OwnerInstruction
  ): { deciding?: boolean; overriddenFor?: string[] } => {
    if (!i.effect) {
      return {};
    }
    const rivals = rivalsOf(i.effect);
    const overriddenFor = [
      ...new Set(
        live
          .filter(
            (n) =>
              n.effect &&
              rivals.includes(n.effect) &&
              n.scope !== i.scope &&
              instructionsOn([i], subjectOf(n.scope)).length > 0 &&
              !decides(i, n.scope)
          )
          .map((n) => n.scope)
      ),
    ];
    return {
      deciding: decides(i, i.scope),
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
 * text, said, at, until, via, deciding, overriddenFor}`; `query` keeps the lines whose name or words hold it; `history`
 * adds the lines replaced or ended (`replacedBy`), newest first. One he deleted is in neither.
 */
export async function readInstructionsView(
  q: { history?: boolean; query?: string } = {},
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
    !needle ||
    [names.get(i.scope) ?? "", i.scope, i.text, i.said].some((w) =>
      w.toLowerCase().includes(needle)
    );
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
  const all = readInstructions();
  const inForce = new Set(live.map((i) => i.id));
  const d = deletionsNow();
  const history = all
    .filter((i) => !(inForce.has(i.id) || isGone(i.id, d)) && isFound(i))
    .map((i) => {
      const by = all.find((n) => n.replaces === i.id);
      return { ...shown(i), ...(by ? { replacedBy: by.id } : {}) };
    })
    .reverse();
  return { groups, history };
}
