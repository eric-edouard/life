import { NamedVoice } from "../../records/model-analysis-result";
import type { SourceEvent } from "../../records/source";
import { WEB } from "../../sources/shared/activity-text";
import type {
  NamingQueueItem,
  VoiceRow,
} from "../../voice-server/voice-server-speakers";
import { OWNER } from "../identity/read-truth";
import { normalize } from "../identity/unit-names";
import { clip } from "../units/units";
import { turnRefOf } from "../units/voice-units";
import type { DetailLine } from "./details";
import type { voiceGroupsOf } from "./naming-context";
import {
  isNameSaid,
  namingConfidenceOf,
  plannedBeforeOf,
  SOUNDS_LIKE,
  WHY_CHARS,
  whyOf,
} from "./naming-context";
import type { People } from "./read-people";
import type { SpokenPart } from "./spoken-conversations";
import { NON_PERSON } from "./voice-guesses";
import { voicePersonOf } from "./who";

// Pure evidence scoring and reply checking for voice naming (`memory/people/voice-naming.ts`): kept apart so voice-naming.ts
// stays focused on orchestration and under 650 lines. Never imports `forward` or `recordCorrection`.

/** Minimum acoustic likeness score for moderate corroboration when paired with >= 1 Life context signal. */
export const CORROBORATE_SOUND = 0.5;
/** Minimum margin above the runner-up (floored at `CORROBORATE_SOUND` when solo, requiring >= 0.58 if solo). */
export const CORROBORATE_MARGIN = 0.08;

/** What the model is shown for one part. */
export interface NamingInput {
  calls: string[];
  day: string;
  /** Each line `[n] HH:MM who: text`, a voice group nobody named as `V1`, `V2`… (`voiceGroupsOf`), possibly excerpted with original `[n]`. */
  lines: string[];
  /** Media/video/podcast/streaming apps or sites active on his devices during the part, when any. */
  mediaApps?: string[];
  /** The one-to-one and group messages of the people offered, from 6 hours before the conversation to its end, nearest first. */
  messages: string[];
  /** The people offered: who could be there (`possibleSpeakersOf`), each with a short brief and the titles of a chat of theirs in the window. */
  people: { brief: string; chats?: string[]; name: string; ref: string }[];
  /** Where he was during the recording (`stayOf`), when known. */
  place?: string;
  /** For a voice group: the name Voice heard for it, quotes from its other conversations when recurring, and whom it sounds like among the people offered. */
  voices: {
    evidence?: string[];
    heard?: string;
    likeness: { person: string; score: number }[];
    voice: string;
  }[];
}

/** What code knows of a part and the model is not shown. */
export interface Known {
  /** For a group `V` and a person offered (`${voice} ${person}`): whether the sound is strongly someone else's, and why it would be guessed (`whyOf`). */
  evidence: Map<string, { elsewhere: boolean; why: string | null }>;
  /** Each group `V`'s recording voices, by the `V` they are stored as (`voiceTokensOf` of the part's unnamed keys), with their original line indices; a `V` not here is stored as itself. */
  members: Map<string, Map<string, number[]>>;
  /** The group `V`s the voice server hears as several people: a person is never `sure` there. */
  mixed?: Set<string>;
  /** The group `V`s of the voices his own answer says name no one: stored `unknown`, whatever the model said. */
  noOne: Set<string>;
  /** Group `V`s with a strong acoustic likeness (`>= SOUNDS_LIKE` or queue `isLikely && personId`) pointing to a known person: vetoes `sure` on `media`/`stranger`. */
  strongSound?: Set<string>;
}

const LINE_HEAD = /^\[(\d+)\] \S+ (\S+): /;
const TOKEN = /^V\d+$/;
const HAS_DIGIT = /\d/;
const HOME_SEP = /[,\n]/;
const WORK_SEP = /\s+(?:at|@)\s+|,\s*/i;
const GENERIC_WORK = new Set([
  "ceo",
  "consultant",
  "cto",
  "designer",
  "developer",
  "director",
  "engineer",
  "founder",
  "freelance",
  "home",
  "manager",
  "office",
  "owner",
  "partner",
  "self",
  "self employed",
  "self-employed",
  "work",
]);

/** Specific street/building segment of a `home` detail, or null when it is only a city/country name. */
function specificHomeSegment(text: string): string | null {
  const parts = text
    .split(HOME_SEP)
    .map((p) => p.trim())
    .filter(Boolean);
  const [head] = parts;
  if (typeof head !== "string" || head === "") {
    return null;
  }
  const norm = normalize(head);
  if (norm.length < 4) {
    return null;
  }
  // Require either a street/building number or >= 3 comma segments (street/venue, city, country) so "Bangkok, Thailand" never matches.
  if (HAS_DIGIT.test(head) || parts.length >= 3) {
    return norm;
  }
  return null;
}

/** Specific company/workplace segment of a `work` detail, or null when generic/short. */
function specificWorkSegment(text: string): string | null {
  const parts = text
    .split(WORK_SEP)
    .map((p) => p.trim())
    .filter(Boolean);
  const candidate = parts.length > 1 ? parts.at(-1) : parts[0];
  if (typeof candidate !== "string" || candidate === "") {
    return null;
  }
  const norm = normalize(candidate);
  if (norm.length < 4 || GENERIC_WORK.has(norm)) {
    return null;
  }
  return norm;
}

const matchesSegment = (a: string, b: string) =>
  a === b ||
  (a.length >= 4 && b.includes(a)) ||
  (b.length >= 4 && a.includes(b));

/**
 * Whether `place` (the stay's place name during the recording) is a specific venue/office/street match against a
 * person's `home` or `work` detail: never matches a generic city/country name alone, and never fires on the owner's
 * own home unless that person lives there too (same specific `home` detail).
 */
export function isPlaceMatch(
  place: string | undefined,
  personDetails: readonly DetailLine[],
  ownerDetails: readonly DetailLine[]
): boolean {
  if (typeof place !== "string" || place === "") {
    return false;
  }
  const head = normalize(place.split(",")[0]?.trim() ?? "");
  if (head.length < 4) {
    return false;
  }
  const ownerHomes = ownerDetails
    .filter((d) => d.kind === "home")
    .map((d) => specificHomeSegment(d.text))
    .filter((s): s is string => s !== null);
  const atOwnerHome =
    head === "home" || ownerHomes.some((h) => matchesSegment(head, h));
  const personHomes = personDetails
    .filter((d) => d.kind === "home")
    .map((d) => specificHomeSegment(d.text))
    .filter((s): s is string => s !== null);
  if (atOwnerHome) {
    return personHomes.some(
      (h) =>
        matchesSegment(head, h) ||
        ownerHomes.some((oh) => matchesSegment(oh, h))
    );
  }
  if (personHomes.some((h) => matchesSegment(head, h))) {
    return true;
  }
  const personWorks = personDetails
    .filter((d) => d.kind === "work")
    .map((d) => specificWorkSegment(d.text))
    .filter((s): s is string => s !== null);
  return personWorks.some((w) => matchesSegment(head, w));
}

const MEDIA_BUNDLES: Record<string, string> = {
  "au.com.shiftyjelly.podcasts": "Pocket Casts",
  "com.amazon.aiv.aivapp": "Prime Video",
  "com.apple.music": "Apple Music",
  "com.apple.podcasts": "Apple Podcasts",
  "com.apple.quicktimeplayerx": "QuickTime",
  "com.apple.tv": "Apple TV",
  "com.audible.iphone": "Audible",
  "com.colliderli.iina": "IINA",
  "com.disney.disneyplus": "Disney+",
  "com.google.ios.youtube": "YouTube",
  "com.hbo.hbonow": "Max",
  "com.netflix.netflix": "Netflix",
  "com.plexapp.plex": "Plex",
  "com.spotify.client": "Spotify",
  "com.vimeo.vimeo": "Vimeo",
  "com.wbd.stream": "Max",
  "com.zhiliaoapp.musically": "TikTok",
  "fm.overcast.overcast": "Overcast",
  "org.videolan.vlc": "VLC",
  "tv.twitch": "Twitch",
};

const MEDIA_DOMAINS: Record<string, string> = {
  "audible.com": "Audible",
  "bilibili.com": "Bilibili",
  "dailymotion.com": "Dailymotion",
  "disneyplus.com": "Disney+",
  "netflix.com": "Netflix",
  "podcasts.apple.com": "Apple Podcasts",
  "primevideo.com": "Prime Video",
  "soundcloud.com": "SoundCloud",
  "spotify.com": "Spotify",
  "tiktok.com": "TikTok",
  "twitch.tv": "Twitch",
  "vimeo.com": "Vimeo",
  "youtu.be": "YouTube",
  "youtube.com": "YouTube",
};

function mediaLabelOf(what: string): string | null {
  if (what.startsWith(WEB)) {
    const domain = what.slice(WEB.length).trim().toLowerCase();
    for (const [d, label] of Object.entries(MEDIA_DOMAINS)) {
      if (domain === d || domain.endsWith(`.${d}`)) {
        return label;
      }
    }
    return null;
  }
  const bundle = what.trim().toLowerCase();
  return MEDIA_BUNDLES[bundle] ?? null;
}

/** Deduplicated media/video/podcast/streaming app or website names active on his devices overlapping `[from, to]`. */
export function mediaAppsDuringOf(
  screen: readonly SourceEvent[],
  from: string,
  to: string
): string[] {
  const [start, end] = [Date.parse(from), Date.parse(to)];
  const labels = new Set<string>();
  for (const e of screen) {
    const eStart = Date.parse(e.at);
    const eEnd = Date.parse(e.until ?? e.at);
    if (eStart < end && eEnd > start) {
      const label = mediaLabelOf(e.text);
      if (typeof label === "string" && label !== "") {
        labels.add(label);
      }
    }
  }
  return [...labels].sort();
}

/**
 * Bounded moderate acoustic corroboration: returns the top resolved person ref when `top1 >= CORROBORATE_SOUND` (0.50)
 * and `top1 - (top2 ?? CORROBORATE_SOUND) >= CORROBORATE_MARGIN` (0.08 — requiring >= 0.58 if solo because
 * `GET /speakers/voices` filters likeness >= 0.50 and slices to top 2). Counts only when paired with >= 1 independent
 * Life context signal (never standalone).
 */
export function corroboratedSoundOf(
  likenesses: readonly (readonly { personId: string; score: number }[])[],
  refOf: (personId: string) => string | null
): string | null {
  const best = new Map<string, number>();
  for (const list of likenesses) {
    for (const l of list) {
      if (l.score < CORROBORATE_SOUND) {
        continue;
      }
      const ref = refOf(l.personId);
      if (ref?.startsWith("person:") === true && ref !== OWNER) {
        best.set(ref, Math.max(best.get(ref) ?? 0, l.score));
      }
    }
  }
  const ranked = [...best.entries()].toSorted(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
  );
  const [top1, top2] = ranked;
  if (!top1) {
    return null;
  }
  const margin = top1[1] - (top2?.[1] ?? CORROBORATE_SOUND);
  return margin + 1e-9 >= CORROBORATE_MARGIN ? top1[0] : null;
}

/** When a turn began, from its key (`turnRef`'s instant). */
const turnAtOf = (key: string) =>
  Date.parse(turnRefOf(key).split("@")[1] ?? "");

interface EvidenceOptions {
  calendar: Map<string, string>;
  chats: Map<string, string[]>;
  company: Map<string, SourceEvent[]>;
  detailsFor: (ref: string) => DetailLine[];
  names: Map<string, string>;
  onCall: string[];
  people: Pick<People, "nameOf" | "resolve">;
  place?: string;
  possible: string[];
  queue: Map<string, NamingQueueItem>;
  rows: Map<string, VoiceRow>;
  scheduled: Map<string, Map<string, string>>;
}

function personEvidenceOf(
  person: string,
  o: EvidenceOptions,
  ctx: {
    corroborated: string | null;
    day: string;
    first: number;
    item?: NamingQueueItem;
    likely: string | null;
    others: string[];
    ownerDetails: DetailLine[];
    strong: Set<string>;
  }
) {
  const planned = plannedBeforeOf(o.company.get(person) ?? [], ctx.first);
  const plan = o.scheduled.get(ctx.day)?.get(person);
  const calendar = o.calendar.get(person);
  const named = isNameSaid(ctx.others, [
    o.people.nameOf(person),
    ...(o.chats.get(person) ?? []),
  ]);
  const onCall = o.onCall.includes(person);
  const placeMatch = isPlaceMatch(
    o.place,
    o.detailsFor(person),
    ctx.ownerDetails
  );
  const sounds = ctx.item ? ctx.likely === person : ctx.strong.has(person);
  const soundCorroborated =
    !sounds &&
    ctx.corroborated === person &&
    [planned, calendar, plan, named, onCall, placeMatch].some(Boolean);
  return {
    elsewhere:
      ctx.likely === null
        ? [...ctx.strong].some((r) => r !== person)
        : ctx.likely !== person,
    why: whyOf({
      calendar,
      named,
      onCall,
      place: placeMatch ? o.place : undefined,
      plan,
      planned,
      sounds: sounds || soundCorroborated,
    }),
  };
}

/**
 * What code knows of each voice group against each person offered: whether a strong sound is someone else's, and why it
 * would be guessed (`whyOf`, his card's words); plus the groups with a strong match to a known person (`strongSound`, a
 * veto of `sure` on `media`/`stranger`) and those that mix people (`mixed`).
 */
export function evidenceOf(
  part: SpokenPart,
  groups: ReturnType<typeof voiceGroupsOf>,
  o: EvidenceOptions
) {
  const refOf = (personId: string) =>
    voicePersonOf(o.people.resolve, personId, o.names.get(personId));
  const ownerDetails = o.detailsFor(OWNER);
  const evidence = new Map<
    string,
    { elsewhere: boolean; why: string | null }
  >();
  const mixed = new Set<string>();
  const strongSound = new Set<string>();
  for (const [token, voices] of groups.members) {
    const lines = [...voices.values()].flat();
    const first = Math.min(...lines.map((n) => turnAtOf(part.keys[n] ?? "")));
    const others = part.voices.flatMap((v, n) =>
      lines.includes(n) ? [] : [v.text]
    );
    const item = o.queue.get([...voices.keys()][0] ?? "");
    const likely =
      item?.isLikely === true &&
      typeof item.personId === "string" &&
      item.personId !== ""
        ? refOf(item.personId)
        : null;
    const likenessLists = [...voices.keys()].map(
      (v) => o.rows.get(v)?.likeness ?? []
    );
    const strong = new Set(
      likenessLists.flatMap((list) =>
        list.flatMap((l) =>
          l.score >= SOUNDS_LIKE ? (refOf(l.personId) ?? []) : []
        )
      )
    );
    if ([...voices.keys()].some((v) => o.rows.get(v)?.mixed === true)) {
      mixed.add(token);
    }
    if ((typeof likely === "string" && likely !== "") || strong.size > 0) {
      strongSound.add(token);
    }
    const corroborated = corroboratedSoundOf(likenessLists, refOf);
    for (const person of o.possible) {
      evidence.set(
        `${token} ${person}`,
        personEvidenceOf(person, o, {
          corroborated,
          day: part.day,
          first,
          item,
          likely,
          others,
          ownerDetails,
          strong,
        })
      );
    }
  }
  return { evidence, mixed, strongSound };
}

function scoredVoiceOf(
  e: {
    confidence: "sure" | "likely" | "weak";
    lines: number[];
    person: string;
    voice: string;
  },
  offered: Set<string>,
  known: Known,
  hasMediaApps: boolean,
  mediaWhy: string | undefined
) {
  if (offered.has(e.person)) {
    const found = known.evidence.get(`${e.voice} ${e.person}`);
    return {
      ...e,
      confidence: namingConfidenceOf(
        e.confidence,
        (found?.elsewhere ?? false) || (known.mixed?.has(e.voice) ?? false)
      ),
      why: found?.why ?? undefined,
    };
  }
  if (e.person === "media" || e.person === "stranger") {
    if (known.strongSound?.has(e.voice) === true) {
      return { ...e, confidence: "weak" as const, why: undefined };
    }
    const boosted =
      e.person === "media" && e.confidence === "likely" && hasMediaApps;
    return {
      ...e,
      confidence: boosted ? ("sure" as const) : e.confidence,
      why: e.person === "media" ? mediaWhy : undefined,
    };
  }
  return {
    ...e,
    confidence: namingConfidenceOf(
      e.confidence,
      known.mixed?.has(e.voice) ?? false
    ),
    why: undefined,
  };
}

/**
 * The model's reply checked against what it was shown: an entry stays only when its voice is a `V` of the lines, its
 * person is one of the refs offered, `me`, `media`, `stranger`, or `unknown`, every line it cites exists in
 * `input.lines` (matched by original `[n]` index, supporting excerpted parts) and is a line of that voice, and its
 * confidence is one of sure, likely, weak; a voice is answered once. Anything else is dropped, never kept as a name.
 * A person's confidence is the model's, lowered only where the sound contradicts it (`namingConfidenceOf`). `media` and `stranger` are
 * `sure` when the model says `sure` (or `likely` for `media` with active `mediaApps`) and no strong acoustic likeness
 * (`known.strongSound`) points to a known person; contradicted by strong acoustic likeness, they downgrade to `weak`.
 * A voice his own answer says names no one is stored `unknown` at `weak`, using its first original line index from
 * `known.members`.
 */
export function checkedVoices(
  reply: unknown,
  input: NamingInput,
  known: Known
) {
  const { voices } = (reply ?? {}) as { voices?: unknown };
  if (!Array.isArray(voices)) {
    throw new TypeError("the reply has no list of voices");
  }
  const lineWho = new Map<number, string>();
  for (const l of input.lines) {
    const m = LINE_HEAD.exec(l);
    const num = m?.[1];
    const who = m?.[2];
    if (
      typeof num === "string" &&
      num !== "" &&
      typeof who === "string" &&
      who !== ""
    ) {
      lineWho.set(Number(num), who);
    }
  }
  const offered = new Set(input.people.map((p) => p.ref));
  const seen = new Set<string>();
  const hasMediaApps = (input.mediaApps?.length ?? 0) > 0;
  const mediaWhy = hasMediaApps
    ? clip(`Media playing: ${input.mediaApps?.join(", ")}`, WHY_CHARS)
    : undefined;
  const kept = voices.flatMap((v) => {
    const e = NamedVoice.safeParse(v).data;
    if (
      !e ||
      known.noOne.has(e.voice) ||
      seen.has(e.voice) ||
      !(
        e.person === "me" ||
        NON_PERSON.has(e.person) ||
        offered.has(e.person)
      ) ||
      !e.lines.every((n) => lineWho.get(n) === e.voice) ||
      !TOKEN.test(e.voice)
    ) {
      return [];
    }
    seen.add(e.voice);
    return [scoredVoiceOf(e, offered, known, hasMediaApps, mediaWhy)];
  });
  const answered = [...known.noOne].flatMap((voice) => {
    const recorded = known.members.get(voice);
    const firstFromMembers = recorded
      ? [...recorded.values()].flat().sort((a, b) => a - b)[0]
      : undefined;
    const firstFromLines = [...lineWho.entries()].find(
      ([, who]) => who === voice
    )?.[0];
    const line = firstFromMembers ?? firstFromLines;
    return line === undefined
      ? []
      : [
          {
            confidence: "weak" as const,
            lines: [line],
            person: "unknown",
            voice,
          },
        ];
  });
  const stored = [...kept, ...answered].flatMap((e) => {
    const recorded = known.members.get(e.voice);
    return recorded
      ? [...recorded].map(([voice, own]) => {
          const cited = e.lines.filter((n) => own.includes(n));
          return {
            ...e,
            lines: cited.length > 0 ? cited : own.slice(0, 1),
            voice,
          };
        })
      : [e];
  });
  return { voices: stored };
}
