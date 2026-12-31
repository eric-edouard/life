import { isDeepStrictEqual } from "node:util";

import type { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { newId } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { notDone } from "../../core/refused";
import { isModelPaused } from "../../models/runtime-auth";
import type { MatterNow } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import type { SendOnScheduleTarget } from "./instructions";
import {
  INSTRUCTIONS,
  InstructionRequest,
  instructionHistoryOf,
  instructionsNow,
  isLiveOf,
  isPreferenceScope,
  onMattersNow,
  OwnerInstruction,
  predecessorsOf,
  readInstructions,
  standingRestraintsOf,
  withInstructionLock,
} from "./instructions";
import { readMergedInto } from "./matter-index-reads";
import { applyRuleToOpenMatters } from "./rule-matches";

// The one way an instruction of his comes in, whatever the door (the connector's and the main session's
// `apply_owner_instruction`, `bun life instructions`): the line kept, then what it does to the open work at once. Its own file:
// `instructions.ts` importing the rule's readers would close an import cycle. What it does to matters is passed in
// (`matterOpsOf`): matters sit above the ledger.

/** Most days ahead a `send-on-schedule` standing grant may run. */
const MAX_STANDING_SEND_DAYS = 365;
type Request = z.output<typeof InstructionRequest>;
const STALE =
  "This preference changed. Refresh Preferences and check the current wording.";

const restoredSourceOf: (
  request: Request,
  live: OwnerInstruction[]
) => OwnerInstruction = (
  request: Request,
  live: OwnerInstruction[]
): OwnerInstruction => {
  const { restore, replaces, alsoReplaces, effect } = request;
  if (restore === undefined || replaces === undefined) {
    throw notDone(STALE);
  }
  const all = readInstructions();
  const d = deletionsNow();
  const saved = all.find((i) => i.id === restore);
  const target = all.find((i) => i.id === replaces);
  if (
    target &&
    isPreferenceScope(target.scope) &&
    target.scope !== request.scope
  ) {
    throw notDone("Restore the earlier wording in Preferences.");
  }
  if (
    saved === undefined ||
    isGone(restore, d) ||
    live.some((i) => i.id === restore) ||
    alsoReplaces !== undefined ||
    instructionHistoryOf(all, d)(restore).restoreTarget !== replaces
  ) {
    throw notDone(STALE);
  }
  const source = onMattersNow(saved, readMergedInto(d));
  if (
    source.text !== request.text ||
    source.scope !== request.scope ||
    source.effect?.kind !== effect ||
    source.effect?.about !==
      (effect === undefined ? undefined : (request.about ?? request.scope))
  ) {
    throw notDone("Restore the saved preference before editing it.");
  }
  // One he ended early ran until what it replaced said: its reading is of that expiry, not of the moment he ended it.
  const before =
    saved.until === saved.at
      ? all.find((i) => i.id === saved.replaces)
      : undefined;
  if (before === undefined) {
    return source;
  }
  const { until: _, ...line } = source;
  return {
    ...line,
    ...(before.until !== undefined && { until: before.until }),
  };
};

const revisionSourceOf: (
  request: Request,
  now: Date
) => OwnerInstruction | undefined = (
  request: Request,
  now: Date
): OwnerInstruction | undefined => {
  const { replaces, alsoReplaces, restore, effect } = request;
  if (
    replaces === undefined &&
    alsoReplaces === undefined &&
    restore === undefined
  ) {
    return undefined;
  }
  if (replaces === undefined) {
    throw notDone("Name the preference to change in replaces.");
  }
  const targets = predecessorsOf(request);
  if (new Set(targets).size !== targets.length) {
    throw notDone("Name each preference once.");
  }
  const live = instructionsNow(now);
  if (restore !== undefined) {
    return restoredSourceOf(request, live);
  }
  const previous = live.find((i) => i.id === replaces);
  if (previous === undefined) {
    throw notDone(STALE);
  }
  if (alsoReplaces !== undefined) {
    for (const id of targets) {
      const old = live.find((i) => i.id === id);
      if (old === undefined) {
        throw notDone(STALE);
      }
      if (
        isPreferenceScope(old.scope) ||
        effect !== undefined ||
        old.effect !== undefined ||
        old.until !== previous.until
      ) {
        throw notDone(
          "Only combine written preferences with the same expiry. Change controls separately."
        );
      }
    }
  }
  return previous;
};

/** A `batch` line's moments when it names none: one bundle a day, at 9:00 where he is. */
export const DAILY_BATCH = ["09:00"];

type RevisedControl = (
  r: Request,
  source?: OwnerInstruction,
  resolvedInto?: SendOnScheduleTarget
) => OwnerInstruction["effect"];

const alertSpecOf = (r: Request, source?: OwnerInstruction) => {
  if (r.effect !== "alert") {
    return undefined;
  }
  const supplied = r.restore === undefined ? r.alert : undefined;
  const spec = supplied ?? source?.effect?.spec;
  if (!spec && r.until !== "now") {
    throw notDone("An alert needs a matching filter. Ask Life to set it up.");
  }
  return spec;
};

const controlTimingOf = (r: Request, source?: OwnerInstruction) => {
  // Its timing is the request's when it names any, else (an edit that restates the effect, or a restore) the line it
  // replaces, like an alert's spec; a `batch` with none (Settings' "Group into one" tap) is one daily bundle.
  const named =
    r.restore === undefined && (r.times !== undefined || r.home !== undefined);
  const timing = named
    ? r
    : source?.effect?.kind === r.effect
      ? source?.effect
      : undefined;
  const times =
    r.effect === "batch"
      ? (timing?.times ?? DAILY_BATCH)
      : r.effect === "later"
        ? timing?.times
        : undefined;
  const home = r.effect === "later" ? timing?.home : undefined;
  return { home, times };
};

const intoOf = (
  r: Request,
  source?: OwnerInstruction,
  resolvedInto?: SendOnScheduleTarget
): SendOnScheduleTarget | undefined => {
  if (r.effect !== "send-on-schedule") {
    return undefined;
  }
  const supplied =
    r.restore === undefined ? (resolvedInto ?? r.into) : undefined;
  const into = supplied ?? source?.effect?.into;
  if (!into && r.until !== "now") {
    throw notDone("`send-on-schedule` requires `into` (`{channel, chat}`).");
  }
  return into;
};

const revisedControlOf: RevisedControl = (
  r: Request,
  source?: OwnerInstruction,
  resolvedInto?: SendOnScheduleTarget
): OwnerInstruction["effect"] => {
  if (r.effect === undefined) {
    return source?.effect;
  }
  if (r.effect === "none") {
    return undefined;
  }
  const spec = alertSpecOf(r, source);
  const into = intoOf(r, source, resolvedInto);
  const { home, times } = controlTimingOf(r, source);
  return {
    about: r.about ?? r.scope,
    kind: r.effect,
    ...(spec && { spec }),
    ...(into && { into }),
    ...(times && { times }),
    ...(home && { home }),
  };
};

/** What an instruction does to matters: a rule's (`RuleMatterOps`), plus an optional matter lookup for standing restraints. */
export type InstructionMatterOps = Parameters<
  typeof applyRuleToOpenMatters
>[1] & {
  readMatter?: (
    id: string
  ) => Pick<MatterNow, "people" | "primary" | "projects"> | null | undefined;
};

/**
 * Keeps his instruction `r` (`appendOwnerInstruction`), then, while it holds, applies it: words with no code effect go
 * to the model that judges which open matters they tell Life to drop (`applyRuleToOpenMatters`), and those close. No
 * model runs for a code effect or an editable preference (`isPreferenceScope`); a line already ended (End: `until` now) changes
 * nothing more. Returns the line and the matters it closed.
 */
export async function applyInstruction(
  r: z.input<typeof InstructionRequest>,
  apply: InstructionMatterOps,
  options?: { resolvedInto?: SendOnScheduleTarget }
) {
  const line = appendOwnerInstruction(r, options);
  const now = clock();
  if (!isLiveOf(line, new Set(), now)) {
    return { closed: [], line };
  }
  const standingRestraints = standingRestraintsOf(
    line,
    instructionsNow(now),
    apply.readMatter
  );
  const closed = await applyRuleToOpenMatters(line, apply, true).catch(
    (error: unknown) => {
      if (!isModelPaused(error)) throw error;
      return undefined;
    }
  );
  return {
    closed: closed ?? [],
    ...(closed === undefined ? { matchingPaused: true } : {}),
    line,
    ...(standingRestraints.length > 0 ? { standingRestraints } : {}),
  };
}

/** Validate and append against one snapshot. Omitting the end preserves it on edits. */
export function appendOwnerInstruction(
  r: z.input<typeof InstructionRequest>,
  options?: { resolvedInto?: SendOnScheduleTarget }
) {
  const request = InstructionRequest.parse(r);
  return withInstructionLock(() => {
    const { until, restore, scope, text, via, said, replaces, alsoReplaces } =
      request;
    const now = clock();
    const at = now.toISOString();
    const source = revisionSourceOf(request, now);
    const effect = revisedControlOf(request, source, options?.resolvedInto);
    if (
      isPreferenceScope(scope) ||
      (source && isPreferenceScope(source.scope))
    ) {
      const current = instructionsNow(now).find((i) => i.scope === scope);
      // An existing standing instruction can become the initial preference intact.
      const adopting =
        !current &&
        isPreferenceScope(scope) &&
        source !== undefined &&
        !isPreferenceScope(source.scope) &&
        source.until === undefined &&
        restore === undefined &&
        until === undefined &&
        source.text === text &&
        source.said === said;
      if (
        effect ||
        source?.effect ||
        alsoReplaces ||
        (source && source.scope !== scope && !adopting) ||
        (until !== undefined && until !== "now" && until !== "never") ||
        !text.trim()
      ) {
        throw notDone(
          "Edit the complete preference separately from controls and exceptions."
        );
      }
      // A restore already proved its target, which may be an ended revision.
      if (
        (current
          ? current.id !== replaces
          : !adopting && restore === undefined && replaces !== undefined) ||
        (!current && until === "now")
      ) {
        throw notDone(STALE);
      }
    }
    const end = until ?? (restore === undefined ? source?.until : undefined);
    const expires =
      end === undefined || end === "never"
        ? undefined
        : end === "now"
          ? at
          : end;
    if (effect?.kind === "send-on-schedule" && end !== "now") {
      if (!effect.about.startsWith("matter:") || effect.into === undefined) {
        throw notDone(
          "`send-on-schedule` requires `about` on one `matter:<id>` and `into` (`{channel, chat}`)."
        );
      }
      if (expires === undefined) {
        throw notDone(
          "`send-on-schedule` requires an `until` timestamp (at most 365 days ahead)."
        );
      }
      const ahead = Date.parse(expires) - now.getTime();
      if (!(ahead > 0) || ahead > MAX_STANDING_SEND_DAYS * DAY) {
        throw notDone(
          "`send-on-schedule` `until` must be in the future and at most 365 days ahead."
        );
      }
    }
    // A reading is of the whole line: dropped when its words, control or expiry change without a new one. Ending it
    // now changes none of what it meant.
    const isReadingKept =
      source?.text === text &&
      source.scope === scope &&
      (end === "now" ||
        isDeepStrictEqual(
          [source.effect, Date.parse(source.until ?? "")],
          [effect, Date.parse(expires ?? "")]
        ));
    const understood =
      request.understood ?? (isReadingKept ? source.understood : undefined);
    const line: OwnerInstruction = {
      at,
      id: newId("ins"),
      schemaVersion: 2,
      scope,
      text,
      said,
      ...(understood !== undefined && { understood }),
      ...(via && { via }),
      ...(replaces !== undefined && replaces !== "" && { replaces }),
      ...(alsoReplaces && { alsoReplaces }),
      ...(effect && { effect }),
      ...(expires !== undefined && { until: expires }),
    };
    appendJsonl(INSTRUCTIONS, OwnerInstruction, [line]);
    return line;
  });
}
