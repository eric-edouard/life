import { DAY } from "../../core/clock";
import {
  isCitedOnlyByFrozen,
  latestReading,
} from "../../memory/corrections/status-folds";
import { readObservationsForUnits } from "../../memory/index/memory-reads";
import { readObservationsNewSince } from "../../memory/index/observations-new-since";
import { placed } from "../../memory/pages/page-format";
import { forReaders } from "../../memory/pages/status-inputs";
import { pagedNow } from "../../memory/people/closeness";
import { peopleReadsOf } from "../../memory/people/people-reads";
import { readPeople } from "../../memory/people/read-people";
import type { RunRecorder } from "../../memory/runs/run";
import { localTime } from "../../memory/time/zone-store";
import type { Built } from "../../memory/units/units";
import type { Extracted } from "../../records/extracted";
import type { LedgerEntry } from "../../records/ledger-entry";
import { isListed } from "../../records/ledger-entry";
import type { Observation } from "../../records/observation";
import { TOP_AT } from "../../records/unit";
import { readListedRequests } from "../open-requests/open-requests";

/** The nightly report's Actions rows: listed ledger actions from the last 24 h. */
export const listedActionsForNight = (
  actions: readonly LedgerEntry[],
  now: Date
): LedgerEntry[] =>
  actions.filter((a) => isListed(a) && Date.parse(a.at) >= now.getTime() - DAY);

export const readRequestsForNightReport = async (
  rec: Pick<RunRecorder, "error">
) => {
  try {
    // Whether a step is done is Life's to judge or ask in the chat, never a row in the mail.
    return (await readListedRequests()).filter((c) => c.group !== "ending");
  } catch (e) {
    rec.error(e, { step: "memory.nightly.checks" });
    return [];
  }
};

export const markedSince = (
  built: Built[],
  standing: Map<string, Extracted[]>,
  since: string,
  observations: Observation[]
) => {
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
};

export const whatIsNew = async (
  since: string,
  from: string,
  built: Built[]
) => {
  const people = await readPeople();
  const reads = peopleReadsOf(people);
  const found = await readObservationsNewSince(reads, { from, since });
  const statusInputs = await forReaders(found.statusInputs);
  const fresh = found.observations.filter(
    (o) => found.isNew.has(o.id) && !isCitedOnlyByFrozen(o, statusInputs)
  );
  const ids = new Set(fresh.map((o) => o.id));
  const { homes } = placed(fresh, people.truth, await pagedNow(people));
  const units = await readObservationsForUnits(reads, {
    unitIds: built.map((b) => b.unit.id),
  });
  return {
    keyObservations: [...homes].flatMap(([home, lines]) =>
      lines.flatMap(({ o }) =>
        o.importance === TOP_AT && !statusInputs.retired.has(o.id)
          ? [{ id: o.id, page: people.names.get(home) ?? home, text: o.text }]
          : []
      )
    ),
    marked: markedSince(
      built,
      units.statusInputs.standing,
      since,
      units.observations
    ),
    observed: fresh.length,
    retired: [...statusInputs.retired.values()].filter(
      (s) => ids.has(s.by) && s.by !== s.observation
    ).length,
  };
};
