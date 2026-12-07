import { clock } from "../../core/clock";
import type { MatterNow } from "../../records/matter-event";
import {
  type InstructionSubject,
  instructionsNow,
  instructionsOn,
  isDirectOn,
  isLiveOf,
  readInstructions,
} from "../instructions";
import { deletionsNow } from "../memory-files";
import { subjectOfMatter } from "./matter-filter";
import { readMatterNow } from "./matter-folds";
import { readOpenMattersIndexed } from "./matter-index";

// Where his `direct` holds (his word of 7 Dec 2026, "answer this person's messages directly"): on a desk event, by its
// assignment's matter and its own facts. Read once a tick; its wake skips the settle (`nextWakeOf`) and its matter's
// watch hears each message of its people (`openWatchesOf`).

/** An open matter as his instructions hold on it (`subjectOfMatter`): its id, people, projects and channels. Pure. */
export const subjectOfMatterNow = (m: MatterNow): InstructionSubject =>
  subjectOfMatter({
    id: m.id,
    people: m.people,
    projects: m.projects,
    sources: (m.sources ?? [m.primary]).map(({ ref, ...r }) => ({
      ...r,
      sourceRef: ref,
    })),
    ...(m.watch ? { wait: { ...m.watch, events: m.watch.triggers } } : {}),
  });

/**
 * Whether his `direct` holds on a desk event, read once (a tick's): on its assignment's matter (merged ids followed;
 * `subjectOfMatterNow`) or the event's own person, people, chat, source or matter. With no `direct` line in force,
 * false at the cost of reading the instruction file.
 */
export function readIsDirect(now = clock()) {
  const all = readInstructions();
  const replaced = new Set(all.flatMap((i) => i.replaces ?? []));
  if (!all.some((i) => i.effect === "direct" && isLiveOf(i, replaced, now))) {
    return () => false;
  }
  const lines = instructionsNow(now).filter(
    (i) => i.effect === "direct" || i.effect === "no-direct"
  );
  // ponytail: folds the matter log again beside `instructionsNow`'s, only while a `direct` line is in force; share one fold if a tick feels it.
  const matterNow = readMatterNow(deletionsNow());
  const open = new Map(readOpenMattersIndexed().map((m) => [m.id, m]));
  return (matter: string | null | undefined, payload = "{}") => {
    const m = matter ? open.get(matterNow(matter)) : undefined;
    const of = m ? subjectOfMatterNow(m) : {};
    const e = payloadSubjectOf(payload);
    return isDirectOn(
      instructionsOn(lines, {
        ...of,
        channels: [...(of.channels ?? []), ...e.channels],
        matter: of.matter ?? (e.matter && matterNow(e.matter)),
        people: [...(of.people ?? []), ...e.people],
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
