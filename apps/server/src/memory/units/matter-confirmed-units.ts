import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { sourceRefOf } from "../corrections/deletions";
import { kindOf } from "./sources";
import type { Built } from "./units";

// The matter-confirmed rule: units a live matter cites skip extract's importance gate.

function addMatterRefs(
  m: MatterNow,
  refs: Set<string>,
  voiceInstants: string[]
) {
  for (const s of sourcesOfMatter(m)) {
    refs.add(s.ref);
    const qualified = sourceRefOf(s.channel, s.ref);
    if (qualified) {
      refs.add(qualified);
    }
    if (s.channel === "voice" || s.ref.includes("@")) {
      voiceInstants.push(s.at);
    }
  }
  // A step confirms by its first ref alone, as before the index (row 3a moves readers, never what extract keeps).
  for (const step of m.steps) {
    refs.add(step.refs[0]?.ref ?? step.id);
  }
}

function collectMatterRefs(matters: readonly MatterNow[]) {
  const refs = new Set<string>();
  const voiceInstants: string[] = [];
  for (const m of matters) {
    if (
      (typeof m.mergedInto !== "string" || m.mergedInto === "") &&
      m.closed?.ending !== "dropped"
    ) {
      addMatterRefs(m, refs, voiceInstants);
    }
  }
  return { refs, voiceInstants };
}

function unitMatchesMatter(
  b: Built,
  refs: ReadonlySet<string>,
  voiceInstants: readonly string[]
) {
  return (
    refs.has(b.unit.id) ||
    b.messages.some(
      (msg) =>
        refs.has(msg.id) ||
        refs.has(`${b.unit.source}|${msg.id}`) ||
        refs.has(sourceRefOf(b.unit.source, msg.id))
    ) ||
    (kindOf(b.unit.source) === "voice" &&
      voiceInstants.some((at) => at >= b.unit.start && at <= b.unit.end))
  );
}

/**
 * Unit ids among `built` whose messages, voice turns, or unit id are cited by a non-merged,
 * non-dropped matter (open, closing, or closed as `done`), so real-time attention arrivals
 * bypass `extract`'s importance gate even when `episodes` scored them below `KEEP_AT`.
 */
export function matterConfirmedUnitIds(
  built: readonly Built[],
  matters: readonly MatterNow[]
): Set<string> {
  const { refs, voiceInstants } = collectMatterRefs(matters);
  if (refs.size === 0 && voiceInstants.length === 0) {
    return new Set();
  }
  return new Set(
    built
      .filter((b) => unitMatchesMatter(b, refs, voiceInstants))
      .map((b) => b.unit.id)
  );
}
