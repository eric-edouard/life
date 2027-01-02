import { newestDays, within } from "../../core/lists";
import { readOwnerName } from "../../models/prompt-parts";
import type { People } from "../people/read-people";
import { namedLike, nearNames } from "../people/who";
import type { ReadPart, ReadPartRef } from "../refs/read-part";
import { nextReads, PART_CHARS, READ_PARTS } from "../refs/read-part";
import { section } from "../search/index-rows";

/** One thing of a person's timeline: its day, which list it shows in, and its line. */
export interface Dated {
  day: string;
  kind: "conversation" | "episode" | "month" | "observation";
  line: string;
}

/**
 * A part an add-on supplies (`personal/`), offered by the host only while that add-on is on. `build` runs before the
 * index opens (it may throw: said, never read as empty) and returns the part's lines; `about`, when there is one, is
 * what `now` says of it in its next reads.
 */
export interface PersonalPart {
  about?: string;
  build: (ref: string) => (o: PartInputs) => string[];
}
export type PersonalParts = Partial<Record<ReadPart, PersonalPart>>;

/** What `now` says of the parts an add-on supplies: those with something to say, in their order. */
export const offersOf = (personal: PersonalParts) =>
  Object.entries(personal).flatMap(([part, x]) => {
    const found = READ_PARTS.find((p) => p === part);
    return found !== undefined && typeof x.about === "string" && x.about !== ""
      ? [{ about: x.about, part: found }]
      : [];
  });

/** What `partLines` is made from: the lines each part holds, and the dated entries it pages. */
export interface PartInputs {
  before?: string;
  /** The lines of `page`, when it is asked for. */
  fixed: string[];
  heard: { name: string }[];
  held: (o?: { sourcesOnly?: boolean; span?: string }) => string[];
  /** The years a unit of theirs is held in. */
  heldYears: string[];
  /** What `now` offers of the parts an add-on supplies. */
  offers: { about: string; part: ReadPart }[];
  part: ReadPart;
  /** The lines of the part asked for, when an add-on supplies it. */
  personal?: (o: PartInputs) => string[];
  ref?: string;
  span?: string;
  timeline: Dated[];
  /** `namedTimeline`, only where the evidence is built. */
  named?: Dated[];
}

/** A next read of this person: `read-part.ts` writes it. */
export const readOf =
  (o: PartInputs) => (r: Omit<ReadPartRef, "subject">, what: string) => ({
    ref: { ...r, subject: o.ref ?? "" },
    what,
  });
export type Read = ReturnType<ReturnType<typeof readOf>>;
export const ending = (reads: Read[]) => ["", ...nextReads(reads)];
const EVIDENCE =
  "their observations, episodes and recorded conversations, newest first";
export const evidenceRead = (o: PartInputs, span?: string): Read =>
  readOf(o)({ part: "evidence", span }, EVIDENCE);

/** The entries a part shows: newest first by whole days, as many as fit with its fixed lines (at least a day). */
export function paged(o: PartInputs, items: Dated[], fixed: string[]) {
  const sorted = items.toSorted((a, b) => b.day.localeCompare(a.day));
  const { before } = o;
  const left =
    typeof before === "string" && before !== ""
      ? sorted.filter((t) => t.day < before)
      : sorted;
  const room = PART_CHARS - fixed.join("\n").length;
  const fit = within(left, room, (t) => t.line.length + 1).length;
  return newestDays(sorted, (t) => t.day, Math.max(1, fit), o.before);
}

/** `heard`: the voice server's speakers a name on no page nor directory entry was found among. */
const recordedTitle = (heard: { name: string }[]) =>
  `Recorded conversations${heard.length > 0 ? ` with the voice server's speakers named ${[...new Set(heard.map((s) => s.name))].join(", ")}` : ""} (\`fetch <id>\`):`;

export const orNone = (lines: string[]) =>
  lines.length > 0 ? lines : ["(none)"];

/** The observations, episodes and recorded conversations of a span, and the older call (a ref, or for someone only heard the `before` call). */
export function evidenceLines(o: PartInputs) {
  const { next, taken } = paged(
    o,
    [...o.timeline, ...(o.named ?? [])]
      .filter(
        (t) =>
          typeof o.span !== "string" ||
          o.span === "" ||
          t.day.startsWith(o.span)
      )
      .toSorted((a, b) => b.day.localeCompare(a.day)),
    []
  );
  const lines = (kind: Dated["kind"]) =>
    taken.filter((t) => t.kind === kind).map((t) => t.line);
  const heading = `Evidence${typeof o.span === "string" && o.span !== "" ? ` in ${o.span}` : ""}${typeof o.before === "string" && o.before !== "" ? `, before ${o.before}` : ""}:`;
  const older =
    typeof o.ref === "string" && o.ref !== ""
      ? nextReads([
          readOf(o)(
            { before: next, part: "evidence", span: o.span },
            "older evidence"
          ),
        ])
      : [`Older: the same call with \`before\` ${next}.`];
  return {
    body: [
      heading,
      "Observations:",
      ...orNone(lines("observation")),
      ...section("Episodes with them:", lines("episode")),
      ...section(recordedTitle(o.heard), lines("conversation")),
    ],
    next,
    older:
      typeof next === "string" && next !== "" ? older : ["(nothing older)"],
  };
}

/** The reads `now` offers: who they are (the page), the parts an add-on supplies, and the evidence; `knows` is made of them. */
export const nowReads = (o: PartInputs) => [
  readOf(o)(
    { part: "page" },
    `who they are to ${readOwnerName()}, as Life's page says`
  ),
  ...o.offers.map((r) => readOf(o)({ part: r.part }, r.about)),
  evidenceRead(o),
];

/**
 * One prose part of a person's read, from what was gathered. `fixed` holds the lines of `page`; `timeline` the dated
 * entries of `evidence` (and of the parts an add-on supplies); `held`, what Life holds by month or year. A part's
 * dated entries stop at about `PART_CHARS` with its fixed lines, a day never cut (`before`, a day, exclusive, pages
 * back); each part ends with its next reads.
 */
export function partLines(o: PartInputs) {
  if (o.part === "evidence") {
    const { body, older } = evidenceLines(o);
    return [...body, "", ...older];
  }
  if (o.part === "page") {
    return [
      ...(o.fixed.length > 0 ? o.fixed : ["(no page yet)"]),
      ...ending([evidenceRead(o)]),
    ];
  }
  return o.personal?.(o) ?? [];
}

/** Someone only heard, as data: who they were heard as, their evidence and what Life holds, paged back with `before`. */
export function heardEvidence(o: PartInputs) {
  const { body, next } = evidenceLines(o);
  return {
    evidence: [...body, "", ...o.held()],
    heard: [...new Set(o.heard.map((h) => h.name))].map((n) => ({ name: n })),
    ...(typeof next === "string" && next !== "" ? { nextBefore: next } : {}),
  };
}

/**
 * A name no one goes by, as data: the name, and who it is near (`nearNames`; the voice server's speakers too, but one already on
 * the list is that person): a party where Life has a ref, else the name as heard.
 */
export function noOne(
  name: string,
  people: { aliases: string[]; id: string; name: string }[],
  heard: { name: string }[],
  partyOf: People["partyOf"]
) {
  const near = nearNames(name, [
    ...people.map((p) => ({ ...p, isHeard: false })),
    ...heard
      .filter((s) => namedLike(s.name, people).length === 0)
      .map((s) => ({ aliases: [], id: s.name, isHeard: true, name: s.name })),
  ]);
  return {
    near: near.map((p) =>
      p.isHeard ? { name: p.name } : partyOf(`person:${p.id}`)
    ),
    noOne: name,
  };
}
