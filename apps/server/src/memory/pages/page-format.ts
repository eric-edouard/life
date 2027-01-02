import { parse } from "yaml";
import { z } from "zod";

import type { SwitchedSection } from "../../core/add-ons";
import { isSectionOn } from "../../core/add-ons";
import { wordCountOf } from "../../core/clip-words";
import { daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { PageSection } from "../../records/correction";
import { MadeBy } from "../../records/fields";
import type { Observation } from "../../records/observation";
import { KEEP_AT } from "../../records/unit";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import { observationStatusOf, shows } from "../corrections/status-folds";
import type { Truth } from "../identity/read-truth";
import { OWNER, othersIn } from "../identity/read-truth";

// The pure parts of pages (docs/architecture.md, "The pipeline"): a page's file format, where each observation lives, the owner's
// edits found in a page, the consolidation reply checked and merged into the previous page, and the rules code
// enforces (no churn, aging, the word budget). No disk, network or clock.

export type Key = z.infer<typeof PageSection>;

/**
 * Every section a page can have, in page order (`PageSection`'s). The live ones hold where things stand: a line ages
 * into Earlier when no cited observation is newer than `ages` days (never, without it). Only the owner's page has
 * Views and Health.
 */
const SECTION: Record<Key, { ages?: number; title: string }> = {
  // What lasts between him and someone close (the relationship, agreements, boundaries, turning points): a line leaves
  // when it is done, replaced, or a year goes by with nothing newer behind it.
  between_us: { ages: 365, title: "Between us" },
  earlier: { title: "Earlier" },
  health: { ages: 60, title: "Health" },
  now: { ages: 21, title: "Now" },
  views: { title: "Views, values and habits" },
};
const SECTIONS = PageSection.options.map((key) => ({ key, ...SECTION[key] }));
const LIVE = SECTIONS.filter((s) => s.key !== "earlier");

/**
 * What a page has: its live sections and words ("What I hold" included). The owner's page has Views and Health (the
 * `aboutMe` add-on); the page of someone close to him personally (`close`: their closeness level) has Between us (the
 * `relationships` add-on) and more words. A section whose add-on is off is `frozen`: not offered to the model, never
 * aged or moved to Earlier, its stored lines kept as they are (readers hide them). `on`: whether a switched section is on.
 */
export const layoutOf = (
  ref: string,
  close = false,
  on: (section: SwitchedSection) => boolean = isSectionOn
): {
  frozen: Key[];
  live: typeof LIVE;
  words: number;
} => {
  const live = (...keys: Key[]) => LIVE.filter((s) => keys.includes(s.key));
  if (ref === OWNER) {
    return on("views")
      ? { frozen: [], live: live("views", "health", "now"), words: 2000 }
      : { frozen: ["views", "health"], live: live("now"), words: 2000 };
  }
  if (!on("between_us")) {
    return { frozen: ["between_us"], live: live("now"), words: 800 };
  }
  return close
    ? { frozen: [], live: live("between_us", "now"), words: 1100 }
    : { frozen: [], live: live("now"), words: 800 };
};
export type Layout = ReturnType<typeof layoutOf>;
const hasSection = (l: Layout, key: Key) =>
  key === "earlier" || l.live.some((s) => s.key === key);
/** Whether a page file shows the section: it has it, or keeps it frozen. */
const keeps = (l: Layout, key: Key) =>
  hasSection(l, key) || l.frozen.includes(key);
/** Earlier keeps this many lines at most, oldest dropped first. */
const EARLIER_MAX = 30;
/** Words kept free for Earlier when the live sections are long: their oldest lines move there beyond this. */
const EARLIER_ROOM = 150;
const HOLD = "What I hold";
const OFTEN = "Often talk about";
const CITES = / ?\[(obs_[0-9a-f]{12}(?:, obs_[0-9a-f]{12})*)\]$/;
const BULLET = /^- /;
const DATED = /^(\d{4}-\d{2}-\d{2}) · (.*)$/;
const FRONT = /^---\n([\s\S]*?)\n---\n/;
const HEADING = /^## (.+)$/;

/** A generated line: its words, the observations it rests on and, in Earlier, the day it is about. */
export interface PageLine {
  cites: string[];
  date?: string;
  text: string;
}
/** A page's lines by section; the sections a page shows are `layoutOf`'s. */
export type Sections = Record<Key, PageLine[]>;

export const PageMeta = z.object({
  built: z.string(),
  /** Hash of each generated line -> the observations it cites. A line not listed here is the owner's. */
  lines: z.record(z.string(), z.array(z.string())),
  madeBy: MadeBy,
  name: z.string(),
  /** Observations it was offered because who they are about changed since they were written (`refiled`): not again. */
  offered: z.array(z.string()).optional(),
  page: z.string(),
  schemaVersion: z.literal(1),
  /** The newest extraction run (`madeBy.run`) the page has read; later observations are new to it. */
  seen: z.string(),
});
export type PageMeta = z.infer<typeof PageMeta>;

/** A page as found on disk: its frontmatter and, per section, the lines in it (generated or the owner's). */
export interface Parsed {
  meta: PageMeta;
  raw: Record<Key, string[]>;
}

export const perSection = <T>(): Record<Key, T[]> => ({
  between_us: [],
  earlier: [],
  health: [],
  now: [],
  views: [],
});

export const lineHash = (line: string) => digest("sha1", line.trim(), 10);

export function renderLine(key: Key, l: PageLine) {
  const cites = ` [${l.cites.join(", ")}]`;
  return key === "earlier"
    ? `- ${l.date} · ${l.text}${cites}`
    : `- ${l.text}${cites}`;
}

/** The observations a page line cites (none for a heading, an owner's line or the frontmatter). */
export const citesOf = (line: string) =>
  CITES.exec(line)?.[1]?.split(", ") ?? [];

/** A line's words without its bullet and cites, to compare lines. */
export const bare = (line: string) =>
  line.replace(BULLET, "").replace(CITES, "").trim();

/** A generated line read back from its section (the inverse of renderLine). */
export function readLine(key: Key, line: string): PageLine {
  const cites = citesOf(line);
  const body = bare(line);
  if (key === "earlier") {
    const m = DATED.exec(body);
    return { cites, date: m?.[1], text: m?.[2] ?? body };
  }
  return { cites, text: body };
}

export function parsePage(text: string): Parsed | null {
  const front = FRONT.exec(text);
  const front1 = front?.[1];
  const meta = PageMeta.safeParse(
    typeof front1 === "string" && front1 !== "" ? parse(front1) : null
  );
  if (!(front && meta.success)) {
    return null;
  }
  const raw = perSection<string>();
  let key: Key | null = null;
  for (const line of text.slice(front[0].length).split("\n")) {
    const heading = HEADING.exec(line)?.[1];
    if (heading !== undefined) {
      key = SECTIONS.find((s) => s.title === heading)?.key ?? null;
    } else if (key && line.trim()) {
      raw[key].push(line.trimEnd());
    }
  }
  return { meta: meta.data, raw };
}

/**
 * The owner's edits since the page was written: lines he wrote or rewrote (not among the generated hashes), and
 * generated lines he deleted (by the observations they cited).
 */
export function ownerEdits(p: Parsed) {
  const present = new Set<string>();
  const lines: { section: Key; text: string }[] = [];
  for (const { key } of SECTIONS) {
    for (const line of p.raw[key]) {
      const h = lineHash(line);
      present.add(h);
      if (!(h in p.meta.lines)) {
        lines.push({ section: key, text: line });
      }
    }
  }
  const removed = Object.entries(p.meta.lines).flatMap(([h, cites]) =>
    present.has(h) ? [] : [cites]
  );
  return { lines, removed };
}

/** The generated lines of a parsed page, by section (the owner's left out). */
export function generated(p: Parsed): Sections {
  const out = perSection<PageLine>();
  for (const { key } of SECTIONS) {
    out[key] = p.raw[key]
      .filter((l) => lineHash(l) in p.meta.lines)
      .map((l) => readLine(key, l));
  }
  return out;
}

/** Words a reader sees in `text`: cites and bullets do not count (`wordCountOf`). */
export const wordsOf = (text: string) => wordCountOf(bare(text));

export function renderPage(opts: {
  hold: string;
  layout: Layout;
  meta: Omit<PageMeta, "lines">;
  /** Lines of "Often talk about" (person pages), computed by code. */
  often?: string[];
  owner: { section: Key; text: string }[];
  sections: Sections;
  title: string;
}) {
  const lines: PageMeta["lines"] = {};
  const body = [`# ${opts.title}`, "", `## ${HOLD}`, "", opts.hold.trim(), ""];
  const { layout } = opts;
  for (const { key, title } of SECTIONS.filter((s) => keeps(layout, s.key))) {
    const section = [
      ...opts.sections[key].map((l) => {
        const text = renderLine(key, l);
        lines[lineHash(text)] = l.cites;
        return text;
      }),
      // His line under a section this page doesn't have stays his, in Now.
      ...opts.owner
        .filter((x) => (keeps(layout, x.section) ? x.section : "now") === key)
        .map((o) => o.text),
    ];
    // A frozen section shows only what it holds: a page that never had it gets no empty heading.
    if (section.length === 0 && !hasSection(layout, key)) {
      continue;
    }
    body.push(
      `## ${title}`,
      "",
      ...section,
      ...(section.length > 0 ? [""] : [])
    );
  }
  if (opts.often && opts.often.length > 0) {
    body.push(`## ${OFTEN}`, "", ...opts.often, "");
  }
  const meta = { ...opts.meta, lines };
  const front = Object.entries(meta)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");
  return `---\n${front}\n---\n${body.join("\n").trimEnd()}\n`;
}

// --- where an observation lives ----------------------------------------------------------------------------------

/** What someone is like: about the owner alone, his, whatever its area. */
const PROFILE = new Set<Observation["type"]>(["about_a_person", "preference"]);

/**
 * The page an observation lives on, computed on every run and never stored: the page of who it is `about` (the owner, or
 * someone with a page) when extraction said so; else the person's page when it is about exactly one person (not the owner)
 * who has one, else the area page of its project (`Project.area`), else the owner's own when
 * it is about him alone (`unmapped`: it names someone Life can't map) and says what he is like or has no area, else its
 * own area, else none. Other pages may mention a fact; only its home says it.
 */
export function homePageOf(
  o: Pick<Observation, "about" | "area" | "subjects" | "type"> & {
    unmapped: boolean;
  },
  truth: Pick<Truth, "projects">,
  paged: ReadonlySet<string>
) {
  if (
    typeof o.about === "string" &&
    o.about !== "" &&
    (o.about === OWNER || paged.has(o.about))
  ) {
    return o.about;
  }
  const people = othersIn(o.subjects);
  const person = people.length === 1 ? people[0] : undefined;
  if (typeof person === "string" && person !== "" && paged.has(person)) {
    return person;
  }
  for (const e of o.subjects) {
    const area = truth.projects.find((p) => `project:${p.id}` === e)?.area;
    if (typeof area === "string" && area !== "") {
      return `area:${area}`;
    }
  }
  if (
    people.length === 0 &&
    o.subjects.includes(OWNER) &&
    !o.unmapped &&
    (PROFILE.has(o.type) || typeof o.area !== "string" || o.area === "")
  ) {
    return OWNER;
  }
  return typeof o.area === "string" && o.area !== "" ? `area:${o.area}` : null;
}

/**
 * The page lines by home page (`homePageOf`), given who has a page (`paged`: the closeness levels, `pagedNow`). A
 * conditional claim (a hypothesis, a quote, an AI's text read aloud) stays searchable, never a page line.
 */
export function placed<T extends Observation & { unmapped: boolean }>(
  observations: T[],
  truth: Pick<Truth, "projects">,
  paged: ReadonlySet<string>
) {
  const lines = observations.filter(
    (o) => o.importance >= KEEP_AT && o.modality !== "conditional"
  );
  const homes = Map.groupBy(
    lines.flatMap((o) => {
      const home = homePageOf(o, truth, paged);
      return typeof home === "string" && home !== "" ? [{ home, o }] : [];
    }),
    (h) => h.home
  );
  return { homes };
}

// --- merging the reply into the previous page --------------------------------------------------------------------

/**
 * What is new to a page since `seen` (its last reading, null for a page built from scratch): extracted since, or
 * refiled onto it since it was written (who it is about changed) and not offered to it yet.
 */
export function newOn<T extends Observation & { refiled: boolean }>(
  observations: T[],
  seen: Pick<PageMeta, "offered" | "seen"> | null
) {
  const offered = new Set(seen?.offered);
  return observations.filter(
    (o) =>
      !seen || o.madeBy.run > seen.seen || (o.refiled && !offered.has(o.id))
  );
}

/** What a page may cite: the observations homed on it and shown (retired included), and which of them are retired. */
export interface Known {
  byId: Map<string, Observation>;
  retired: Set<string>;
}

/** What `page` may cite of its observations: those that show there (`observationStatusOf`); a retired one stays cited, never new. */
export function knownOn(
  observations: Observation[],
  statusInputs: ObservationStatusInputs,
  page: string
): Known {
  const shown = observations.flatMap((o) => {
    const s = observationStatusOf(o, statusInputs);
    return shows(s, page) ? [{ o, retired: s.state === "retired" }] : [];
  });
  return {
    byId: new Map(shown.map(({ o }) => [o.id, o])),
    retired: new Set(
      shown.flatMap(({ o, retired }) => (retired ? [o.id] : []))
    ),
  };
}

const newestDate = (l: PageLine, k: Known) =>
  l.cites.reduce((m, id) => {
    const d = k.byId.get(id)?.date ?? "";
    return d > m ? d : m;
  }, "");

const dated = (l: PageLine, k: Known): PageLine => ({
  ...l,
  date: l.date ?? newestDate(l, k),
});

/**
 * The previous page's lines against what is true now. A line whose observations are all still shown stays word for
 * word. One that lost some (hidden by a correction, homed elsewhere, or replaced by a newer observation) keeps its live
 * cites and is flagged `changed`, so the model may rewrite it; one with none left is dropped, or moved to Earlier
 * when its observations were only replaced. The `frozen` sections (`layoutOf`) pass through untouched: their add-on is
 * off, so none of their lines is judged or dropped.
 */
export function settle(prev: Sections, k: Known, frozen: Key[] = []) {
  const out = perSection<PageLine>();
  const changed = new Set<string>();
  for (const { key } of SECTIONS) {
    if (frozen.includes(key)) {
      out[key] = prev[key];
      continue;
    }
    const live = key !== "earlier";
    for (const l of prev[key]) {
      const alive = l.cites.filter((id) => k.byId.has(id));
      const current = alive.filter((id) => !k.retired.has(id));
      if (alive.length === 0) {
        continue;
      }
      if (current.length === 0 && live) {
        out.earlier.push(dated({ cites: alive, text: l.text }, k));
        continue;
      }
      // Whatever the model does with a flagged line, it rests on live observations only from here on.
      const kept = { ...l, cites: live ? current : alive };
      out[key].push(kept);
      if (
        live &&
        (alive.length < l.cites.length || current.length < alive.length)
      ) {
        changed.add(lineHash(renderLine(key, kept)));
      }
    }
  }
  return { changed, sections: out };
}

/**
 * The generated lines a page build starts from: the previous page's, or none on a rebuild, which starts the live
 * sections over but never a `frozen` one (its add-on is off, its lines are kept).
 */
export function previousSections(
  prev: Parsed | null,
  rebuild: boolean,
  frozen: Key[]
) {
  const stored = prev ? generated(prev) : perSection<PageLine>();
  return rebuild
    ? {
        ...perSection<PageLine>(),
        ...Object.fromEntries(frozen.map((key) => [key, stored[key]])),
      }
    : stored;
}

const Cited = z.object({
  cites: z.array(z.string()).default([]),
  text: z.string().min(1).max(400),
});
const Added = Cited.extend({
  section: PageSection.exclude(["earlier"]).default("now"),
});
const Past = Cited.extend({ date: z.iso.date() });
const Rewrite = Cited.extend({ line: z.string() });
export interface ReplyLimits {
  /** Hashes of the live lines that are kept, and the ones among them whose cites changed. */
  changed: Set<string>;
  /** Observations the kept lines already rest on. */
  covered: Set<string>;
  /** The kept live lines by hash, with their section (`liveLines`). */
  current: ReturnType<typeof liveLines>;
  /** Ids given as new this run: only these can start a line, extend one or replace an older observation. */
  fresh: Set<string>;
  known: Known;
  /** This page's sections: where a new line may go. */
  layout: Layout;
  /** The words of the owner's lines: a new line may not repeat one. */
  owner: string[];
}

/** The most words a page line holds: the prompt asks about 30 (a 93-word line stood on 5 Dec 2026). */
const LINE_WORDS_MAX = 45;

/**
 * Why a well-formed new line can't stand, or false. `used`: observations already behind a line; `said`: the words of
 * the lines kept and taken so far, which a line may not repeat.
 */
const whyNot = (
  l: PageLine,
  c: ReplyLimits,
  used: Set<string>,
  said: Set<string>,
  section: Key
) =>
  (wordsOf(l.text) > LINE_WORDS_MAX && "too-long") ||
  (said.has(bare(l.text)) && "duplicate") ||
  (!hasSection(c.layout, section) && "section") ||
  (l.cites.length === 0 && "no-cite") ||
  (l.cites.some((id) => !c.known.byId.has(id)) && "unknown-cite") ||
  (l.cites.every((id) => c.known.retired.has(id)) && "retired") ||
  (!l.cites.some((id) => c.fresh.has(id)) && "not-new") ||
  (c.owner.includes(l.text) && "owner-line") ||
  (l.cites.every((id) => used.has(id)) && "repeat");

/** Why a rewrite's words can't stand: over `LINE_WORDS_MAX`, or another kept line's words; or false. */
const whyNotWords = (text: string, was: string, said: Set<string>) =>
  (wordsOf(text) > LINE_WORDS_MAX && "too-long") ||
  (bare(text) !== bare(was) && said.has(bare(text)) && "duplicate");

const items = (v: unknown) => z.array(z.unknown()).catch([]).parse(v);

/**
 * The consolidation reply, checked. The model may only: add a line to a live section (`now`) or a dated Earlier line
 * (`earlier`) for new observations; move a kept line to Earlier (`done`, by hash); rewrite a kept line whose cites changed
 * or that takes in new ones and keeps its own (`rewrite`, by hash). Code keeps any other line as it is. What is refused
 * is counted, not trusted. Retiring an observation is extraction's, where the evidence is (extract.ts).
 */
export function checkReply(reply: unknown, c: ReplyLimits) {
  const body = z.record(z.string(), z.unknown()).parse(reply);
  const rejects: { reason: string; text: string }[] = [];
  const used = new Set(c.covered);
  const said = new Set([...c.current.values()].map((x) => bare(x.line.text)));
  const take = <T extends PageLine & { section?: Key }>(
    raws: unknown[],
    shape: z.ZodType<T>
  ) =>
    raws.flatMap((raw) => {
      const r = shape.safeParse(raw);
      if (!r.success) {
        rejects.push({ reason: "shape", text: JSON.stringify(raw) });
        return [];
      }
      const l = { ...r.data, cites: [...new Set(r.data.cites)] };
      const reason = whyNot(l, c, used, said, l.section ?? "earlier");
      if (typeof reason === "string") {
        rejects.push({ reason, text: l.text });
        return [];
      }
      said.add(bare(l.text));
      for (const id of l.cites) {
        used.add(id);
      }
      return [l];
    });
  const add = take(items(body.now), Added);
  const earlier = take(items(body.earlier), Past);
  const done = items(body.done).flatMap((h) =>
    typeof h === "string" && c.current.has(h) ? [h] : []
  );
  const rewrite = new Map<string, PageLine>();
  const known = (id: string) =>
    c.known.byId.has(id) && !c.known.retired.has(id);
  for (const raw of items(body.rewrite)) {
    const r = Rewrite.safeParse(raw);
    const was = r.success ? c.current.get(r.data.line) : undefined;
    const cites = r.success ? [...new Set(r.data.cites)] : [];
    const added = cites.filter((id) => c.fresh.has(id) && !used.has(id));
    const grows =
      added.length > 0 &&
      was?.line.cites.every((id) => cites.includes(id)) === true;
    if (!(r.success && was && (c.changed.has(r.data.line) || grows))) {
      rejects.push({ reason: "unchanged-line", text: JSON.stringify(raw) });
      continue;
    }
    const reason =
      cites.length === 0 || !cites.every(known)
        ? "bad-cite"
        : whyNotWords(r.data.text, was.line.text, said);
    if (typeof reason === "string") {
      rejects.push({ reason, text: r.data.text });
    } else {
      rewrite.set(r.data.line, { cites, text: r.data.text });
      // Duplicates are checked against the page as it will be written: the replaced words are free again.
      said.delete(bare(was.line.text));
      said.add(bare(r.data.text));
      for (const id of added) {
        used.add(id);
      }
    }
  }
  return { add, done, earlier, rejects, rewrite };
}

type Merge = ReturnType<typeof checkReply>;

/** Every kept live line by its hash, with its section: what `done` and `rewrite` may name. */
export const liveLines = (s: Sections, { frozen }: Layout) =>
  new Map(
    LIVE.filter((x) => !frozen.includes(x.key)).flatMap(({ key }) =>
      s[key].map(
        (line) => [lineHash(renderLine(key, line)), { key, line }] as const
      )
    )
  );

/** Newest evidence first, then the words, so the same lines always come out in the same order. */
const byNewest = (k: Known) => (a: PageLine, b: PageLine) =>
  newestDate(b, k).localeCompare(newestDate(a, k)) ||
  a.text.localeCompare(b.text);
const byDay = (a: PageLine, b: PageLine) =>
  (b.date ?? "").localeCompare(a.date ?? "") || a.text.localeCompare(b.text);

/**
 * The next page: kept lines verbatim, plus what the reply added, finished or rewrote. Then code's rules: a live line
 * with no cited observation newer than its section's `ages` days ages into Earlier (dated by its newest observation);
 * Earlier is capped; the whole page fits its words by moving the oldest live lines to Earlier and dropping the oldest
 * Earlier. `fixed` is the words of what code cannot trim (hold, owner lines, Often talk about).
 */
export function assemble(
  settled: Sections,
  m: Merge,
  k: Known,
  opts: { fixed: number; layout: Layout; today: string }
): Sections {
  const out = perSection<PageLine>();
  const { frozen } = opts.layout;
  for (const { key } of LIVE.filter((x) => !frozen.includes(x.key))) {
    for (const l of settled[key]) {
      const h = lineHash(renderLine(key, l));
      // A section the page no longer has (he is no longer close) leaves its lines in Earlier.
      if (m.done.includes(h) || !keeps(opts.layout, key)) {
        out.earlier.push(dated(l, k));
      } else {
        out[key].push(m.rewrite.get(h) ?? l);
      }
    }
  }
  for (const { section, ...l } of m.add) {
    out[section].push(l);
  }
  out.earlier.push(...settled.earlier, ...m.earlier);
  const again = settle(out, k).sections;
  const aged = {
    ...again,
    ...Object.fromEntries(frozen.map((key) => [key, settled[key]])),
    earlier: [...again.earlier],
  };
  for (const { key, ...s } of opts.layout.live) {
    if (s.ages !== undefined) {
      const edge = daysBefore(opts.today, s.ages);
      const all = again[key];
      aged[key] = all.filter((l) => newestDate(l, k) >= edge);
      aged.earlier.push(
        ...all.filter((l) => newestDate(l, k) < edge).map((l) => dated(l, k))
      );
    }
  }
  return fit(aged, k, opts.fixed, opts.layout);
}

const sectionWords = (s: Sections) =>
  SECTIONS.reduce(
    (n, { key }) =>
      n + s[key].reduce((m, l) => m + wordsOf(renderLine(key, l)), 0),
    0
  );

/**
 * Sorts the sections and enforces the caps. The live sections may take all the page's words but EARLIER_ROOM: beyond
 * that, the line with the oldest evidence in a section that ages moves to Earlier (one that never ages goes last).
 * Earlier is cut to EARLIER_MAX lines, then oldest-first until the whole page fits. A frozen section is carried over.
 */
export function fit(
  s: Sections,
  k: Known,
  fixed: number,
  { frozen, live, words }: Layout
): Sections {
  const out = perSection<PageLine>();
  for (const { key } of live) {
    out[key] = [...s[key]].sort(byNewest(k));
  }
  let earlier = [...s.earlier];
  const lines = () =>
    live.flatMap((x) =>
      out[x.key].map((l) => ({ key: x.key, l, last: x.ages === undefined }))
    );
  while (
    lines().length > 1 &&
    fixed + sectionWords({ ...out, earlier: [] }) > words - EARLIER_ROOM
  ) {
    // A line of a section that ages before one that never does; then the oldest evidence; among equals, the last.
    const oldest = lines().reduce((a, b) =>
      (a.last === b.last ? newestDate(b.l, k) <= newestDate(a.l, k) : a.last)
        ? b
        : a
    );
    out[oldest.key] = out[oldest.key].filter((l) => l !== oldest.l);
    earlier.push(dated(oldest.l, k));
  }
  earlier = earlier.sort(byDay).slice(0, EARLIER_MAX);
  while (
    earlier.length > 0 &&
    fixed + sectionWords({ ...out, earlier }) > words
  ) {
    earlier.pop();
  }
  // A frozen section is kept as it is and costs the page no words: readers hide it.
  return {
    ...out,
    ...Object.fromEntries(frozen.map((key) => [key, s[key]])),
    earlier,
  };
}

/**
 * What changed between two versions of a page, in lines: `added` (words not on the page before), `moved` (a live line
 * now in Earlier) and `removed` (words no longer on the page). An amended line is one removed and one added.
 */
export function changes(before: Sections, after: Sections) {
  const words = (s: Sections, keys: readonly Key[]) =>
    new Set(keys.flatMap((key) => s[key].map((l) => l.text)));
  const live = LIVE.map((x) => x.key);
  const was = words(before, [...live, "earlier"]);
  const is = words(after, [...live, "earlier"]);
  const count = (list: Set<string>, not: Set<string>) =>
    [...list].filter((t) => !not.has(t)).length;
  return {
    added: count(is, was),
    moved: [...words(after, ["earlier"])].filter(
      (t) => words(before, live).has(t) && !words(before, ["earlier"]).has(t)
    ).length,
    removed: count(was, is),
  };
}

/** The topics a person is often about, as one line: `ai (12), construction (9)`; none when no topic repeats. */
export function oftenLine(counts: Map<string, number>, top = 8) {
  const list = [...counts]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, top);
  return list.length > 0
    ? [`- ${list.map(([t, n]) => `${t} (${n})`).join(", ")}`]
    : [];
}

/** A page file as a reader sees it: everything but its frontmatter. */
export const bodyOf = (text: string) => text.replace(FRONT, "").trim();

/** The headings of a page's frozen sections (`layoutOf`), which readers hide. */
export const frozenTitles = (ref: string) =>
  new Set(layoutOf(ref).frozen.map((k) => SECTION[k].title));

/** The section a body line opens, or undefined. */
export const headingOf = (line: string) => HEADING.exec(line)?.[1];

/** A page as readers show it: `bodyOf` without the sections its layout freezes (`layoutOf`); the file keeps them. */
export function shownBody(text: string) {
  const page = parsePage(text)?.meta.page;
  const frozen =
    typeof page === "string" && page !== ""
      ? frozenTitles(page)
      : new Set<string>();
  let skip = false;
  return bodyOf(text)
    .split("\n")
    .filter((line) => {
      const heading = headingOf(line);
      skip = heading === undefined ? skip : frozen.has(heading);
      return !skip;
    })
    .join("\n")
    .trim();
}

/**
 * The observations cited by lines of a frozen section and by no line of a live one, on any page: they show only
 * through that section, so readers hide them with it (`isCitedOnlyByFrozen`, memory-files.ts). An observation no page line cites is not one.
 */
export function frozenOnlyOf(pages: Parsed[]) {
  const live = new Set<string>();
  const frozen = new Set<string>();
  for (const { meta, raw } of pages) {
    const held = layoutOf(meta.page).frozen;
    for (const { key } of SECTIONS) {
      for (const line of raw[key]) {
        for (const id of readLine(key, line).cites) {
          (held.includes(key) ? frozen : live).add(id);
        }
      }
    }
  }
  return new Set([...frozen].filter((id) => !live.has(id)));
}
