import { DAY, daysBefore, iso, MIN } from "../../core/clock";
import { digest } from "../../core/hash";
import { settings } from "../../core/settings";
import type { Episode } from "../../records/episode";
import type {
  ModelAnalysisResult,
  VoiceGroupConsensus,
} from "../../records/model-analysis-result";
import { NamedVoice } from "../../records/model-analysis-result";
import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import {
  readJobMonths,
  readVoiceNames,
  voiceKey,
} from "../../voice-server/voice-server-speakers";
import { readCorrections } from "../corrections/corrections";
import { episodesNow } from "../corrections/status-folds";
import { OWNER } from "../identity/read-truth";
import { readEpisodeLinesForWindow } from "../index/memory-reads";
import { READ_REPLIES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { episodeSpanOf, readEpisodeUnits } from "../units/episode-span";
import { voiceUnitId } from "../units/unit-ids";
import { UNKNOWN } from "../units/units";
import {
  unnamedTurnKey,
  voiceOfKey,
  voiceTokensOf,
} from "../units/voice-units";
import type { People } from "./read-people";
import { readRepliesOfMonths, readRepliesOfRead } from "./read-replies";
import { voicePersonOf } from "./who";

// The voice guesses (docs/glossary.md, "voice guess"): what the voice naming stored (`memory/people/voice-naming.ts`), read as
// a guess for each turn nobody named. A guess is only ever shown: a sure one as "named by Life" (`life-named-turns.ts`),
// else as "probably X" when the words of a conversation are
// opened (`fetch`, behind his `voiceGuessesShown` setting), and as a voice card's question, "Is this X?", when the voice server's
// suggestion does not contradict it (`withVoiceGuesses`, `voiceSuggestionOf`). Nothing here names a turn: it never sets a speaker, reaches
// the voice server, makes or folds a person or touches a line any step reads, and these files never import `forward` or the
// corrections (`scripts/gates/imports.test.ts` checks).

/** Non-person voice classifications: never treated as a person candidate or shown as "(probably ...)". */
export const NON_PERSON = new Set(["unknown", "media", "stranger"]);

/** A guess for one voice of one part, as stored. `keys` are the `unnamedTurnKey`s of its turns in the part. */
export interface VoiceGuess {
  at: string;
  confidence: "sure" | "likely" | "weak";
  keys: string[];
  /** An offered person ref, `me`, `media`, `stranger`, or `unknown`. */
  person: string;
  /** The prompt version that made it (`madeBy.prompt`). */
  prompt: string;
  /** The voice: its recording and label (`voiceOfKey`). */
  voice: string;
  /** Why it was guessed, code's words (`whyOf`); absent on guesses made before it. */
  why?: string;
}

/**
 * The guesses a stored line holds that still check against its own keys: an entry is dropped when a line it cites is
 * absent or is not a turn of its voice, as `voiceTokensOf` numbers the voices of the keys no one had named.
 */
export function voiceGuessesOf(line: ModelAnalysisResult): VoiceGuess[] {
  if (line.read !== "voice_naming") {
    return [];
  }
  const unnamed = line.messages.map((k) => (k.includes(" voice:") ? k : ""));
  const tokens = voiceTokensOf(unnamed.filter(Boolean));
  const tokenOf = (n: number) => {
    const key = unnamed[n];
    return typeof key === "string" && key !== ""
      ? tokens.get(voiceOfKey(key))
      : undefined;
  };
  return line.reply.voices.flatMap((v) => {
    const e = NamedVoice.safeParse(v).data;
    if (!e) {
      return [];
    }
    const keys = [...new Set(unnamed.filter((_, n) => tokenOf(n) === e.voice))];
    return keys.length > 0 && e.lines.every((n) => tokenOf(n) === e.voice)
      ? [
          {
            at: line.at,
            confidence: e.confidence,
            keys,
            person: e.person,
            prompt: line.madeBy.prompt,
            voice: voiceOfKey(keys[0] ?? ""),
            ...(typeof e.why === "string" && e.why !== ""
              ? { why: e.why }
              : {}),
          },
        ]
      : [];
  });
}

/**
 * The newest guess of each unnamed turn key in `lines`, of any version of the voice naming's prompt: a guess an older
 * prompt made stays one until a newer line replaces it (a prompt's bump re-asks only the night's window).
 */
function newestGuessesOf(lines: readonly ModelAnalysisResult[]) {
  const now = new Map<string, VoiceGuess>();
  for (const g of lines.flatMap(voiceGuessesOf)) {
    for (const key of g.keys) {
      if ((now.get(key)?.at ?? "") <= g.at) {
        now.set(key, g);
      }
    }
  }
  return now;
}

/** Each month file's newest guesses, by its lines as `readAppended` keeps them: worked out again only when the file grew. */
const guessesOfFile = new WeakMap<
  readonly ModelAnalysisResult[],
  { count: number; map: Map<string, VoiceGuess> }
>();

/** The newest stored guess of each unnamed turn key in these month files, a file's worked out again only when it grew. */
function newestOfFiles(files: readonly (readonly ModelAnalysisResult[])[]) {
  const now = new Map<string, VoiceGuess>();
  for (const lines of files) {
    const cached = guessesOfFile.get(lines);
    const held =
      cached && cached.count === lines.length
        ? cached.map
        : newestGuessesOf(lines);
    if (!cached || cached.count !== lines.length) {
      guessesOfFile.set(lines, { count: lines.length, map: held });
    }
    for (const [key, g] of held) {
      if ((now.get(key)?.at ?? "") <= g.at) {
        now.set(key, g);
      }
    }
  }
  return now;
}

/** Drop newest guesses whose person is not known today (`me` and `NON_PERSON` aside) and canonicalize folded person refs. */
function filterKnownGuesses(
  now: Map<string, VoiceGuess>,
  people: Pick<People, "names" | "refOf">
) {
  for (const [key, g] of now) {
    if (g.person === "me" || NON_PERSON.has(g.person)) {
      continue;
    }
    const canonical = people.refOf(g.person);
    if (!people.names.has(canonical)) {
      now.delete(key);
    } else if (canonical !== g.person) {
      now.set(key, { ...g, person: canonical });
    }
  }
  return now;
}

/** UTC `YYYY-MM` months covering `instants`, plus a 2-day prior buffer for conversations crossing a UTC month boundary. */
export function monthsWithBufferOf(instants: readonly string[]) {
  const months = new Set<string>();
  for (const at of instants) {
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) {
      continue;
    }
    months.add(iso(ms).slice(0, 7));
    months.add(iso(ms - 2 * DAY).slice(0, 7));
  }
  return [...months].sort();
}

/** Add the preceding UTC month to each `YYYY-MM` entry (for replies filed under a conversation's prior-month `firstAt`). */
export function withPriorMonths(months: readonly string[]) {
  const all = new Set<string>();
  for (const m of months) {
    all.add(m);
    const ms = Date.parse(`${m}-01T00:00:00Z`);
    if (!Number.isNaN(ms)) {
      all.add(iso(ms - DAY).slice(0, 7));
    }
  }
  return [...all].sort();
}

/**
 * The newest stored guess of each unnamed turn key (`unnamedTurnKey`) from the month files of `months` (`YYYY-MM`),
 * across all prompt versions. Retains `me`, `NON_PERSON` (`unknown`, `media`, `stranger`), and people known today.
 */
export function readVoiceGuessesOfMonths(
  months: readonly string[],
  people: Pick<People, "names" | "refOf">,
  where = READ_REPLIES
) {
  return filterKnownGuesses(
    newestOfFiles(readRepliesOfMonths(months, "voice_naming", where)),
    people
  );
}

/**
 * The newest stored guess of each unnamed turn key (`unnamedTurnKey`), from the lines of any version of the voice
 * naming's prompt. The newest guess of a key whose person is not known today (`me` and `NON_PERSON` aside) leaves the key with none. A key is a turn's only while the turn
 * is still unnamed: a turn named since (his answer, the voice server's match, a relabel) has another key and is never looked up.
 */
export function voiceGuessesNow(
  people: Pick<People, "names" | "refOf">,
  where = READ_REPLIES
) {
  return filterKnownGuesses(
    newestOfFiles(readRepliesOfRead("voice_naming", where)),
    people
  );
}

/**
 * Who a turn is shown as when the words of a conversation are opened: its speaker, and "probably X" after it when it is a
 * turn nobody named (no author, speaker `unknown:`) and a sure or likely person guess holds for its key now. Display only.
 */
const shownSpeaker = (
  line: { from?: string; ref: string; speaker: string; voice?: string },
  guesses: Map<string, VoiceGuess>,
  people: Pick<People, "nameOf">
) => {
  const g =
    line.speaker.startsWith(UNKNOWN) &&
    (typeof line.from !== "string" || line.from === "")
      ? guesses.get(unnamedTurnKey(line.ref, line.voice ?? "speaker"))
      : undefined;
  return g && !NON_PERSON.has(g.person) && g.confidence !== "weak"
    ? `${line.speaker} (probably ${g.person === "me" ? "me" : people.nameOf(g.person)})`
    : line.speaker;
};

/** The lines `fetch` shows of recorded turns: with his `voiceGuessesShown` setting on, an unnamed speaker followed by "probably X". Off: the lines as they are. Month-scoped when turn refs carry timestamps. */
export function withGuessesShown<
  L extends {
    from?: string;
    noOne?: boolean;
    ref: string;
    speaker: string;
    voice?: string;
  },
>(
  lines: L[],
  people: Pick<People, "names" | "nameOf" | "refOf">,
  where = READ_REPLIES
) {
  if (!settings().voiceGuessesShown || lines.length === 0) {
    return lines;
  }
  const ats = lines.flatMap((l) => {
    const [, at] = l.ref.split("@");
    return typeof at === "string" && at !== "" ? [at] : [];
  });
  const guesses =
    ats.length > 0
      ? readVoiceGuessesOfMonths(monthsWithBufferOf(ats), people, where)
      : voiceGuessesNow(people, where);
  return lines.map((l) => ({
    ...l,
    speaker: l.noOne === true ? l.speaker : shownSpeaker(l, guesses, people),
  }));
}

/** A queue item as a voice card reads it (`withVoiceGuesses`). */
export type GuessedQueueItem = NamingQueueItem & {
  consensus?: VoiceGroupConsensus;
  guessed?: readonly string[];
  names?: Readonly<Record<string, string>>;
  /** Why each of `guessed` was guessed, by person ref, when the guess holds one. */
  whys?: Readonly<Record<string, string>>;
};

/** A guess's person ref as Life names it (`me` becomes `OWNER`). */
const guessRefOf = (person: string) => (person === "me" ? OWNER : person);

/** A guess a voice card reads as a person: sure or likely, naming someone (including `me`, never `NON_PERSON`). */
const isNamedGuess = (g: Pick<VoiceGuess, "confidence" | "person">) =>
  g.confidence !== "weak" && !NON_PERSON.has(g.person);

interface ClaimEntry {
  conversations: Set<string>;
  hasSure: boolean;
  kind: "person" | "media" | "stranger";
  voices: Set<string>;
}

function collectVoiceClaims(
  guesses: Iterable<Pick<VoiceGuess, "confidence" | "person" | "voice">>,
  voices: readonly (
    | { conversationId: string; jobId: string; speakerLabel: string }
    | { conversationId: string; voice: string }
  )[]
) {
  const byVoice = Map.groupBy(
    [...guesses].filter(
      (g) => g.confidence !== "weak" && g.person !== "unknown"
    ),
    (g) => g.voice
  );
  const claims = new Map<string, ClaimEntry>();
  for (const v of voices) {
    const key = "voice" in v ? v.voice : voiceKey(v.jobId, v.speakerLabel);
    for (const g of byVoice.get(key) ?? []) {
      const kind =
        g.person === "media" || g.person === "stranger" ? g.person : "person";
      const id = kind === "person" ? guessRefOf(g.person) : kind;
      const entry = claims.get(id) ?? {
        conversations: new Set<string>(),
        hasSure: false,
        kind,
        voices: new Set<string>(),
      };
      entry.voices.add(key);
      entry.conversations.add(v.conversationId);
      if (g.confidence === "sure") {
        entry.hasSure = true;
      }
      claims.set(id, entry);
    }
  }
  return claims;
}

function consensusFromClaim(
  id: string,
  entry: ClaimEntry,
  allowPromote: boolean,
  soundRef?: string | null
): VoiceGroupConsensus {
  const confidence =
    entry.hasSure || (allowPromote && entry.conversations.size >= 2)
      ? ("sure" as const)
      : ("likely" as const);
  if (entry.kind === "media" || entry.kind === "stranger") {
    return typeof soundRef === "string" && soundRef !== ""
      ? { kind: "conflict" }
      : { confidence, kind: entry.kind };
  }
  return typeof soundRef === "string" && soundRef !== "" && soundRef !== id
    ? { kind: "conflict" }
    : { confidence, kind: "person", person: id };
}

/**
 * Unified cross-conversation consensus for a voice group: takes stored guesses, the group's voices
 * (`{ conversationId, jobId, speakerLabel }[]`), and an optional resolved acoustic `soundRef`.
 * Promotes a group to `sure` when guessed as the same person (or same `media`/`stranger`) across >= 2 distinct
 * `conversationId`s with zero disagreement and zero contradicting `soundRef`. Disagreement uses a clear-winner rule
 * (unique `sure` candidate or >= 2x voice count over runner-up) without promoting to `sure`; otherwise `conflict`.
 */
export function voiceGroupConsensusOf(
  guesses: Iterable<Pick<VoiceGuess, "confidence" | "person" | "voice">>,
  voices: readonly (
    | { conversationId: string; jobId: string; speakerLabel: string }
    | { conversationId: string; voice: string }
  )[],
  soundRef?: string | null
): VoiceGroupConsensus {
  const claims = collectVoiceClaims(guesses, voices);
  if (claims.size === 0) {
    return { kind: "none" };
  }
  if (claims.size === 1) {
    const [sole] = claims.entries();
    return sole
      ? consensusFromClaim(sole[0], sole[1], true, soundRef)
      : { kind: "none" };
  }
  const ranked = [...claims.entries()].toSorted(
    (a, b) =>
      Number(b[1].hasSure) - Number(a[1].hasSure) ||
      b[1].voices.size - a[1].voices.size ||
      a[0].localeCompare(b[0])
  );
  const [top, runner] = ranked;
  const clearWinner =
    top &&
    runner &&
    ((top[1].hasSure && !runner[1].hasSure) ||
      top[1].voices.size >= runner[1].voices.size * 2);
  return clearWinner === true
    ? consensusFromClaim(top[0], top[1], false, soundRef)
    : { kind: "conflict" };
}

const hasWantedVoice = (
  line: ModelAnalysisResult,
  wantedVoices: ReadonlySet<string>
): boolean =>
  line.messages.some(
    (k) => k.includes(" voice:") && wantedVoices.has(voiceOfKey(k))
  );

const foldVoiceLine = (
  line: ModelAnalysisResult,
  wantedVoices: ReadonlySet<string>,
  byTurn: Map<string, VoiceGuess>
): void => {
  for (const g of voiceGuessesOf(line)) {
    if (wantedVoices.has(g.voice)) {
      for (const key of g.keys) {
        if ((byTurn.get(key)?.at ?? "") <= g.at) {
          byTurn.set(key, g);
        }
      }
    }
  }
};

/** Deduplicates keeping each value's last occurrence so `Object.fromEntries` preserves original sequence precedence. */
const dedupeLast = <T>(values: Iterable<T>): T[] => {
  const kept = new Set<T>();
  for (const v of values) {
    if (kept.has(v)) {
      kept.delete(v);
    }
    kept.add(v);
  }
  return [...kept];
};

/** Newest surviving unique guesses for `wantedVoices` only, avoiding full-month turn-key maps on queue reads. */
const newestGuessesForVoices = (
  files: readonly (readonly ModelAnalysisResult[])[],
  wantedVoices: ReadonlySet<string>
): VoiceGuess[] => {
  if (wantedVoices.size === 0) {
    return [];
  }
  const byTurn = new Map<string, VoiceGuess>();
  for (const lines of files) {
    for (const line of lines) {
      if (hasWantedVoice(line, wantedVoices)) {
        foldVoiceLine(line, wantedVoices, byTurn);
      }
    }
  }
  return dedupeLast(byTurn.values());
};

/**
 * Each queue item as a voice card reads it: with who the voice naming guessed its voices are (`consensus`, `guessed`, with why: `whys`, for
 * `voiceSuggestionOf`: `voiceGroupConsensusOf` over the newest guess of each of its turns, as stored) and the name the voice server gives each
 * of its person ids (`names`, `readVoiceNames`). Reads only the month files its voices' recordings can be filed under
 * (`readJobMonths`, with prior-month boundary buffer); throws when one cannot be read.
 */
const canonicalizeGuesses = (
  rawGuesses: readonly VoiceGuess[],
  people?: Pick<People, "names" | "refOf">
): VoiceGuess[] =>
  rawGuesses.flatMap((g) => {
    if (!people || g.person === "me" || NON_PERSON.has(g.person)) {
      return [g];
    }
    const canonical = people.refOf(g.person);
    if (!people.names.has(canonical)) {
      return [];
    }
    return [canonical === g.person ? g : { ...g, person: canonical }];
  });

const itemWhysOf = (
  voices: readonly { jobId: string; speakerLabel: string }[],
  byVoice: ReadonlyMap<string, VoiceGuess[]>
): Record<string, string> =>
  Object.fromEntries(
    voices.flatMap((v) =>
      (byVoice.get(voiceKey(v.jobId, v.speakerLabel)) ?? []).flatMap((g) =>
        isNamedGuess(g) && typeof g.why === "string" && g.why !== ""
          ? [[guessRefOf(g.person), g.why] as const]
          : []
      )
    )
  );

export async function withVoiceGuesses<I extends NamingQueueItem>(
  items: readonly I[],
  where = READ_REPLIES,
  monthsOf = readJobMonths,
  namesOf: (
    ids: readonly string[]
  ) => Promise<Record<string, string>> = readVoiceNames,
  people?: Pick<People, "names" | "refOf"> & Partial<Pick<People, "resolve">>
) {
  const jobs = [...new Set(items.flatMap((i) => i.voices.map((v) => v.jobId)))];
  const wantedVoices = new Set(
    items.flatMap((i) => i.voices.map((v) => voiceKey(v.jobId, v.speakerLabel)))
  );
  const idsOf = (i: I) =>
    [
      i.personId,
      ...i.likely,
      ...i.clips.map((c) => c.before?.personId ?? null),
    ].filter((id): id is string => id !== null);
  const [rawGuesses, names] = await Promise.all([
    jobs.length > 0
      ? monthsOf(jobs).then((m) =>
          newestGuessesForVoices(
            readRepliesOfMonths(withPriorMonths(m), "voice_naming", where),
            wantedVoices
          )
        )
      : Promise.resolve<VoiceGuess[]>([]),
    namesOf([...new Set(items.flatMap(idsOf))]),
  ]);
  const byVoice = Map.groupBy(
    canonicalizeGuesses(rawGuesses, people).filter(
      (g) => g.confidence !== "weak" && g.person !== "unknown"
    ),
    (g) => g.voice
  );
  return items.map((i) => {
    const voiceKeys = [
      ...new Set(i.voices.map((v) => voiceKey(v.jobId, v.speakerLabel))),
    ];
    const resolvedSound =
      people?.resolve && i.isLikely && i.personId !== null && i.personId !== ""
        ? voicePersonOf(people.resolve, i.personId, names[i.personId])
        : null;
    const soundRef =
      resolvedSound !== null &&
      resolvedSound !== "" &&
      (resolvedSound === OWNER || people?.names.has(resolvedSound) === true)
        ? resolvedSound
        : null;
    const consensus = voiceGroupConsensusOf(
      voiceKeys.flatMap((k) => byVoice.get(k) ?? []),
      i.voices,
      soundRef
    );
    return {
      ...i,
      consensus,
      guessed:
        consensus.kind === "person" &&
        typeof consensus.person === "string" &&
        consensus.person !== ""
          ? [consensus.person]
          : [],
      // Each item's own ids only, so the open requests key (`checksKeyOf`) changes with them.
      names: Object.fromEntries(
        idsOf(i).flatMap((id) => {
          const name = names[id];
          return typeof name === "string" && name !== "" ? [[id, name]] : [];
        })
      ),
      whys: itemWhysOf(i.voices, byVoice),
    };
  });
}

/**
 * The conversation a clip was heard in, as his card names it: of the episodes holding its recording's unit (the
 * conversation its `jobId` is a voice of, on the clip's local day), the narrowest whose start and end hold the clip (a
 * pendant's unit spans hours and sits in several episodes); null when the night has not read it yet.
 */
export function conversationOf(
  episodes: readonly Pick<Episode, "end" | "start" | "title" | "units">[],
  voices: readonly { conversationId: string; jobId: string }[],
  clip: { at: string | null; audio: { jobId: string } | null },
  units: ReturnType<typeof readEpisodeUnits> = new Map()
) {
  const conversation = voices.find(
    (v) => v.jobId === clip.audio?.jobId
  )?.conversationId;
  if (
    !(
      typeof conversation === "string" &&
      conversation !== "" &&
      typeof clip.at === "string" &&
      clip.at !== ""
    )
  ) {
    return null;
  }
  const day = localDate(clip.at);
  const unit = voiceUnitId(conversation, day);
  const at = Date.parse(clip.at);
  const matches = episodes.flatMap((e) => {
    if (
      !(
        e.units.includes(unit) &&
        e.start?.includes(" ") === true &&
        e.end?.includes(" ") === true
      )
    ) {
      return [];
    }
    const { from, to } = episodeSpanOf({ ...e, day }, units);
    if (
      !(
        typeof from === "string" &&
        from !== "" &&
        typeof to === "string" &&
        to !== "" &&
        from <= to
      )
    ) {
      return [];
    }
    const start = Date.parse(from);
    const end = Date.parse(to);
    // A clip anywhere in the written end minute counted before, even in a one-minute conversation.
    return start <= at && at < end + MIN
      ? [{ duration: end - start, title: e.title }]
      : [];
  });
  return matches.sort((a, b) => a.duration - b.duration)[0]?.title ?? null;
}

/** Each item's clips with the conversation each was heard in (`conversationOf`), from the standing episodes of their days and the day before (a conversation past midnight). */
export function withConversations<I extends NamingQueueItem>(
  items: readonly I[]
) {
  // A promise either way: a failed read is its caller's rejection, never a throw.
  return Promise.try(() => {
    const days = [
      ...new Set(
        items.flatMap((i) =>
          i.clips.flatMap((c) =>
            typeof c.at === "string" && c.at !== ""
              ? [localDate(c.at), daysBefore(localDate(c.at), 1)]
              : []
          )
        )
      ),
    ];
    const sorted = days.toSorted();
    const firstDay = sorted[0];
    const lastDay = sorted.at(-1);
    const episodes = episodesNow(
      firstDay !== undefined && lastDay !== undefined
        ? readEpisodeLinesForWindow({
            from: firstDay,
            to: lastDay,
          })
        : [],
      readCorrections()
    );
    const units = readEpisodeUnits(episodes, days);
    return items.map((i) => ({
      ...i,
      clips: i.clips.map((c) => ({
        ...c,
        conversation: conversationOf(episodes, i.voices, c, units),
      })),
    }));
  });
}

/** A queue item as a voice card reads it: the voice server's, with the voice naming's consensus/guesses and voice names from `withVoiceGuesses`. */
interface VoiceCardItem {
  consensus?: VoiceGroupConsensus;
  guessed?: readonly string[];
  isLikely?: boolean;
  likely: readonly string[];
  name: string | null;
  names?: Readonly<Record<string, string>>;
  personId: string | null;
}

/**
 * The person a voice card asks about (`subject`): the one person voice naming guessed when not contradicted by strong
 * sound (`isLikely && personId`), else strong sound when no guess exists. A `sure` `media`/`stranger` consensus or a
 * `conflict` blocks fallback to acoustic `sound`.
 */
export function voiceSuggestionOf(
  people: Pick<People, "names" | "refOf" | "resolve">,
  item: VoiceCardItem
) {
  const c = item.consensus;
  if (
    c?.kind === "conflict" ||
    (c?.confidence === "sure" && c.kind !== "person")
  ) {
    return null;
  }
  const isKnown = (r: string) => r === OWNER || people.names.has(r);
  const sound =
    item.isLikely === true &&
    typeof item.personId === "string" &&
    item.personId !== ""
      ? voicePersonOf(
          people.resolve,
          item.personId,
          item.names?.[item.personId]
        )
      : null;
  const raw =
    c?.kind === "person" && typeof c.person === "string" && c.person !== ""
      ? [c.person]
      : (item.guessed ?? []);
  const guessed = new Set(
    raw.map((g) => (g === "me" ? OWNER : people.refOf(g))).filter(isKnown)
  );
  const [one] = guessed;
  if (guessed.size === 1 && typeof one === "string" && one !== "") {
    return sound === null || sound === one ? one : null;
  }
  return guessed.size === 0 &&
    typeof sound === "string" &&
    sound !== "" &&
    isKnown(sound)
    ? sound
    : null;
}

/** The voice server's person id a voice answer naming `ref` assigns: the card's own first, else the sole matching id in `elsewhere`. */
export function voiceIdOf(
  people: Pick<People, "resolve">,
  item: Pick<VoiceCardItem, "likely" | "names" | "personId">,
  ref: string,
  elsewhere: Readonly<Record<string, string>> = {}
) {
  const isRef = (id: string, name?: string) =>
    voicePersonOf(people.resolve, id, name) === ref;
  const own = [item.personId, ...item.likely].find(
    (id): id is string =>
      typeof id === "string" && id !== "" && isRef(id, item.names?.[id])
  );
  const other = Object.entries(elsewhere).filter(([id, name]) =>
    isRef(id, name)
  );
  return own ?? (other.length === 1 ? other[0]?.[0] : undefined);
}

/** A voice card's ref: its group id, a digest of its voices, and its suggestion (`voiceSuggestionOf`). */
export const voiceConfirmationRefOf = (
  people: Pick<People, "names" | "refOf" | "resolve">,
  item: VoiceCardItem & {
    id: string;
    voices: { jobId: string; speakerLabel: string }[];
  }
) => {
  const voices = [
    ...new Set(item.voices.map((v) => voiceKey(v.jobId, v.speakerLabel))),
  ].sort();
  const suggested = voiceSuggestionOf(people, item);
  return `voice:${item.id}~${digest("sha256", voices.join("\n"), 8)}${typeof suggested === "string" && suggested !== "" ? `~${suggested}` : ""}`;
};

/** What a card asks about, its ref less what binds it to the question shown: a voice card's group (`voiceConfirmationRefOf`), else the ref. A push notifies once per subject (`pushNewRequestsForOwner`). */
export const requestSubjectOf = (ref: string) =>
  ref.startsWith("voice:") ? (ref.split("~")[0] ?? ref) : ref;
