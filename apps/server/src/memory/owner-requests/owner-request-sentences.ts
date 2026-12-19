import { SourceName } from "../../core/source-name";
import type { Unit } from "../../records/unit";
import type { Unresolved } from "../../records/unresolved";
import {
  readTurnClip,
  readVoiceNames,
} from "../../sources/voice-server/voice-server-speakers";
import { parseTurnRef } from "../../sources/voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import { isCut, isGone } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { holdsName, nameKey } from "../identity/unit-names";
import { offerEndOf } from "../matters/matters";
import { plain } from "../pages/doubts";
import type { People } from "../people/read-people";
import { parseRef } from "../refs/refs";
import type { SourceLine } from "../units/quote-check";
import { locate } from "../units/quote-check";
import { readUnitsFor } from "../units/read-units";
import { kindOf, sourceOf } from "../units/sources";
import { unitLines } from "../units/unit-lines";
import { readEach, spokenLines } from "../units/unit-words";
import { isFrozen } from "../units/units";
import type { Quote } from "./owner-request-quotes";
import type { RequestForOwner, Said } from "./requests-for-owner";
import {
  isVoiceTurnDeleted,
  shownClipBeforeOf,
  voiceDeletionScopeOf,
} from "./voice-owner-requests";

// What a name check shows of its sentence: the line of the unit that holds the name, verbatim, with who said it, to
// whom, when; for a spoken one, its clip and the voice server's word timings. One unit read per
// card, read when the inbox is, kept while its unit's hash is the same, so a new read of the inbox reads only the names
// that are new or whose unit changed. A unit that cannot be read leaves the card with the observation's quote.

/** What a name check carries of its sentence. */
export interface NameContext {
  clips: RequestForOwner["clips"];
  said: Said;
}

/** A name check to read: its key, the names as written, and the kept line it shows (the newest holding the name). */
export interface WantedName {
  key: string;
  line: { id: string; quote: string; unit: string };
  names: string[];
}

/** The last read, by observation id: kept while the unit's hash (the unit as it was) is the same. */
let kept = new Map<string, { context: NameContext; hash: string }>();

/** The owner is "You"; anyone else is their name as the people know it. */
export const byOf = (
  people: Pick<People, "nameOf">,
  speaker: string,
  speakerName?: string
) => (speaker === OWNER ? "You" : (speakerName ?? people.nameOf(speaker)));

const saidOf = (
  l: SourceLine,
  channel: SourceName,
  to: string | null,
  people: Pick<People, "nameOf">
): Said => ({
  at: l.at,
  by: byOf(people, l.speaker, l.speakerName),
  channel,
  text: l.text,
  to,
});

/** The contexts of `wanted`, by name key, from their units as read (`held`); a name whose unit was not read has none. */
export async function readNameContexts(
  wanted: WantedName[],
  people: People,
  held: readonly Unit[]
): Promise<Map<string, NameContext>> {
  const units = new Map(held.map((u) => [u.id, u]));
  const next = new Map<string, { context: NameContext; hash: string }>();
  const read = await readEach(
    wanted.map((w) => w.key),
    async (key) => {
      const w = wanted.find((x) => x.key === key) as WantedName;
      const unit = units.get(w.line.unit);
      const cached = kept.get(w.line.id);
      if (!unit || isFrozen(unit)) {
        return null;
      }
      if (cached?.hash === unit.hash) {
        next.set(w.line.id, cached);
        return cached.context;
      }
      try {
        const lines =
          kindOf(unit.source) === "voice"
            ? ((await spokenLines([unit], people.resolve, people.truth)).get(
                unit.id
              ) ?? [])
            : ((await unitLines(unit, people))?.lines ?? []);
        // The observation's own sentence first; a quote too short or reworded falls back to the first line holding the name.
        const at =
          locate(
            w.line.quote,
            lines.map((l) => l.text)
          )?.line ?? lines.findIndex((l) => holdsName(l.text, w.names));
        const found = lines[at];
        if (!found) {
          return null;
        }
        const to = unit.title === unit.key ? null : unit.title;
        // A turn he deleted or cut words in keeps no clip: the voice server's clip would play its words as they were.
        const turn = parseTurnRef(found.ref);
        const d = deletionsNow();
        const rawClip =
          turn &&
          !isGone(found.ref, d) &&
          !isCut(found.ref, d) &&
          (await readTurnClip(turn.jobId, turn.turnIndex).catch(() => null));
        const clipScope = rawClip ? voiceDeletionScopeOf(d) : undefined;
        const clipHidden = Boolean(
          rawClip &&
          isVoiceTurnDeleted(
            {
              at: rawClip.at,
              conversationId: rawClip.conversationId ?? unit.key,
              jobId: rawClip.jobId ?? turn.jobId,
              turnIndex: rawClip.turnIndex ?? turn.turnIndex,
            },
            d,
            clipScope
          )
        );
        let beforeNames: Record<string, string> | undefined;
        if (
          rawClip &&
          !clipHidden &&
          rawClip.before?.personId !== null &&
          rawClip.before?.personId !== undefined &&
          rawClip.before.personId !== ""
        ) {
          beforeNames = await readVoiceNames([rawClip.before.personId]).catch(
            () => ({})
          );
        }
        const clip: RequestForOwner["clips"][number] | null =
          rawClip && !clipHidden
            ? (() => {
                const before = shownClipBeforeOf(
                  rawClip.before,
                  d,
                  people,
                  beforeNames,
                  rawClip.conversationId ?? unit.key,
                  clipScope
                );
                const out: RequestForOwner["clips"][number] = {
                  at: rawClip.at,
                  audio: rawClip.audio,
                  text: rawClip.text,
                  until: rawClip.until,
                  words: rawClip.words,
                };
                if (before !== undefined) {
                  out.before = before;
                }
                return out;
              })()
            : null;
        const show = (l: SourceLine) => saidOf(l, unit.source, to, people);
        const context = {
          clips: clip ? [clip] : [],
          said: show(found),
        };
        next.set(w.line.id, { context, hash: unit.hash });
        return context;
      } catch {
        // The voice server or an archive not answering: the card keeps the observation's quote, and the next read tries again.
        return null;
      }
    }
  );
  kept = next;
  return new Map(
    [...read].flatMap(([key, context]) => (context ? [[key, context]] : []))
  );
}

/** A kept line as it was said: its quote, who, in which chat or thread (`titles`), on which channel, on its day. */
export const saidOfLine = (
  l: SaidLine,
  people: Pick<People, "nameOf">,
  titles: ReadonlyMap<string, string>
): Said => ({
  at: l.date,
  by: byOf(people, l.speaker),
  channel: l.source.channel,
  text: l.quote,
  to: titles.get(l.unit) ?? null,
});

/** Words of a kept line as a card quotes them: who said them, on which source, on which day, linked to its unit. Pure. */
export const lineQuoteOf = (
  text: string,
  people: Pick<People, "nameOf">,
  line: SaidLine
): Quote => ({
  ref: line.unit,
  text,
  where: `${byOf(people, line.speaker)}, ${sourceOf(line.source.channel).label}, ${plain(line.date)}`,
});

/**
 * The words a step stands on as its card quotes them: with its kept line, who said it, on which source, on which day
 * ("Nora, WhatsApp, 7 Sep") and the line's unit; else a message's source (its ref's, else the step's `channel`) and day
 * ("Mail, 7 Dec"), or the day alone, and the step's own ref; a message step names its sender first (`by`: "Kit, WhatsApp,
 * 7 Dec"). Pure.
 */
export function stepQuoteOf(
  step: {
    /** A message step's sender, as its matter keeps it (`RawRef.by`). */
    by?: string;
    channel?: string;
    day: string;
    /** Whether a matter holds the step (`Quote.isHeld`). */
    isHeld: boolean;
    quote: string;
    ref: string;
  },
  people: Pick<People, "nameOf">,
  line?: SaidLine
): Quote {
  if (line) {
    return lineQuoteOf(step.quote, people, line);
  }
  const ref = parseRef(step.ref);
  const source =
    "error" in ref || ref.kind !== "message"
      ? SourceName.safeParse(step.channel).data
      : ref.source;
  return {
    isHeld: step.isHeld,
    ref: step.ref,
    text: step.quote,
    where: [
      step.by && byOf(people, step.by),
      source && sourceOf(source).label,
      plain(step.day),
    ]
      .filter(Boolean)
      .join(", "),
  };
}

/** Words with no line of ours behind them (a step that is an episode's or a to-do item's): their day, nobody known. */
export const saidOfQuote = (text: string, at: string | null): Said => ({
  at,
  by: null,
  channel: null,
  text,
  to: null,
});

/** The days a name Life cannot place must be seen on, without an exchange, to be asked (his word of 20 Nov 2026, life#724). */
export const NAME_ASKED_AFTER_DAYS = 3;

/** A description, not a name: every way it was written starts with a lowercase letter ("sister", "la femme des bois"); a sender's own name (a lowercase handle) never is one. */
const isDescription = (names: readonly string[]) =>
  names.every((n) => LOWERCASE_FIRST.test(n.trim()));
const LOWERCASE_FIRST = /^\p{Ll}/u;

export type NameRow = Pick<
  Unresolved,
  "date" | "nameAsWritten" | "observation" | "unit" | "via"
>;

/**
 * The names Life cannot place that are asked, one group per name (`nameKey`): the names as written, the kept lines that
 * hold them and the one the card shows: the newest whose quote holds the name, else the newest. A name is asked only
 * while the person matters (his word of 20 Nov 2026, life#724): it was seen on `NAME_ASKED_AFTER_DAYS` days or more (any
 * row), or he exchanged with them (they spoke in a unit holding his words too: `hisUnitsOf`, asked once for the names
 * still in doubt); never a description unless its sender wrote it (this rule decides: the extraction prompt only keeps new rows clean).
 * His "I don't care" on a name's question is a dismissed check (`owner-request-dismissed`, `requestsForOwnerOf`). A card needs a row with an observation; a name not asked stays as
 * written, and is asked again when it returns.
 */
export function nameGroupsOf<L extends NameLine>(c: {
  /** Which of `units` hold his own words (he wrote or spoke there). */
  hisUnitsOf: (units: readonly string[]) => ReadonlySet<string>;
  kept: ReadonlySet<string>;
  lines: readonly L[];
  /** Who a name is. */
  people: Pick<People, "resolve">;
  unresolved: readonly NameRow[];
}) {
  const keyOf = (r: NameRow) => nameKey(r.nameAsWritten) || r.nameAsWritten;
  const placed = c.unresolved.filter((r) => !c.people.resolve(r.nameAsWritten));
  const rowsBy = Map.groupBy(placed, keyOf);
  const open = [
    ...Map.groupBy(
      placed.filter((r) => r.observation),
      keyOf
    ),
  ].flatMap(([key, rows]) => {
    const names = [...new Set(rows.map((r) => r.nameAsWritten))];
    const all = rowsBy.get(key) ?? rows;
    const isMentionOnly = all.every((r) => r.via !== "speaker");
    return isMentionOnly && isDescription(names)
      ? []
      : [
          {
            all,
            isSeenOften:
              new Set(all.map((r) => r.date)).size >= NAME_ASKED_AFTER_DAYS,
            key,
            names,
            rows,
          },
        ];
  });
  const spokeIn = (g: (typeof open)[number]) =>
    g.all.flatMap((r) => (r.via === "speaker" ? [r.unit] : []));
  const his = c.hisUnitsOf([
    ...new Set(open.filter((g) => !g.isSeenOften).flatMap(spokeIn)),
  ]);
  const ids = new Set(open.flatMap((g) => g.rows.map((r) => r.observation)));
  const byId = new Map(
    c.lines.filter((l) => ids.has(l.id)).map((l) => [l.id, l])
  );
  return open
    .filter((g) => g.isSeenOften || spokeIn(g).some((u) => his.has(u)))
    .map(({ key, names, rows }) => {
      const lines = [...new Set(rows.map((r) => r.observation))].flatMap(
        (id) => {
          const l = id ? byId.get(id) : undefined;
          return l && c.kept.has(l.id) ? [l] : [];
        }
      );
      const holding = lines.filter((l) => holdsName(l.quote, names));
      const shown = holding.length > 0 ? holding : lines;
      return {
        key,
        last:
          shown.length > 0
            ? shown.reduce((m, l) => (l.date > m.date ? l : m))
            : undefined,
        lines,
        names,
      };
    });
}

/** The line a card's sentence comes from, as the checks hold it. */
type SaidLine = Pick<SourceLine, "speaker"> & {
  date: string;
  quote: string;
  source: { channel: SourceName };
  unit: string;
};
type NameLine = SaidLine & { id: string };

/**
 * What the cards that show a sentence need read: each name's context, and the titles (chat or thread) of the units the
 * lines come from: a name's, the inferred people's evidence, and `steps`, the new matters' first steps;
 * where each was said is read from the same units, so a card's quote links only a unit read here.
 */
export async function readSentences(c: {
  lines: readonly NameLine[];
  names: ReturnType<typeof nameGroupsOf>;
  people: People;
  steps: ReadonlySet<string>;
}) {
  const wanted = c.names.flatMap(({ key, last, names }) =>
    last ? [{ key, line: last, names }] : []
  );
  const said = c.lines.filter((o) => c.steps.has(o.id)).map((o) => o.unit);
  const units = readUnitsFor([
    ...c.people.inferred.flatMap((p) => p.evidence.map((e) => e.unit)),
    ...wanted.map((w) => w.line.unit),
    ...said,
  ]);
  const nameContexts = await readNameContexts(wanted, c.people, units);
  return {
    nameContexts,
    titles: new Map(
      units.flatMap((u) => (u.title === u.key ? [] : [[u.id, u.title]]))
    ),
    /** Where each unit read was said: what a card's quote links (`RequestInputs.where`). */
    where: new Map(
      units.map((u) => [
        u.id,
        {
          at: u.date,
          channel: sourceOf(u.source).label,
          isHeard: sourceOf(u.source).kind === "voice",
        },
      ])
    ),
  };
}

/** The steps a card shows the sentence of: the new matters' first steps; an old matter's are never read. */
export const shownStepsOf = (c: {
  today: string;
  matters: readonly { steps: readonly { day: string; ref: string }[] }[];
}) =>
  new Set(
    c.matters.flatMap((m) => {
      const end = offerEndOf(m);
      return end && c.today <= end && m.steps[0] ? [m.steps[0].ref] : [];
    })
  );
