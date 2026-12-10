import {
  isCitedOnlyByFrozen,
  newSince,
} from "../../memory/observations/observation-status";
import { observationsNow } from "../../memory/observations/observations-now";
import { placed } from "../../memory/pages/page-format";
import { forReaders } from "../../memory/pages/status-inputs";
import { pagedNow } from "../../memory/people/closeness";
import { readPeople } from "../../memory/people/read-people";
import type { RunRecorder } from "../../memory/runs/run";
import { localTime } from "../../memory/time/zone-store";
import { latestReading } from "../../memory/units/read-units";
import type { Built } from "../../memory/units/units";
import type { Extracted, Observation } from "../../records/observation";
import { TOP_AT } from "../../records/unit";
import { inboxDecisionsNow } from "../cards/inbox";

export async function readDecisionsFor(rec: Pick<RunRecorder, "error">) {
  try {
    return await inboxDecisionsNow();
  } catch (e) {
    rec.error(e, { step: "memory.nightly.checks" });
    return [];
  }
}

export function markedSince(
  built: Built[],
  standing: Map<string, Extracted[]>,
  since: string,
  observations: Observation[]
) {
  // Read on its marked content (its latest extraction): a reading before the mark landed doesn't count.
  const read = (u: Built["unit"]) => {
    const e = latestReading(standing, u.id);
    return !!e && e.unitHash === u.hash && e.at >= since;
  };
  return built.flatMap(({ unit }) => {
    const marked = unit.marked ?? [];
    if (marked.length === 0 || !read(unit)) {
      return [];
    }
    const held = observations.filter((o) => marked.includes(o.source.ref));
    return [
      {
        name: localTime(unit.start),
        relation: `${unit.title} → ${held.length > 0 ? held.map((o) => o.text).join(" · ") : "nothing held"}`,
      },
    ];
  });
}

export async function whatIsNew(since: string, from: string, built: Built[]) {
  const people = await readPeople();
  const {
    all,
    observations,
    statusInputs: computed,
  } = await observationsNow(people);
  const statusInputs = await forReaders(computed);
  const isNew = newSince(all, since);
  const fresh = observations.filter(
    (o) => o.date >= from && isNew(o) && !isCitedOnlyByFrozen(o, statusInputs)
  );
  const ids = new Set(fresh.map((o) => o.id));
  const { homes } = placed(observations, people.truth, await pagedNow(people));
  return {
    keyObservations: [...homes].flatMap(([home, lines]) =>
      lines.flatMap(({ o }) =>
        ids.has(o.id) &&
        o.importance === TOP_AT &&
        !statusInputs.retired.has(o.id)
          ? [{ id: o.id, page: people.names.get(home) ?? home, text: o.text }]
          : []
      )
    ),
    marked: markedSince(built, statusInputs.standing, since, observations),
    observed: fresh.length,
    retired: [...statusInputs.retired.values()].filter(
      (s) => ids.has(s.by) && s.by !== s.observation
    ).length,
  };
}
