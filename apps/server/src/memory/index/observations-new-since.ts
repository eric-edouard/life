import type { Observation } from "../../records/observation";
import { runId } from "../runs/run-ids";
import type { PeopleReads } from "./memory-reads";
import { readHydratedObservations } from "./memory-reads";
import { INDEX_PATH } from "./memory-store";

/**
 * The observations new since `since` about days from `from` (`newSince`: no observation made by then cites their
 * source line), read from the index by `made_run` and `date`, never the whole ledger; with the observations they
 * superseded, so `statusInputs.retired` holds the retirements they made. Hydrated as `observationsNow` shows them
 * (C2); `isNew` names the new ones among them.
 */
export async function readObservationsNewSince<S extends Observation>(
  people: PeopleReads<S>,
  query: { from: string; since: string },
  indexPath = INDEX_PATH
) {
  const run = runId(new Date(query.since));
  const isNew = new Set<string>();
  const read = await readHydratedObservations(
    people,
    indexPath,
    (db, collect) => {
      const made = db
        .query<
          { id: string; raw_json: string; seq: number; source_ref: string },
          [string, string]
        >(
          "select seq, id, source_ref, raw_json from observation_lines where made_run > ? and date >= ?"
        )
        .all(run, query.from);
      const cited = new Set(
        db
          .query<{ source_ref: string }, [string, string]>(
            "select distinct source_ref from observation_lines where made_run <= ? and source_ref in (select value from json_each(?))"
          )
          .all(run, JSON.stringify([...new Set(made.map((r) => r.source_ref))]))
          .map((r) => r.source_ref)
      );
      const fresh = made.filter((r) => !cited.has(r.source_ref));
      for (const r of fresh) {
        isNew.add(r.id);
      }
      collect(fresh);
      collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select o.seq, o.raw_json from supersession_lines s join observation_lines o on o.id = s.obs_id where s.by_id in (select value from json_each(?))"
          )
          .all(JSON.stringify([...isNew]))
      );
    }
  );
  return { ...read, isNew };
}
