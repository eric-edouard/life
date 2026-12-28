import { join } from "node:path";

import { z } from "zod";

import { DAY, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { BrokenSetup } from "../../memory/owner-requests/requests-for-owner";
import type { BackupProblem } from "./backup-status";
import type { Card } from "./card";
import { isCrashLoopCard } from "./crash-card";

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
/** Mended on his computer alone (`fixesOf`, and the phones' `SetupFix`). */
const ON_COMPUTER = "fix:broken/computer/";

/** The parts whose own check says nothing of whether they ever worked: each look keeps those that did. */
const PARTS = ["access", "ai", "voice"] as const;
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
  /** The status cards confirmed red (`readConfirmedRed`), each past its own wait, and the problems above that say it already. */
  red: readonly RedCard[];
  /** The networks whose bridge signed him out (`readSignIns`, which itself keeps one it couldn't read). */
  signedOut: readonly { label: string; name: string }[];
  voice: Check;
  watcher: Check;
}

/** A status card in red, with the ref of what else says it while that is not known to work. */
export interface RedCard {
  coveredBy?: string;
  group: string;
  headline: string;
  id: string;
  name: string;
  word: string;
}

/** What he reads for a red card that isn't a source: its own headline is for whoever repairs Life. */
const RED_WORDS: Record<string, BrokenSetup> = {
  agents: {
    line: "Quit Life on your computer, then open it again.",
    ref: `${ON_COMPUTER}agents`,
    title: "Your agents stopped",
  },
  archive: {
    line: "New deleted messages aren’t saved. Quit Life on your computer, then open it again.",
    ref: `${ON_COMPUTER}archive`,
    title: "Life stopped keeping copies",
  },
  "todo-list": {
    line: "What you ask for isn’t added to it.",
    ref: "fix:broken/todo-list",
    title: "Life can’t reach your to-do list",
  },
  truth: {
    line: "A file with your people and projects has a mistake.",
    ref: `${ON_COMPUTER}truth`,
    title: "Life can’t read what you told it",
  },
};
/** Every other one, a card added later too: none is ever silent. */
const STOPPING: BrokenSetup = {
  line: "Quit Life on your computer, then open it again.",
  ref: `${ON_COMPUTER}tasks`,
  title: "Life keeps stopping on a task",
};

const redWordsOf = (c: RedCard): BrokenSetup =>
  c.group === "sources"
    ? {
        line: c.headline || `${c.name} ${c.word}.`,
        ref: `${BROKEN_SOURCE}${c.id}`,
        title: `${c.name} ${c.word}`,
      }
    : (RED_WORDS[c.id] ?? STOPPING);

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

/** The red cards nothing else in this look says, each once: one whose cause can't be read now says nothing new. */
function redChecksOf(
  red: readonly RedCard[],
  causes: readonly (BrokenSetup & { check: Check })[]
): (BrokenSetup & { check: Check; isConfirmed: true })[] {
  const by = new Map(causes.map((c) => [c.ref, c.check]));
  const out = new Map<
    string,
    BrokenSetup & { check: Check; isConfirmed: true }
  >();
  for (const card of red) {
    const words = redWordsOf(card);
    const cause = card.coveredBy === undefined ? "off" : by.get(card.coveredBy);
    if (by.has(words.ref) || out.has(words.ref) || cause === "broken") {
      continue;
    }
    out.set(words.ref, {
      ...words,
      check: cause === "unread" ? "unread" : "broken",
      isConfirmed: true,
    });
  }
  return [...out.values()];
}

/** Each thing in one look, most serious first, with what he reads when it is broken. Pure. */
const checksOf = (
  r: SetupRead
): readonly (BrokenSetup & { check: Check; isConfirmed?: true })[] => {
  const causes = causesOf(r);
  return [...causes, ...redChecksOf(r.red, causes)];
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
    // A night that can't ask his AI is the AI's problem.
    check: r.ai.check === "broken" ? "off" : r.night.check,
    ref: `${ON_COMPUTER}night`,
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
  return {
    lookedAt: now,
    problems: checksOf(read).flatMap(
      ({ check, isConfirmed, line, ref, title }) => {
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
            ...(last?.isToldHere ? { isToldHere: true } : {}),
            line,
            ref,
            since,
            title,
          },
        ];
      }
    ),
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

/** The cards of what the look checks itself. */
const ALREADY_IN_BROKEN_SETUP = new Set([
  "backup",
  "pendant",
  "voice-server",
  "watcher",
]);

const RedCardEntry = z.strictObject({
  confirmed: z.boolean(),
  group: z.string(),
  headline: z.string(),
  id: z.string(),
  name: z.string(),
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
      confirmed: isConfirmed,
      group: card.group,
      headline: card.headline,
      id: card.id,
      name: card.name,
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

/** The cards confirmed red, but those the look checks itself. */
export const readConfirmedRed = (at = RED_CARDS_STATE): RedCard[] =>
  Object.values(RedCardState.safeParse(readJson(at)).data?.cards ?? {})
    .filter((c) => c.confirmed && !ALREADY_IN_BROKEN_SETUP.has(c.id))
    .map(({ group, headline, id, name, word }) => ({
      group,
      headline,
      id,
      name,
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
