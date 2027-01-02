import { join } from "node:path";

import { z } from "zod";

import { DAY, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { BrokenSetup } from "../../memory/owner-requests/requests-for-owner";
import type { BackupProblem } from "./backup-status";
import type { Card } from "./card";
import { isCrashLoopCard } from "./crash-card";
import type { MissingSetup } from "./job-status";

// Broken setup (docs/glossary.md): what worked, stopped, and Life's own repair did not bring back. Decided by code from
// what Life already checks, never by a model. The gateway looks (`look-for-broken-setup.ts`) and stores it here; the fix
// asks read it (`HostChecks.readBroken`), so the phone's line stays until it works again.

/** How often the gateway looks. */
export const LOOK_EVERY_MS = 5 * MIN;
/** Broken this long, Life's own repair failed: a restart or a dropped connection heals sooner. */
const REPAIR_MS = 10 * MIN;
/** A failing backup loses nothing yet: it shows like the rest, and notifies only once it lasts. */
const BACKUP_LASTS_MS = DAY;

const BACKUP_REF = "fix:broken/backup";
const BROKEN_SOURCE = "fix:broken/source/";
const SIGNED_OUT = "fix:signed-out/";
/** No page of the app mends it: its card says what to do (`fixesOf`, and the phones' `SetupFix`). */
const SAYS_HOW = "fix:broken/card/";

/** The parts whose own check says nothing of whether they ever worked: each look keeps those that did. */
const PARTS = ["access", "ai", "computer_screen", "voice"] as const;
export type Part = (typeof PARTS)[number];

/**
 * What one look says of a thing, the one rule of what raises and clears a problem (`keptAfter`): only `broken` raises
 * it, only `works` or `off` (he turned it off, or never set it up) clears it, and `unread` changes nothing.
 */
export type Check = "broken" | "off" | "unread" | "works";

/** What one look read. */
export interface SetupRead {
  /** Full Disk Access, for the sources he turned on that need it. */
  access: Check;
  ai: { check: Check; isSignedOut: boolean; name: string };
  /** `isNeverMade`: no copy ever succeeded, so nothing stopped. */
  backup: { check: Check; isNeverMade?: boolean; problem?: BackupProblem };
  /** Enabled, linked messaging bridges whose check reports them unreachable/down (excluding `signedOut`). */
  bridgesDown?: readonly { label: string; name: string }[];
  google: Check;
  /** Last night's work: `failed` once it is out of tries, `stuck` while a run holds memory over 3 hours. */
  night: { check: Check; problem?: "failed" | "stuck" };
  now: number;
  /** The nightly report's email, while he has it on. */
  report: { check: Check; needsSignIn?: boolean };
  /** The status cards confirmed red (`readConfirmedRed`), each past its own wait, and the problems above that say it already. */
  red: readonly RedCard[];
  /** Remember the screen on this computer: `missing` is what it can't read without. */
  screen: { check: Check; missing?: MissingSetup };
  /** The networks whose bridge signed him out (`readSignIns`, which itself keeps one it couldn't read). */
  signedOut: readonly { label: string; name: string }[];
  voice: Check;
  watcher: Check;
}

/** A status card in red, as the last nightly tick saw it (`seenAt`), with the refs of what else explains it. */
export interface RedCard {
  /** When its headline happened (a crash loop's last crash). */
  at?: string;
  coveredBy?: readonly string[];
  group: string;
  headline: string;
  id: string;
  /** He has since turned it off. */
  isOff?: boolean;
  name: string;
  seenAt?: number;
  word: string;
}

const HEARING: BrokenSetup = {
  line: "Quit Life on your computer, then open it again. Your recordings are safe.",
  ref: `${SAYS_HOW}hearing`,
  title: "Life stopped hearing you",
};

/** What he reads for a red card that isn't a source: its own headline is for whoever repairs Life. */
const RED_WORDS: Record<string, BrokenSetup> = {
  agents: {
    line: "Quit Life on your computer, then open it again.",
    ref: `${SAYS_HOW}agents`,
    title: "Your agents stopped",
  },
  archive: {
    line: "New deleted messages aren’t saved. Quit Life on your computer, then open it again.",
    ref: `${SAYS_HOW}archive`,
    title: "Life stopped keeping copies",
  },
  pendant: {
    line: "Open Life on your phone.",
    ref: `${SAYS_HOW}pendant`,
    title: "Your phone stopped sending recordings",
  },
  "spoken-recording": {
    line: "Quit Life on your computer, then open it again.",
    ref: `${SAYS_HOW}recording`,
    title: "Life can’t get your last recording",
  },
  "fact-checks": {
    line: "Quit Life on your computer, then open it again.",
    ref: `${SAYS_HOW}questions`,
    title: "Life can’t read its questions for you",
  },
  "todo-list": {
    line: "What you ask for isn’t added to it.",
    ref: "fix:broken/todo-list",
    title: "Life can’t reach your to-do list",
  },
  truth: {
    line: "A file with your people and projects has a mistake.",
    ref: `${SAYS_HOW}truth`,
    title: "Life can’t read what you told it",
  },
  "voice-server": HEARING,
  watcher: HEARING,
};
/** Every other one, a card added later too: none is ever silent. */
const STOPPING: BrokenSetup = {
  line: "Quit Life on your computer, then open it again.",
  ref: `${SAYS_HOW}tasks`,
  title: "Life keeps stopping on a task",
};

/** Never its headline: that can be a program's own error, for whoever repairs Life. */
export function redWordsOf(c: RedCard): BrokenSetup {
  // The phone reports; the computer can't read what it sent.
  if (c.id === "pendant" && c.word === "unreadable") {
    return HEARING;
  }
  return (
    RED_WORDS[c.id] ??
    (c.group === "sources"
      ? {
          line: "Nothing new from it reaches Life.",
          ref: `${BROKEN_SOURCE}${c.id}`,
          title: `Life can’t read ${c.name}`,
        }
      : STOPPING)
  );
}

const nightWordsOf = (problem: SetupRead["night"]["problem"]) =>
  problem === "stuck"
    ? {
        line: "Quit Life on your computer, then open it again.",
        title: "Life is stuck on last night’s work",
      }
    : {
        line: "Your memory may be a day behind. Life tries again tomorrow morning.",
        title: "Last night’s work didn’t finish",
      };

/**
 * The red cards nothing else in this look says, each once. A card is only as fresh as the tick that saw it: one older than
 * `RED_CARD_FRESH_MS`, or seen before what explains it worked again (`failedAt`), raises nothing and clears nothing.
 */
function redChecksOf(
  { now, red }: Pick<SetupRead, "now" | "red">,
  causes: readonly (BrokenSetup & { check: Check })[],
  failedAt: Readonly<Record<string, number>>
): (BrokenSetup & { check: Check; isConfirmed: true })[] {
  const by = new Map(causes.map((c) => [c.ref, c.check]));
  const out = new Map<
    string,
    BrokenSetup & { check: Check; isConfirmed: true }
  >();
  for (const card of red) {
    const words = redWordsOf(card);
    const refs = [words.ref, ...(card.coveredBy ?? [])];
    const seenAt = card.seenAt ?? 0;
    if (
      card.isOff === true ||
      // The look checks the same thing itself, and it works since.
      seenAt <= (failedAt[words.ref] ?? -1) ||
      out.get(words.ref)?.check === "broken" ||
      refs.some((ref) => by.get(ref) === "broken")
    ) {
      continue;
    }
    const isFresh =
      now - seenAt < RED_CARD_FRESH_MS &&
      refs.every((ref) => seenAt > (failedAt[ref] ?? 0));
    out.set(words.ref, {
      ...words,
      check: isFresh ? "broken" : "unread",
      isConfirmed: true,
    });
  }
  return [...out.values()];
}

/** Each thing in one look, most serious first, with what he reads when it is broken. Pure. */
const checksOf = (
  r: SetupRead,
  before: Pick<KeptBroken, "failedAt" | "problems" | "unreadSince">
): {
  checks: readonly (BrokenSetup & { check: Check; isConfirmed?: true })[];
  failedAt: Record<string, number>;
  unreadSince: Record<string, number>;
} => {
  const causes = causesOf(r);
  const unreadSince = Object.fromEntries(
    causes
      .filter((c) => c.check === "unread")
      .map((c) => [c.ref, before.unreadSince?.[c.ref] ?? r.now] as const)
  );
  const failedAt = Object.fromEntries([
    ...Object.entries(before.failedAt ?? {}).filter(
      ([, t]) => r.now - t < RED_CARD_FRESH_MS
    ),
    ...causes
      .filter(
        (c) =>
          c.check === "broken" ||
          // Unread for long with nothing said of it, it explains nothing: the cards speak for themselves.
          (c.check === "unread" &&
            (r.now - (unreadSince[c.ref] ?? r.now) < RED_CARD_FRESH_MS ||
              before.problems.some((p) => p.ref === c.ref)))
      )
      .map((c) => [c.ref, r.now] as const),
  ]);
  return {
    checks: [...causes, ...redChecksOf(r, causes, failedAt)],
    failedAt,
    unreadSince,
  };
};

const causesOf = (
  r: SetupRead
): readonly (BrokenSetup & { check: Check })[] => [
  {
    check: r.ai.check,
    line: r.ai.isSignedOut
      ? `${r.ai.name} is signed out. Nothing new is added to your memory.`
      : "Nothing new is added to your memory.",
    ref: "fix:broken/ai",
    title: "Life can’t learn right now",
  },
  {
    check: r.access,
    line: "Your computer took back Full Disk Access.",
    ref: "fix:broken/access",
    title: "Life can’t read your messages",
  },
  {
    check: r.voice,
    line: "Open Life on your computer. Your recordings are safe.",
    ref: "fix:broken/voice",
    title: "Voice stopped working",
  },
  {
    check: r.watcher,
    line: "Open Life on your computer.",
    ref: "fix:broken/watcher",
    title: "Life stopped checking for news",
  },
  {
    // A night that can't ask his AI is the AI's problem; one that failed before stays until a night works.
    check:
      r.ai.check === "broken" && r.night.check === "broken"
        ? "unread"
        : r.night.check,
    ref: `${SAYS_HOW}night`,
    ...nightWordsOf(r.night.problem),
  },
  ...r.signedOut.map((n) => ({
    check: "broken" as const,
    line: "Its messages don’t reach Life.",
    ref: `${SIGNED_OUT}${n.name}`,
    title: `${n.label} is signed out`,
  })),
  ...(r.bridgesDown ?? [])
    .filter((b) => !r.signedOut.some((s) => s.name === b.name))
    .map((b) => ({
      check: "broken" as const,
      line: "Its messages don’t reach Life.",
      ref: `${BROKEN_SOURCE}${b.name}`,
      title: `${b.label} stopped answering`,
    })),
  {
    check: r.google,
    line: "Your mail and calendar don’t reach Life.",
    ref: "fix:broken/google",
    title: "Google is signed out",
  },
  {
    check: r.backup.check,
    ref: BACKUP_REF,
    ...backupWordsOf(r.backup),
  },
  {
    // Signed out of Google, the line above says it for both.
    check:
      r.google === "broken" && r.report.check === "broken"
        ? "unread"
        : r.report.check,
    line:
      r.report.needsSignIn === true
        ? "Google needs you to sign in again."
        : "You can still read it on your computer.",
    ref: "fix:broken/report",
    title: "Your nightly report isn’t arriving",
  },
  {
    check: r.screen.check,
    line:
      r.screen.missing === "text_reading"
        ? "Windows can’t read text in your language."
        : "Your computer took back Screen Recording.",
    ref: "fix:broken/computer_screen",
    title: "Life stopped remembering your screen",
  },
];

/** A check that failed comes after a copy was made, so it is said before `isNeverMade`. */
const backupWordsOf = ({ isNeverMade, problem }: SetupRead["backup"]) => {
  if (problem === "unchecked") {
    return {
      line: "The last backup was made, but checking it failed.",
      title: "Backup couldn’t be checked",
    };
  }
  return isNeverMade === true
    ? { line: "Nothing is copied yet.", title: "Backup hasn’t worked yet" }
    : { line: "Nothing new is copied.", title: "Backup stopped" };
};

const Kept = z.strictObject({
  /** When each cause was last not known to work, while a red card seen before may still speak of it. */
  failedAt: z.record(z.string(), z.number().int()).optional(),
  lookedAt: z.number().int(),
  problems: z.array(
    z.strictObject({
      /** Broken past Life's own repair: the fix asks show it. */
      isShown: z.boolean(),
      isTold: z.boolean(),
      /** Told on the computer, as no phone could be. */
      isToldHere: z.boolean().optional(),
      line: z.string(),
      ref: z.string(),
      since: z.number().int(),
      title: z.string(),
    })
  ),
  /** Since when each cause can't be read. */
  unreadSince: z.record(z.string(), z.number().int()).optional(),
  /** The parts seen working, so one never set up is not one that stopped. */
  worked: z.array(z.enum(PARTS)),
});
export type KeptBroken = z.infer<typeof Kept>;

/**
 * What is kept after a look, by `Check`'s one rule: the parts that ever worked (one that never did is a step of setup,
 * not broken); and a problem keeps when it began and whether he was told until it clears. Pure.
 */
export function keptAfter(before: KeptBroken, read: SetupRead): KeptBroken {
  const { now } = read;
  const isUp = {
    access: read.access === "works",
    ai: read.ai.check === "works",
    computer_screen: read.screen.check === "works",
    voice: read.voice === "works",
  };
  const worked = PARTS.filter(
    (part) => isUp[part] || before.worked.includes(part)
  );
  const neverWorked = PARTS.filter((part) => !worked.includes(part)).map(
    (part) => `fix:broken/${part}`
  );
  // The computer slept or Life was closed: nothing had a chance to repair itself meanwhile.
  const isGap = now - before.lookedAt > 3 * LOOK_EVERY_MS;
  const { checks, failedAt, unreadSince } = checksOf(read, before);
  return {
    failedAt,
    lookedAt: now,
    problems: checks.flatMap(({ check, isConfirmed, line, ref, title }) => {
      const last = before.problems.find((p) => p.ref === ref);
      const since = last && (last.isShown || !isGap) ? last.since : now;
      if (check === "unread") {
        return last ? [{ ...last, since }] : [];
      }
      if (check !== "broken" || neverWorked.includes(ref)) {
        return [];
      }
      return [
        {
          isShown:
            isConfirmed === true ||
            last?.isShown === true ||
            now - since >= REPAIR_MS,
          isTold: last?.isTold === true,
          ...(last?.isToldHere === true ? { isToldHere: true } : {}),
          line,
          ref,
          since,
          title,
        },
      ];
    }),
    unreadSince,
    worked,
  };
}

/** The problems he is still to be told of, by notification: one each, and one for all signed-out networks, whose words name them (`fixesOf`). Pure. */
export function toTellOf(kept: KeptBroken): string[][] {
  const due = kept.problems
    .filter(
      (p) =>
        p.isShown &&
        !p.isTold &&
        (p.ref !== BACKUP_REF || kept.lookedAt - p.since >= BACKUP_LASTS_MS)
    )
    .map((p) => p.ref);
  const networks = due.filter((ref) => ref.startsWith(SIGNED_OUT));
  return due.flatMap((ref) =>
    ref === networks[0] ? [networks] : networks.includes(ref) ? [] : [[ref]]
  );
}

/** How long a red health card must persist across ticks before he hears of it (filters single-tick FDA/restart blips). */
export const RED_CARD_DEBOUNCE_MS = 20 * MIN;

/** Three nightly ticks (`NIGHTLY_EVERY_MINUTES`): a red card not seen since says nothing of now. */
const RED_CARD_FRESH_MS = 90 * MIN;

const RedCardEntry = z.strictObject({
  at: z.string().optional(),
  confirmed: z.boolean(),
  group: z.string(),
  headline: z.string(),
  id: z.string(),
  name: z.string(),
  seenAt: z.number().int().optional(),
  since: z.number().int(),
  word: z.string(),
});
const RedCardState = z.strictObject({
  cards: z.record(z.string(), RedCardEntry),
});
export type KeptRedCards = z.infer<typeof RedCardState>;

const RED_CARDS_STATE = join(LIFE_STATE_DIR, "watch", "red-cards.json");

const redCardKeyOf = (c: Pick<Card, "id" | "word">) => `${c.id}:${c.word}`;

/**
 * Debounces transient red cards across ticks: records first-seen timestamps, prunes recovered cards,
 * and returns only cards that have stayed red for at least `debounceMs` (or crash-loop cards, which are
 * already confirmed multi-crash loops). Pure.
 */
export function debouncedRedCards(
  red: readonly Card[],
  before: KeptRedCards,
  nowMs: number,
  debounceMs = RED_CARD_DEBOUNCE_MS,
  prune = true
): { confirmed: Card[]; next: KeptRedCards } {
  const nextCards: KeptRedCards["cards"] = prune ? {} : { ...before.cards };
  const confirmed: Card[] = [];
  for (const card of red) {
    const key = redCardKeyOf(card);
    const since = before.cards[key]?.since ?? nowMs;
    // Once confirmed it stays so while it is red: a night's early word (`alertStoppingJobs`) is never taken back and told anew.
    const isConfirmed =
      before.cards[key]?.confirmed === true ||
      isCrashLoopCard(card) ||
      nowMs - since >= debounceMs;
    nextCards[key] = {
      ...(typeof card.at === "string" ? { at: card.at } : {}),
      confirmed: isConfirmed,
      group: card.group,
      headline: card.headline,
      id: card.id,
      name: card.name,
      seenAt: nowMs,
      since,
      word: card.word,
    };
    if (isConfirmed) {
      confirmed.push(card);
    }
  }
  return { confirmed, next: { cards: nextCards } };
}

/** Updates persisted red-card sightings and returns the confirmed (non-transient) red cards. */
export function recordRedCards(
  red: readonly Card[],
  nowMs: number,
  at = RED_CARDS_STATE,
  debounceMs = RED_CARD_DEBOUNCE_MS,
  prune = true
): Card[] {
  const before = RedCardState.safeParse(readJson(at)).data ?? { cards: {} };
  const { confirmed, next } = debouncedRedCards(
    red,
    before,
    nowMs,
    debounceMs,
    prune
  );
  writeJson(at, next);
  return confirmed;
}

/** The cards confirmed red, but the backup's, which the look reads whole itself. */
export const readConfirmedRed = (at = RED_CARDS_STATE): RedCard[] =>
  Object.values(RedCardState.safeParse(readJson(at)).data?.cards ?? {})
    .filter((c) => c.confirmed && c.id !== "backup")
    .map(({ at: happenedAt, group, headline, id, name, seenAt, word }) => ({
      ...(happenedAt === undefined ? {} : { at: happenedAt }),
      group,
      headline,
      id,
      name,
      ...(seenAt === undefined ? {} : { seenAt }),
      word,
    }));

const STATE = join(LIFE_STATE_DIR, "watch", "broken-setup.json");

export const readKeptBroken = (at: string = STATE): KeptBroken | undefined =>
  Kept.safeParse(readJson(at)).data;
export const writeKeptBroken = (kept: KeptBroken, at = STATE) =>
  writeJson(at, kept);

/** What is broken now and past Life's own repair, for the fix asks: a signed-out network has its own, from its bridge. */
export const readBroken = (at?: string): BrokenSetup[] =>
  (readKeptBroken(at)?.problems ?? [])
    .filter((p) => p.isShown && !p.ref.startsWith(SIGNED_OUT))
    .map(({ line, ref, title }) => ({ line, ref, title }));
