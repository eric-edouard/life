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
  now: number;
  /** The networks whose bridge signed him out (`readSignIns`, which itself keeps one it couldn't read). */
  signedOut: readonly { label: string; name: string }[];
  voice: Check;
  watcher: Check;
}

/** Each thing in one look, most serious first, with what he reads when it is broken. Pure. */
const checksOf = (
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
    problems: checksOf(read).flatMap(({ check, line, ref, title }) => {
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
          isShown: last?.isShown === true || now - since >= REPAIR_MS,
          isTold: last?.isTold === true,
          line,
          ref,
          since,
          title,
        },
      ];
    }),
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

/** How long a red health card must persist across ticks before emailing or surfacing in-app (filters single-tick FDA/restart blips). */
export const RED_CARD_DEBOUNCE_MS = 20 * MIN;

/** Source cards already tracked directly by `broken-setup.ts` (avoid duplicate in-app cards). */
const ALREADY_IN_BROKEN_SETUP = new Set(["pendant", "voice-server"]);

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
    const isConfirmed = isCrashLoopCard(card) || nowMs - since >= debounceMs;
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

/** Confirmed broken sources (red past `RED_CARD_DEBOUNCE_MS`) surfaced cleanly as in-app fix cards. */
export const readBrokenSources = (at = RED_CARDS_STATE): BrokenSetup[] => {
  const kept = RedCardState.safeParse(readJson(at)).data;
  if (!kept) {
    return [];
  }
  return Object.values(kept.cards)
    .filter(
      (c) =>
        c.confirmed &&
        c.group === "sources" &&
        !ALREADY_IN_BROKEN_SETUP.has(c.id)
    )
    .map((c) => ({
      line: c.headline || `${c.name} ${c.word}.`,
      ref: `fix:broken/source/${c.id}`,
      title: `${c.name} ${c.word}`,
    }));
};

const STATE = join(LIFE_STATE_DIR, "watch", "broken-setup.json");

export const readKeptBroken = (at: string = STATE): KeptBroken | undefined =>
  Kept.safeParse(readJson(at)).data;
export const writeKeptBroken = (kept: KeptBroken, at = STATE) =>
  writeJson(at, kept);

/** What is broken now and past Life's own repair, for the fix asks: a signed-out network has its own, from its bridge. */
export const readBroken = (at?: string, redAt?: string): BrokenSetup[] => {
  const setup = (readKeptBroken(at)?.problems ?? [])
    .filter((p) => p.isShown && !p.ref.startsWith(SIGNED_OUT))
    .map(({ line, ref, title }) => ({ line, ref, title }));
  if (at !== undefined && redAt === undefined) {
    return setup;
  }
  const hasGoogle = setup.some((p) => p.ref === "fix:broken/google");
  const seen = new Set(setup.map((p) => p.ref));
  const sources = readBrokenSources(redAt).filter(
    (s) =>
      !seen.has(s.ref) && !(hasGoogle && s.ref === "fix:broken/source/gmail")
  );
  return [...setup, ...sources];
};
