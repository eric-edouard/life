import type { MatterView } from "./matter-read";
import { ACTIONABLE } from "./matter-records";

// How a closed matter ended, worked out when read from its steps (never stored): `read_day`'s Done and `read_matters`'
// closed rows.

const outcomeOf = (status: MatterView["status"], isDropped: boolean) => {
  if (status === "probably_done") {
    return "probably_done" as const;
  }
  return isDropped ? ("dropped" as const) : ("done" as const);
};

/** The latest explicit ending of a closed matter: its last actionable step or its follow-ups' resolution. Pure. */
export function explicitMatterEndOf(
  v: Pick<MatterView, "open" | "steps" | "followupEnd">
) {
  if (v.open) {
    return;
  }
  const step = v.steps
    .filter((s) => ACTIONABLE.includes(s.kind) && s.ending)
    .toSorted((a, b) => (a.ending?.at ?? "").localeCompare(b.ending?.at ?? ""))
    .at(-1);
  const ending = step?.ending;
  const followup = v.followupEnd;
  if (
    followup &&
    (!ending || Date.parse(followup.at) >= Date.parse(ending.at))
  ) {
    return followup;
  }
  if (step && ending) {
    return {
      at: ending.at,
      dropped: "dropped" in ending && ending.dropped === true,
      step,
    };
  }
}

/**
 * How a closed matter ended (`read_matters`' closed rows): `at`, when its latest explicit ending happened (`explicitMatterEndOf`), else, for
 * one done by quiet or read over by Life with steps still open, its last step's instant; `outcome` `probably_done`
 * (`status`), `dropped` when that ending was a Drop, else `done`. None while it is open. Pure.
 */
export function matterEndOf(
  v: Pick<MatterView, "open" | "openSteps" | "status" | "steps" | "followupEnd">
) {
  if (v.open) {
    return;
  }
  const ending = explicitMatterEndOf(v);
  return {
    at:
      ending && (v.followupEnd || v.openSteps.length === 0)
        ? ending.at
        : (v.steps.at(-1)?.at ?? ""),
    outcome: outcomeOf(v.status, ending?.dropped === true),
  };
}
