import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { visibleSourceSqlOf } from "../corrections/hidden-sources";
import type { Truth } from "../identity/read-truth";
import { loadTruth, projectHeaderOf } from "../identity/read-truth";
import { nameKey } from "../identity/unit-names";
import type { UnitRow } from "../search/index-rows";
import {
  latest,
  observationLine,
  pageAndLatest,
  unitLine,
  withIndex,
} from "../search/index-rows";
import { pagePath } from "../store/memory-paths";
import { normalizeTopics } from "../units/tags";

// `bun life memory area <id>` and the connector's `read_area_page_by_area_or_project`: an area's page and latest observations; and
// `bun life memory topics [tag]`: the top topics, or the units tagged so, by date.

/** The area an id or a name (any case or accents) means: an area's own, or a project's, with the project. */
export function areaFor(
  name: string,
  { areas, projects }: Pick<Truth, "areas" | "projects">
) {
  const is = (x: { id: string; name: string }) =>
    x.id === name ||
    (nameKey(name) !== "" && nameKey(x.name) === nameKey(name));
  const project = projects.find(is);
  return { id: project?.area ?? areas.find(is)?.id, project };
}

/**
 * `bun life memory area <id or name>`: an area's page and latest observations. A project's id or name reads its area,
 * after the project's line; a name that is neither lists the ids.
 */
export async function area(name: string) {
  const truth = await loadTruth();
  const { id, project } = areaFor(name, truth);
  if (typeof id !== "string" || id === "") {
    return `No area or project "${name}". Areas: ${truth.areas.map((a) => a.id).join(", ")}. Projects: ${truth.projects.map((p) => p.id).join(", ")}.`;
  }
  const file = Bun.file(pagePath(`area:${id}`));
  const text = (await file.exists()) ? await file.text() : null;
  return withIndex((db) => [
    ...(project ? [`${projectHeaderOf(project)}; in area ${id}`, ""] : []),
    ...pageAndLatest(
      db,
      text,
      latest(db, "where o.area = ?", id).map((r) => observationLine(r))
    ),
  ]);
}

/** Unit ids excluded from `unit_topics` before the next reindex runs: deleted whole or holding an old hash. */
const excludedTopicsUnitsOf = (
  db: Parameters<Parameters<typeof withIndex>[0]>[0],
  d: Deletions
): string[] => {
  const excluded = new Set(d.refs);
  if (d.oldHashes.size > 0) {
    for (const r of db
      .query<{ id: string }, [string]>(
        `select id from unit_lines
         where json_extract(raw_json, '$.hash') in (select value from json_each(?))`
      )
      .all(JSON.stringify([...d.oldHashes]))) {
      excluded.add(r.id);
    }
  }
  return [...excluded];
};

/**
 * `bun life memory topics [tag] [--person <id>]`: with no tag, the top topics and how many units carry each; with a tag,
 * the units tagged so, by date. `person` keeps the units that involve that person.
 */
export const topicsOf = (tag: string | undefined, who?: string) =>
  withIndex((db) => {
    const d = deletionsNow();
    const excluded =
      d.refs.size > 0 || d.oldHashes.size > 0
        ? excludedTopicsUnitsOf(db, d)
        : [];
    const notExcluded =
      excluded.length > 0
        ? " and u.id not in (select value from json_each(?))"
        : "";
    const excludedArgs = excluded.length > 0 ? [JSON.stringify(excluded)] : [];
    const visible = visibleSourceSqlOf("u.source");
    const involving = `${typeof who === "string" && who !== "" ? " and u.id in (select unit from unit_people where person = ?)" : ""} and ${visible.sql}${notExcluded}`;
    const args = [
      ...(typeof who === "string" && who !== "" ? [`person:${who}`] : []),
      ...visible.args,
      ...excludedArgs,
    ];
    if (typeof tag !== "string" || tag === "") {
      const rows = db
        .query<{ n: number; topic: string }, string[]>(
          `select t.topic, count(*) as n from unit_topics t join units u on u.id = t.unit
           where 1 = 1${involving} group by t.topic order by n desc, t.topic limit 40`
        )
        .all(...args);
      return rows.length > 0
        ? rows.map((r) => `- ${r.topic}: ${r.n}`)
        : ["(no topics yet: run episodes)"];
    }
    const wanted = normalizeTopics([tag])[0] ?? tag;
    const rows = db
      .query<UnitRow & { importance: number; type: string }, string[]>(
        `select u.id, u.date, u.source, u.title, u.topics, u.importance, u.type from units u
         join unit_topics t on t.unit = u.id where t.topic = ?${involving} order by u.date, u.id`
      )
      .all(wanted, ...args);
    return [
      `${rows.length} units tagged "${wanted}"${typeof who === "string" && who !== "" ? ` involving ${who}` : ""}:`,
      ...rows.map(
        (r) => `${unitLine(r)} (${r.type}, importance ${r.importance})`
      ),
    ];
  });
