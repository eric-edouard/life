// An integration's health, worked out when read from what a read already holds (`IntegrationFacts`, gathered by
// `host/integrations/integrations.ts`): its state, the one word for its card and, when it waits on the user or is broken, why in plain
// words. Pure: no reads, no clock; the tone rule is the status card's (`toneOf`).

import { daysBefore, HOUR } from "../../core/clock";
import { dayStart, wall } from "../../memory/time/zone-store";
import type { Newest } from "../../sources/shared/contract";
import type { Requirement } from "../../wire/integration";
import type { Tone } from "../status/card";

/** Received within this, a source reads as live. */
const LIVE_MS = HOUR;

/** A source's tone: live, quiet, or silent past its limit. */
export function toneOf(
  at: string | null | undefined,
  limit: number,
  now: number
): { tone: Tone; word: string } {
  if (at === undefined || at === null || at === "") {
    return { tone: "idle", word: "nothing yet" };
  }
  const quiet = now - Date.parse(at);
  if (quiet < LIVE_MS) {
    return { tone: "ok", word: "receiving" };
  }
  return quiet < limit
    ? { tone: "idle", word: "quiet" }
    : { tone: "warn", word: "silent" };
}

/** When a source last heard anything, or for one with parts (the bridged networks) its quietest part: one quiet network shows. */
export const quietestAt = (n: Newest) =>
  n.parts !== undefined && n.parts.length > 0
    ? n.parts.map((p) => p.at).reduce((a, b) => (a < b ? a : b))
    : n.at;

/**
 * Waking hours, when the Pendant is expected to hear him: 08:00 to 01:00 on the Mac's clock (.claude/rules/one-way.md), in `tz` (the
 * Mac's zone read now, `systemZone`: a long-running process's own zone can be the one it started in).
 */
export const waking = (d: Date, tz: string | undefined) => {
  const hour = wall(d.toISOString(), tz).hms.slice(0, 2);
  return hour >= "08" || hour < "01";
};

/** When the waking hours `d` falls in began (08:00, the day before after midnight); null outside them. */
export function wokeAt(d: Date, tz: string | undefined) {
  if (!waking(d, tz)) {
    return null;
  }
  const { day, hms } = wall(d.toISOString(), tz);
  return dayStart(hms < "01" ? daysBefore(day, 1) : day, tz, "08:00");
}

/** The phone reports at least every 6 h while its app runs: silent twice as long, the app or its way to the voice server is down. */
export const PHONE_SILENT_MS = 12 * HOUR;

export type IntegrationState =
  | "off"
  | "waiting_on_user"
  | "connecting"
  | "working"
  | "broken";

/** Whether an integration in `state` counts as working (connecting included: nothing read yet is no fault), for every reader alike. */
export const isWorkingOrConnecting = (state: IntegrationState) =>
  state === "working" || state === "connecting";

/** An integration's state, decided once (`integrationHealthOf`): `why` in plain words for waiting_on_user and broken; `tone` and `word` are the status card's reading of it. */
export interface IntegrationHealth {
  state: IntegrationState;
  tone: Tone;
  why?: string;
  word: string;
}

/** A requirement with whether it is met now. */
export type MetRequirement = Requirement & { done: boolean };

/** Fixed recovery line when WhatsApp Desktop's local chat store is absent on this Mac (no path, no logout guess). */
export const WHATSAPP_STORE_ABSENT_WHY =
  "Life can’t find WhatsApp’s local chats on this Mac. Open WhatsApp Desktop on this Mac and link it if it shows a QR code.";

/** Fixed retry guidance when copying WhatsApp Desktop's store fails (no raw database or OS error). */
export const WHATSAPP_COPY_FAILED_WHY =
  "Life couldn’t finish copying your WhatsApp chats on this Mac. Open WhatsApp Desktop and Life will try again.";

/** What an integration's health reads (the reads are the caller's, `host/integrations/integrations.ts`). */
export type IntegrationFacts = {
  on: boolean;
  requirements: readonly MetRequirement[];
  /** What keeps it from being read now (`Descriptor.missing`), none when it can be. */
  missing?: string;
} & (
  | {
      kind: "source";
      awaitingArchive?: boolean;
      firstCopyInProgress?: boolean;
      imported?: boolean;
      read: { ok: true; at: string | null } | { ok: false; error: string };
      isWhatsappDesktop?: boolean;
      storeAbsent?: boolean;
      storeFailing?: string;
      bridgeDown?: string;
      canReconnectFromPhone?: true;
      silentAfter: number;
      now: number;
    }
  | {
      kind: "pendant";
      readable: boolean;
      heardAt: string | null;
      silentAfter: number;
      now: number;
      phoneSilent: boolean;
      recording: boolean;
    }
  | {
      kind: "payments";
      sync:
        | { ok: true; okAt: string | null; error: string | null }
        | { ok: false; error: string };
      now: number;
    }
  | { kind: "ai"; online: boolean; host: string }
  | { kind: "voice"; answering: boolean; line: string }
  | { kind: "google" }
);

const nonEmpty = (s: string | undefined): string | undefined =>
  s !== undefined && s !== "" ? s : undefined;

const storeFailingWhyOf = (
  f: Extract<IntegrationFacts, { kind: "source" }>
): string | undefined => {
  const failing = nonEmpty(f.storeFailing);
  if (failing === undefined) {
    return undefined;
  }
  return f.isWhatsappDesktop === true ? WHATSAPP_COPY_FAILED_WHY : failing;
};

const awaitingArchiveHealthOf = (
  f: Extract<IntegrationFacts, { kind: "source" }>
): IntegrationHealth => {
  const failure =
    storeFailingWhyOf(f) ??
    (f.isWhatsappDesktop === true ? undefined : nonEmpty(f.bridgeDown));
  return failure !== undefined
    ? { state: "broken", tone: "bad", why: failure, word: "unreadable" }
    : {
        state: "connecting",
        tone: "idle",
        why: f.missing,
        word: "waiting for first copy",
      };
};

const unmetRequirementHealthOf = (
  f: IntegrationFacts
): IntegrationHealth | undefined => {
  // A device is no step of its own to wait on: the voice server's own `missing` and the phone's silence judge it. An
  // optional key (a fallback router's) never blocks.
  const unmet = f.requirements.find(
    (r): r is MetRequirement & StepRequirement =>
      r.kind !== "device" && !(r.kind === "key" && r.optional) && !r.done
  );
  if (!unmet) {
    return undefined;
  }
  const canPhoneReconnect =
    unmet.kind === "sign_in" &&
    unmet.with === "network" &&
    f.kind === "source" &&
    f.canReconnectFromPhone === true;
  return {
    state: "waiting_on_user",
    tone: "bad",
    why: canPhoneReconnect
      ? "On your phone, open Life → Settings → Messaging."
      : requirementWhyOf(unmet),
    word: "can't read",
  };
};

const kindHealthOf = (f: IntegrationFacts): IntegrationHealth => {
  switch (f.kind) {
    case "source": {
      return sourceHealthOf(f);
    }
    case "pendant": {
      return pendantHealthOf(f);
    }
    case "payments": {
      return paymentsHealthOf(f);
    }
    case "ai": {
      return aiHealthOf(f);
    }
    case "google": {
      // Signed out, its sign-in requirement has already stopped it: here it reads his Google accounts.
      return { state: "working", tone: "ok", word: "connected" };
    }
    default: {
      return voiceHealthOf(f);
    }
  }
};

/** An integration's state, in the order the user meets it: off, absent local store, a requirement missing, not readable, then by kind. */
export function integrationHealthOf(f: IntegrationFacts): IntegrationHealth {
  if (!f.on) {
    return { state: "off", tone: "idle", word: "off" };
  }
  // WhatsApp's absent Desktop store is checked after disabled and access checks, ahead of Photos' storeAbsent + missing and awaitingArchive.
  if (f.kind === "source" && f.isWhatsappDesktop === true) {
    const unmetHealth = unmetRequirementHealthOf(f);
    if (unmetHealth) {
      return unmetHealth;
    }
    if (f.storeAbsent === true) {
      return {
        state: "broken",
        tone: "bad",
        why: WHATSAPP_STORE_ABSENT_WHY,
        word: "not found",
      };
    }
  }
  // An absent local library (`ENOENT`, e.g. no Photos Library in Pictures) must never falsely blame Full Disk Access.
  if (
    f.kind === "source" &&
    f.storeAbsent === true &&
    nonEmpty(f.missing) !== undefined
  ) {
    return {
      state: "waiting_on_user",
      tone: "idle",
      why: f.missing,
      word: "not found",
    };
  }
  const unmetHealth = unmetRequirementHealthOf(f);
  if (unmetHealth) {
    return unmetHealth;
  }
  if (f.kind === "source" && f.awaitingArchive === true) {
    return awaitingArchiveHealthOf(f);
  }
  if (nonEmpty(f.missing) !== undefined) {
    const why = f.missing;
    return f.kind === "source" && f.imported === true
      ? { state: "waiting_on_user", tone: "idle", why, word: "not imported" }
      : { state: "waiting_on_user", tone: "bad", why, word: "can't read" };
  }
  return kindHealthOf(f);
}

/** The facts of one kind of integration, narrowed. */
type SourceFacts = Extract<IntegrationFacts, { kind: "source" }>;
type PendantFacts = Extract<IntegrationFacts, { kind: "pendant" }>;
type AiFacts = Extract<IntegrationFacts, { kind: "ai" }>;
type PaymentsFacts = Extract<IntegrationFacts, { kind: "payments" }>;
type VoiceFacts = Extract<IntegrationFacts, { kind: "voice" }>;

/** A source's health: unreadable or bridge down is broken, nothing yet is connecting, else its tone. */
function sourceHealthOf(f: SourceFacts): IntegrationHealth {
  const failing = storeFailingWhyOf(f);
  if (failing !== undefined) {
    return {
      state: "broken",
      tone: "bad",
      why: failing,
      word: "unreadable",
    };
  }
  if (!f.read.ok) {
    return {
      state: "broken",
      tone: "bad",
      why:
        f.isWhatsappDesktop === true ? WHATSAPP_COPY_FAILED_WHY : f.read.error,
      word: "unreadable",
    };
  }
  if (f.firstCopyInProgress === true) {
    return { state: "connecting", tone: "idle", word: "copying history" };
  }
  // An optional sending bridge can sign out while its app keeps reading. Report native failures first.
  if (
    f.bridgeDown !== undefined &&
    f.bridgeDown !== "" &&
    f.canReconnectFromPhone === true
  ) {
    return {
      state: "waiting_on_user",
      tone: "bad",
      why: "Reconnect in Life → Settings → Messaging to send again.",
      word: "read only",
    };
  }
  if (f.bridgeDown !== undefined && f.bridgeDown !== "") {
    return {
      state: "broken",
      tone: "bad",
      why: f.bridgeDown,
      word: "bridge down",
    };
  }
  if (f.read.at === null) {
    return { state: "connecting", tone: "idle", word: "nothing yet" };
  }
  const t = toneOf(f.read.at, f.silentAfter, f.now);
  return { state: "working", tone: t.tone, word: t.word };
}

/** The pendant's health: the phone silent or the store unreadable is broken; silent while recording is amber. */
function pendantHealthOf(f: PendantFacts): IntegrationHealth {
  if (f.phoneSilent) {
    return {
      state: "broken",
      tone: "bad",
      why: `Your phone hasn't reported to this computer for ${PHONE_SILENT_MS / HOUR} hours.`,
      word: "phone not reporting",
    };
  }
  if (!f.readable) {
    return {
      state: "broken",
      tone: "bad",
      why: "Can't read what the pendant heard.",
      word: "unreadable",
    };
  }
  const quiet = toneOf(f.heardAt, f.silentAfter, f.now);
  if (f.recording && quiet.tone === "warn") {
    return { state: "working", tone: "warn", word: "silent" };
  }
  if (f.recording) {
    return { state: "working", tone: "ok", word: "recording" };
  }
  if (f.heardAt === null) {
    return { state: "connecting", tone: quiet.tone, word: quiet.word };
  }
  return { state: "working", tone: quiet.tone, word: quiet.word };
}

/** The payments backend syncs every 6 h (its own watcher, outside Life): no good bank read for twice that, it stopped or a bank fails. */
export const PAYMENTS_STALE_MS = 12 * HOUR;

/**
 * Payments' health: its backend unreadable, or its last good bank read past `PAYMENTS_STALE_MS`, is broken (red, so the
 * health mail says so); fresh otherwise. Its `why` names the last good sync and the bank's error.
 */
function paymentsHealthOf(f: PaymentsFacts): IntegrationHealth {
  if (!f.sync.ok) {
    return {
      state: "broken",
      tone: "bad",
      why: f.sync.error,
      word: "can't read",
    };
  }
  const { okAt, error } = f.sync;
  if (okAt !== null && f.now - Date.parse(okAt) < PAYMENTS_STALE_MS) {
    return { state: "working", tone: "ok", word: "fresh" };
  }
  if (okAt === null && error === null) {
    return { state: "connecting", tone: "idle", word: "nothing yet" };
  }
  const last =
    okAt !== null
      ? `Last bank sync ${Math.floor((f.now - Date.parse(okAt)) / HOUR)} hours ago`
      : "No bank sync yet";
  return {
    state: "broken",
    tone: "bad",
    why:
      error !== null
        ? `${last}; the bank read fails: ${error}`
        : `${last}; nothing has synced since.`,
    word: "stale",
  };
}

/** The AI's health: offline when its host can't be reached, otherwise the host is reachable. No model request is made. */
function aiHealthOf(f: AiFacts): IntegrationHealth {
  return f.online
    ? { state: "working", tone: "ok", word: "reachable" }
    : {
        state: "broken",
        tone: "bad",
        why: `Can't reach ${f.host}: no internet, or it is down.`,
        word: "offline",
      };
}

/** The voice engine's health: running while it answers, else broken with its own line. */
function voiceHealthOf(f: VoiceFacts): IntegrationHealth {
  return f.answering
    ? { state: "working", tone: "ok", word: "running" }
    : { state: "broken", tone: "bad", why: f.line, word: "not answering" };
}

/** What each sign-in's requirement asks him to do, in plain words. */
const SIGN_IN_WHY: Record<
  Extract<Requirement, { kind: "sign_in" }>["with"],
  string
> = {
  claude: "Sign in to Claude.",
  codex: "Sign in to ChatGPT for Life’s memory.",
  google: "Sign in with Google.",
  network: "Finish messaging setup on your computer.",
};

/** A requirement he meets by a step of his own: every kind but a device. */
type StepRequirement = Exclude<Requirement, { kind: "device" }>;

/** A requirement not met, in plain words: what he does to meet it. */
function requirementWhyOf(r: StepRequirement): string {
  if (r.kind === "permission") {
    return "Turn on Full Disk Access for Life in System Settings.";
  }
  if (r.kind === "sign_in") {
    return SIGN_IN_WHY[r.with];
  }
  if (r.kind === "key") {
    return `Add your key from ${new URL(r.opens).host}.`;
  }
  if (r.kind === "credits") {
    return "Add credits on OpenRouter.";
  }
  return r.what === "codex" ? "Install Codex." : "Install Claude Code.";
}

/** Why the Google integration needs attention: revoked accounts, ungranted scopes, or an inconclusive probe. */
export const googleMissingOf = (
  google: readonly { address: string; valid: boolean }[],
  short: readonly string[] | null
): string | undefined => {
  const revoked = google.filter((a) => !a.valid).map((a) => a.address);
  const shortList = Array.isArray(short) ? short : [];
  if (revoked.length > 0 || shortList.length > 0) {
    const all = [...new Set([...revoked, ...shortList])];
    const suffix = shortList.length > 0 ? " and tick every box." : ".";
    return `Sign in with Google again for ${all.join(", ")}${suffix}`;
  }
  return Array.isArray(short)
    ? undefined
    : "Could not check Google permissions. Life will try again.";
};
