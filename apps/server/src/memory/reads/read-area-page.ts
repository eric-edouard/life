import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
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
  if (!id) {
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

/**
 * `bun life memory topics [tag] [--person <id>]`: with no tag, the top topics and how many units carry each; with a tag,
 * the units tagged so, by date. `person` keeps the units that involve that person.
 */
export const topicsOf = (tag: string | undefined, who?: string) =>
  withIndex((db) => {
    const d = deletionsNow();
    const hasDeletions = d.refs.size > 0 || d.oldHashes.size > 0;
    const isVisibleUnit = (id: string, hash: string | null) =>
      !(isGone(id, d) || (hash !== null && d.oldHashes.has(hash)));
    const visible = visibleSourceSqlOf("u.source");
    const involving = `${who ? " and u.id in (select unit from unit_people where person = ?)" : ""} and ${visible.sql}`;
    const args = [...(who ? [`person:${who}`] : []), ...visible.args];
    if (!tag) {
      let rows: { n: number; topic: string }[];
      if (hasDeletions) {
        const raw = db
          .query<{ hash: string | null; id: string; topic: string }, string[]>(
            `select t.topic, u.id, json_extract(ul.raw_json, '$.hash') as hash
             from unit_topics t join units u on u.id = t.unit
             left join unit_lines ul on ul.id = u.id
             where 1 = 1${involving}`
          )
          .all(...args);
        const counts = new Map<string, number>();
        for (const r of raw) {
          if (isVisibleUnit(r.id, r.hash)) {
            counts.set(r.topic, (counts.get(r.topic) ?? 0) + 1);
          }
        }
        rows = [...counts]
          .map(([topic, n]) => ({ n, topic }))
          .sort((a, b) => b.n - a.n || a.topic.localeCompare(b.topic))
          .slice(0, 40);
      } else {
        rows = db
          .query<{ n: number; topic: string }, string[]>(
            `select t.topic, count(*) as n from unit_topics t join units u on u.id = t.unit
             where 1 = 1${involving} group by t.topic order by n desc, t.topic limit 40`
          )
          .all(...args);
      }
      return rows.length > 0
        ? rows.map((r) => `- ${r.topic}: ${r.n}`)
        : ["(no topics yet: run episodes)"];
    }
    const wanted = normalizeTopics([tag])[0] ?? tag;
    const rawRows = db
      .query<
        UnitRow & { hash: string | null; importance: number; type: string },
        string[]
      >(
        `select u.id, u.date, u.source, u.title, u.topics, u.importance, u.type,
         json_extract(ul.raw_json, '$.hash') as hash
         from units u join unit_topics t on t.unit = u.id
         left join unit_lines ul on ul.id = u.id
         where t.topic = ?${involving} order by u.date, u.id`
      )
      .all(wanted, ...args);
    const rows = hasDeletions
      ? rawRows.filter((r) => isVisibleUnit(r.id, r.hash))
      : rawRows;
    return [
      `${rows.length} units tagged "${wanted}"${who ? ` involving ${who}` : ""}:`,
      ...rows.map(
        (r) => `${unitLine(r)} (${r.type}, importance ${r.importance})`
      ),
    ];
  });
