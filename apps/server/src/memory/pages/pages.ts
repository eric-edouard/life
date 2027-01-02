import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";

import { daysBefore } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import { writeWhole } from "../../core/files";
import { git } from "../../core/git";
import { within } from "../../core/lists";
import { OWNER_DATA_DIR } from "../../core/paths";
import { callCharsOf } from "../../models/llm";
import type { Area } from "../../records/areas";
import type { Correction } from "../../records/correction";
import type { PersonOutsideDirectory } from "../../records/inferred-person";
import type { Observation } from "../../records/observation";
import type { Person } from "../../records/people-file";
import { isUnderway } from "../../records/project";
import type { Unit } from "../../records/unit";
import {
  hasDeletedSince,
  refuseIfDeletedSince,
} from "../corrections/corrections";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import type { Truth } from "../identity/read-truth";
import {
  OWNER,
  PROJECT_NOTES_MAX,
  projectHeaderOf,
} from "../identity/read-truth";
import { nameKey } from "../identity/unit-names";
import { readPageObservations } from "../index/page-observation-reads";
import {
  contextPeopleBy,
  levelsWith,
  pagedBy,
  personallyClose,
  readWaiting,
} from "../people/closeness";
import { peopleReadsOf } from "../people/people-reads";
import { readPeopleStamp } from "../people/people-stamp";
import type { People, Shown } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { who } from "../people/who";
import { involvedOf, refContext } from "../runs/model-context";
import type { Step } from "../runs/run";
import { begin, inBatches, readsOf } from "../runs/run";
import {
  CLOSENESS,
  PAGE_KINDS,
  PAGES,
  pagePath,
  UNRESOLVED,
} from "../store/memory-paths";
import { readUnits, readUnitsFor } from "../units/read-units";
import { unitNow } from "../units/unit-now";
import type { Verdicts } from "../units/unit-verdicts";
import { readVerdicts, verdictOf } from "../units/unit-verdicts";
import { clip } from "../units/units";
import type { PageMeta, Parsed, ReplyLimits, Sections } from "./page-format";
import {
  assemble,
  bare,
  changes,
  checkReply,
  generated,
  knownOn,
  layoutOf,
  liveLines,
  newOn,
  oftenLine,
  ownerEdits,
  parsePage,
  perSection,
  placed,
  previousSections,
  renderPage,
  settle,
  wordsOf,
} from "./page-format";
// `bun life memory pages`: the pages step (docs/architecture.md, "The pipeline"). One page per person who has enough to
// say and per area. Each observation has one home page (`homePageOf`). A page is rebuilt from its previous version: lines
// whose observations are unchanged stay word for word, the model only adds lines for new observations, finishes
// lines or fixes lines whose observations changed, and code ages lines into Earlier and keeps the page within
// its word budget. Code checks every citation. Nothing is sent.
import { readParsedPages } from "./status-inputs";

const PAGES_PROMPT = "memory-pages.v6";
/** "Often talk about" counts the topics of the units of this many days. */
const OFTEN_DAYS = 90;
interface Target {
  /** Close to him personally: the page has Between us. */
  close: boolean;
  hold: string;
  name: string;
  /** Observations whose home is this page (importance 2+, replaced ones included), newest first. */
  observations: Shown[];
  path: string;
  ref: string;
}

const quote = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((l) => `> ${l}`.trimEnd())
    .join("\n");

export function personHold(p: Person) {
  const facts = [
    p.relation,
    p.languages && `speaks ${p.languages.join(", ")}`,
    p.aliases.length > 0 && `also ${p.aliases.join(", ")}`,
    p.projects.length > 0 && `projects: ${p.projects.join(", ")}`,
  ].filter(Boolean);
  return `${quote(`**${p.name}** · ${facts.join(" · ")}`)}\n\n_From truth/people.yaml: yours. Life never edits it._`;
}

export function ownerHold(me: Truth["me"]) {
  return `${quote(me.text.split("\n").slice(1).join("\n"))}\n\n_From truth/me.md: yours. Life never edits it._`;
}

function inferredHold(p: PersonOutsideDirectory) {
  return `${quote(`**${p.name}** · ${p.relation}`)}\n\n_Inferred by Life from messages (confidence ${p.confidence}), not in truth/: it may be wrong. Tell Life who this is and it is recorded._`;
}

/** An area page's hold: his underway projects in full (each capped), the parked or done ones counted. */
export function areaHold(a: Area, projects: Truth["projects"]) {
  if (projects.length === 0) {
    return "_Nothing about this area in truth/ yet._";
  }
  const underway = projects.filter(isUnderway);
  const rest = projects.length - underway.length;
  const each = underway.map((p) =>
    [projectHeaderOf(p), clip(p.notes.trim(), PROJECT_NOTES_MAX)]
      .filter(Boolean)
      .join("\n\n")
  );
  if (rest > 0) {
    each.push(`${rest} parked, done or dropped (truth/projects/).`);
  }
  const files = underway.map((p) => `truth/projects/${p.id}.md`).join(", ");
  return `${quote(each.join("\n\n"))}\n\n_From ${files || "truth/projects/"} (area ${a.name}): yours. Life never edits it._`;
}

async function readText(path: string) {
  const file = Bun.file(path);
  return (await file.exists()) ? await file.text() : null;
}

const exists = (path: string) => Bun.file(path).exists();

/** Every page to keep: the owner's, a person with a page and something to say (or a file already), and every area. */
async function targets(observations: Shown[], folks: People) {
  const { outsideDirectory, truth } = folks;
  const levels = levelsWith(folks);
  const paged = pagedBy(levels, await readWaiting(folks));
  const close = personallyClose(levels);
  const { homes } = placed(observations, truth, paged);
  const newest = (ref: string) =>
    (homes.get(ref) ?? [])
      .map((h) => h.o)
      .sort((a, b) => b.at.localeCompare(a.at));
  const named = new Map<string, { hold: string; name: string }>([
    ...truth.people.map(
      (p) =>
        [
          `person:${p.id}`,
          {
            hold:
              `person:${p.id}` === OWNER ? ownerHold(truth.me) : personHold(p),
            name: p.name,
          },
        ] as const
    ),
    ...outsideDirectory.map(
      (p) =>
        [
          `person:${p.id}`,
          p.kind === "inferred"
            ? { hold: inferredHold(p), name: `${p.name} (inferred)` }
            : {
                hold: `${quote(`**${p.name}**`)}\n\n_Named by his Contacts, not in truth/._`,
                name: p.name,
              },
        ] as const
    ),
  ]);
  const people = await Promise.all(
    [...paged].map(async (ref): Promise<Target | null> => {
      const person = named.get(ref);
      const homed = newest(ref);
      return person && (homed.length > 0 || (await exists(pagePath(ref))))
        ? {
            ...person,
            close: close.has(ref),
            observations: homed,
            path: pagePath(ref),
            ref,
          }
        : null;
    })
  );
  const places = truth.areas.map((a): Target => ({
    close: false,
    hold: areaHold(
      a,
      truth.projects.filter((p) => p.area === a.id)
    ),
    name: a.name,
    observations: newest(`area:${a.id}`),
    path: pagePath(`area:${a.id}`),
    ref: `area:${a.id}`,
  }));
  return {
    close,
    levels,
    targets: [...people.flatMap((t) => (t ? [t] : [])), ...places],
  };
}

interface BuiltPage {
  /** What the owner did to the page file, now recorded in corrections.jsonl. */
  corrections: Correction[];
  rejects: { reason: string; text: string }[];
  skipped: boolean;
  target: Target;
  text: string | null;
}

interface Run {
  at: string;
  /** Topic counts of units over the last 90 days, by person ref: "Often talk about". */
  often: (t: Target) => string[];
  rebuild: boolean;
  /** The directory, and the context the same for every call of a run so the prompt cache hits (`refContext`). */
  refs: ReturnType<typeof refContext>;
  statusInputs: ObservationStatusInputs;
  step: Step;
  titles: Map<string, string>;
  today: string;
}

const asInput = (o: Observation, titles: Map<string, string>) => ({
  confidence: o.confidence,
  date: o.date,
  id: o.id,
  importance: o.importance,
  in: titles.get(o.unit) ?? null,
  quote: o.quote,
  text: o.text,
  type: o.type,
  when: o.when,
  who: who(o),
});

/** The owner's edits found on the page file now, as corrections not yet in corrections.jsonl. */
function newCorrections(ref: string, prev: Parsed, r: Run): Correction[] {
  const found = ownerEdits(prev);
  const have = new Set(
    r.statusInputs.corrections.flatMap((c) =>
      c.kind === "keep-mine" && c.page === ref ? [bare(c.text)] : []
    )
  );
  const stamped = { at: r.at, schemaVersion: 1 as const };
  return [
    ...found.lines
      .filter((l) => !have.has(bare(l.text)))
      .map((l): Correction => ({
        ...stamped,
        kind: "keep-mine",
        page: ref,
        section: l.section,
        text: l.text,
      })),
    // A generated line he deleted (or rewrote: the old one is gone): its observations stay off this page.
    ...found.removed
      .filter((observations) => observations.length > 0)
      .map((observations): Correction => ({
        ...stamped,
        kind: "not-important",
        observations,
        page: ref,
      })),
  ];
}

async function buildOne(t: Target, r: Run, dir: string): Promise<BuiltPage> {
  const before = await readText(t.path);
  const prev =
    typeof before === "string" && before !== "" ? parsePage(before) : null;
  const added = prev ? newCorrections(t.ref, prev, r) : [];
  const everything = [...r.statusInputs.corrections, ...added];
  const known = knownOn(
    t.observations,
    { ...r.statusInputs, corrections: everything },
    t.ref
  );
  const visible = t.observations.filter((o) => known.byId.has(o.id));
  // The owner's lines: those in the file, and the ones Claude recorded for him as `keep-mine`.
  const owner = [
    ...(prev ? ownerEdits(prev).lines : []),
    ...everything.flatMap((e) =>
      e.kind === "keep-mine" && e.page === t.ref
        ? [{ section: e.section, text: e.text }]
        : []
    ),
  ].filter(
    (l, i, all) => all.findIndex((x) => bare(x.text) === bare(l.text)) === i
  );
  const layout = layoutOf(t.ref, t.close);
  const old = previousSections(prev, r.rebuild, layout.frozen);
  const settled = settle(old, known, layout.frozen);
  const fresh = newOn(
    visible.filter((o) => !known.retired.has(o.id)),
    prev && !r.rebuild ? prev.meta : null
  );
  const refiled = visible.flatMap((o) => (o.refiled ? [o.id] : [])).sort();
  const seen = visible.reduce(
    (m, o) => (o.madeBy.run > m ? o.madeBy.run : m),
    prev && !r.rebuild ? prev.meta.seen : ""
  );
  const often = r.often(t);
  const fixed = [t.hold, ...often, ...owner.map((o) => o.text)].reduce(
    (n, x) => n + wordsOf(x),
    0
  );
  const base = {
    corrections: added,
    rejects: [],
    target: t,
  };
  const write = (page: Sections, by: PageMeta["madeBy"], built: string) =>
    renderPage({
      hold: t.hold,
      layout,
      meta: {
        built,
        madeBy: by,
        name: t.name,
        ...(refiled.length > 0 ? { offered: refiled } : {}),
        page: t.ref,
        schemaVersion: 1,
        seen,
      },
      often,
      owner,
      sections: page,
      title: t.name,
    });
  /** The page file, or null when it would be the same one (a quiet page keeps its file, and git stays quiet). */
  const finish = (page: Sections, by: PageMeta["madeBy"]) =>
    prev && write(page, prev.meta.madeBy, prev.meta.built) === before
      ? null
      : write(page, by, r.at);

  const current = liveLines(settled.sections, layout);
  const check = (): ReplyLimits => ({
    changed: settled.changed,
    covered: new Set(
      Object.values(settled.sections)
        .flat()
        .flatMap((l) => l.cites)
    ),
    current,
    fresh: new Set(fresh.map((o) => o.id)),
    known,
    layout,
    owner: owner.map((o) => bare(o.text)),
  });
  const cited = [...current].flatMap(([h, k]) =>
    settled.changed.has(h) ? [k.line] : []
  );
  if (fresh.length === 0 && cited.length === 0) {
    // Nothing new: no model. Lines still age into Earlier and the budget still holds.
    const kept = assemble(settled.sections, checkReply({}, check()), known, {
      fixed,
      layout,
      today: r.today,
    });
    return {
      ...base,
      skipped: true,
      text: prev ? finish(kept, prev.meta.madeBy) : null,
    };
  }
  const c = check();
  const input = {
    cited: cited
      .flatMap((l) => l.cites)
      .filter((id, i, all) => all.indexOf(id) === i)
      .flatMap((id) => {
        const o = known.byId.get(id);
        return o ? [asInput(o, r.titles)] : [];
      }),
    existing: [...current].map(([line, { key, line: l }]) => ({
      changed: c.changed.has(line),
      cites: l.cites,
      line,
      section: key,
      text: l.text,
    })),
    // Who and what the page's observations name beyond the context.
    involved: involvedOf(
      r.refs,
      new Set([t.ref, ...visible.flatMap((o) => o.subjects)])
    ),
    // Newest first, within the character budget: what a new page is built from.
    observations: within(
      fresh.map((o) => asInput(o, r.titles)),
      callCharsOf(r.step.llm),
      (x) => JSON.stringify(x).length
    ),
    owner: owner.map((o) => bare(o.text)),
    page: { hold: t.hold, name: t.name, ref: t.ref },
    sections: layout.live,
    today: r.today,
  };
  refuseIfDeletedSince(r.step.now);
  const json = await r.step.ask({
    context: r.refs.context,
    dir,
    input,
    prompt: PAGES_PROMPT,
    // The page itself is Life's own lines; its observations count by the units they came from.
    reads: readsOf([
      { source: "memory", unit: t.ref },
      ...[...input.cited, ...input.observations]
        .flatMap(({ id }) => known.byId.get(id) ?? [])
        .map((o) => ({ source: o.source.channel, unit: o.unit })),
    ]),
  });
  // Only the observations the model was shown can start a line.
  const shown = new Set(input.observations.map((o) => o.id));
  const reply = checkReply(json, {
    ...c,
    fresh: new Set([...c.fresh].filter((id) => shown.has(id))),
  });
  await Bun.write(
    join(dir, "rejects.json"),
    JSON.stringify(reply.rejects, null, 1)
  );
  const sections = assemble(settled.sections, reply, known, {
    fixed,
    layout,
    today: r.today,
  });
  const madeBy = r.step.madeBy(PAGES_PROMPT);
  return {
    ...base,
    rejects: reply.rejects,
    skipped: false,
    text: finish(sections, madeBy),
  };
}

/** Deletes the page files no target claims any more (a person folded into another, a person who lost their page). */
export async function removeOrphans(dir: string, keep: Set<string>) {
  const found = await Promise.all(
    PAGE_KINDS.map(async (kind) =>
      (await readdir(join(dir, kind)).catch(() => []))
        .filter((name) => name.endsWith(".md"))
        .map((name) => join(dir, kind, name))
    )
  );
  const orphans = found.flat().filter((path) => !keep.has(path));
  // Read before they go: his edits on a page that leaves are still his (`pages` records them).
  const read = await Promise.all(
    orphans.map(async (path) => ({ path, text: await readText(path) }))
  );
  await Promise.all(orphans.map((path) => rm(path)));
  return read;
}

/**
 * For each person ref: the unit ids to count topics over (the units of their observations, the units they are in, as
 * of today: `unitNow`).
 */
function oftenBy(
  units: Unit[],
  verdicts: Verdicts,
  day: string,
  refOf: (ref: string) => string
) {
  const since = daysBefore(day, OFTEN_DAYS);
  const recent = units
    .filter(
      (u) =>
        (typeof u.drop !== "string" || u.drop === "") &&
        u.date >= since &&
        u.date <= day
    )
    .map((u) => unitNow(u, refOf));
  return (t: Target) => {
    // His page would count every unit: he is in all of them.
    if (!t.ref.startsWith("person:") || t.ref === OWNER) {
      return [];
    }
    const own = new Set(t.observations.map((o) => o.unit));
    const counts = new Map<string, number>();
    for (const u of recent) {
      if (u.people.includes(t.ref) || own.has(u.id)) {
        for (const topic of verdictOf(verdicts, u)?.topics ?? []) {
          counts.set(topic, (counts.get(topic) ?? 0) + 1);
        }
      }
    }
    return oftenLine(counts);
  };
}

interface PagesOptions {
  only?: string;
  rebuild?: boolean;
  /** Appends his edits on a page before it is rewritten or removed: the corrections writer, passed by the night's step so this pass imports no writer of another stage. */
  recordCorrections: (list: Correction[]) => unknown;
}

/** `bun life memory pages`. Its callers hold the memory lock (`locked`, memory-lock.ts); the nightly commits what it writes. */
export async function pages(opts: PagesOptions) {
  const step = await begin("pages", "main", { prompt: PAGES_PROMPT });
  const { now, today: day } = step;

  const inputs = `${readPeopleStamp()}/${readChangeStamp([CLOSENESS, UNRESOLVED])}`;
  const stamp = (): string => `${inputs}/${readChangeStamp([PAGES])}`;
  const [people, units] = await Promise.all([
    readPeople(),
    readUnits(daysBefore(day, OFTEN_DAYS)),
  ]);
  const verdicts = readVerdicts();
  const parsedPages = await readParsedPages();
  const current = await readPageObservations(peopleReadsOf(people), {
    ids: parsedPages.flatMap(({ meta }) =>
      Object.values(meta.lines)
        .flat()
        .concat(meta.offered ?? [])
    ),
    recentFrom: daysBefore(day, OFTEN_DAYS),
    rebuild: opts.rebuild === true || opts.only !== undefined,
    stamp: stamp(),
  });
  const {
    close,
    levels,
    targets: all,
  } = await targets(current.observations, people);
  const refs = refContext(people, close, contextPeopleBy(levels));
  const { only, recordCorrections } = opts;
  const chosen =
    typeof only === "string" && only !== ""
      ? all.filter(
          (t) =>
            t.ref === `person:${only}` ||
            t.ref === `area:${only}` ||
            (nameKey(only) !== "" && nameKey(t.name) === nameKey(only))
        )
      : all;
  const r: Run = {
    at: now.toISOString(),
    often: oftenBy(units, verdicts, day, people.refOf),
    rebuild: opts.rebuild ?? false,
    refs,
    statusInputs: current.statusInputs,
    step,
    titles: new Map(
      [
        ...units,
        ...readUnitsFor(
          chosen.flatMap((t) => t.observations.map((o) => o.unit)),
          chosen.flatMap((t) => t.observations.map((o) => o.date))
        ),
      ].map((u) => [u.id, u.title])
    ),
    today: day,
  };
  const built: BuiltPage[] = [];
  // One bad page keeps its previous version; the next run tries again. Each page is written as its batch ends, his
  // edits on it recorded first, so a run killed midway keeps the pages it finished.
  await inBatches(chosen, step, (t, bdir) =>
    step.attempt(
      async () => {
        const page = await buildOne(t, r, bdir);
        await recordCorrections(page.corrections);
        if (typeof page.text === "string" && page.text !== "") {
          refuseIfDeletedSince(now);
          await mkdir(join(t.path, ".."), { recursive: true });
          writeWhole(t.path, page.text);
        }
        built.push(page);
      },
      { page: t.ref }
    )
  );
  // A page no one keeps any more (a person no longer close, an area gone) leaves, his edits on it recorded first; git
  // keeps it. The report names them and why.
  const isOnly = typeof only === "string" && only !== "";
  const gone = (
    isOnly || hasDeletedSince(now)
      ? []
      : await removeOrphans(PAGES, new Set(all.map((t) => t.path)))
  ).flatMap(({ text }) => {
    const parsed =
      typeof text === "string" && text !== "" ? parsePage(text) : null;
    return parsed ? [parsed] : [];
  });
  await recordCorrections(
    gone.flatMap((g) => newCorrections(g.meta.page, g, r))
  );
  if (!isOnly && step.stats.failed === 0 && !hasDeletedSince(now)) {
    current.advance(stamp());
  }
  return {
    dropped: gone.map(
      (g) =>
        `${g.meta.name} (${levels.get(g.meta.page)?.why ?? (g.meta.page.startsWith("area:") ? "its area is gone" : "no longer known")})`
    ),
    ...step.end({
      corrections: built.reduce((n, b) => n + b.corrections.length, 0),
      pages: built.length,
      rejects: built.reduce((n, b) => n + b.rejects.length, 0),
      skipped: built.filter((b) => b.skipped).length,
    }),
    /** Per page that changed since the last commit (the last night): lines added, moved to Earlier and removed. */
    changes: changedSinceCommit(),
  };
}

/**
 * Each page that changed since `~/Life`'s last commit (the night's), hand runs' rewrites included, against its
 * committed version: lines added, moved to Earlier and removed. A page gone counts its lines removed.
 */
export function changedSinceCommit(root = OWNER_DATA_DIR, dir = PAGES) {
  if (git(root, ["rev-parse", "--git-dir"]).exitCode !== 0) {
    throw new Error(`${root} is not a git repository`);
  }
  const at = relative(root, dir);
  // Every page committed (none before the first commit) and every page now, as git names them (always with `/`): a
  // page new or gone counts too.
  const list = (args: string[]) =>
    git(root, [...args, "-z", "--", at])
      .stdout.toString()
      .split("\0");
  const committed = list(["ls-tree", "-r", "--name-only", "HEAD"]);
  const now = list(["ls-files", "--cached", "--others"]);
  const paths = [...new Set([...committed, ...now])].filter((p) =>
    p.endsWith(".md")
  );
  return paths.flatMap((path) => {
    const head = git(root, ["show", `HEAD:${path}`]);
    const was = parsePage(head.exitCode === 0 ? head.stdout.toString() : "");
    const file = join(root, path);
    const is = existsSync(file) ? parsePage(readFileSync(file, "utf-8")) : null;
    const name = is?.meta.name ?? was?.meta.name;
    const c = changes(
      was ? generated(was) : perSection(),
      is ? generated(is) : perSection()
    );
    return typeof name === "string" &&
      name !== "" &&
      c.added + c.moved + c.removed > 0
      ? [{ page: name, ...c }]
      : [];
  });
}

export { placed } from "./page-format";

export type { MatterBriefingInput } from "./matter-briefing-pass";
export {
  readMatterBriefing,
  writeMatterBriefings,
} from "./matter-briefing-pass";
export type {
  CitesStand,
  PersonNow,
  PersonNowInput,
  PersonNowText,
} from "./person-now-pass";
export { readPersonNow, writePersonNow } from "./person-now-pass";
export type {
  PersonPortraitInput,
  PortraitMaterial,
  PortraitStanding,
} from "./person-portrait-pass";
export {
  portraitInputOf,
  readPersonPortrait,
  writePersonPortrait,
} from "./person-portrait-pass";
