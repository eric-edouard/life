import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { VISUALS_STATE_DIR } from "../../core/paths";
import type { MatterNow, RawRef } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { readTurnClip } from "../../voice-server/voice-server-speakers";
import { parseTurnRef } from "../../voice-server/voice-turns";
import type { VisualBody } from "../../wire/answer-blocks";
import { BLOCKS } from "../../wire/answer-blocks";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone } from "../corrections/deletions";
import { hiddenSourcesNow } from "../corrections/hidden-sources";
import { hiddenIdsIn } from "../index/hidden-source-reads";
import {
  hasVoiceDeletionScope,
  isVoiceTurnDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
import { inputsOf } from "../runs/run";
import { readIndex } from "../store/read-index";
import { isEligibleForMatterReview } from "./matter-events";
import { isStepHiddenOf } from "./matter-hidden-sources";
import { matterPeopleOf } from "./matter-steps";
import type { MatterView } from "./matters";

// Host-local rebuildable cache of Matter visual briefings (`LIFE_STATE_DIR/visuals/matters/<matterId>.json`).
// Never exported (`KEPT_OUT`), never mutates append-only `memory/`, and invalidates immediately on any source deletion,
// cut, hidden source, or state change.

export const MATTER_VISUALS_DIR = join(VISUALS_STATE_DIR, "matters");
export const MATTER_VISUAL_PROMPT = "matter-visual.v1";

const CachedMatterVisual = z
  .object({
    generatedAt: z.string().min(1),
    inputHash: z.string().min(1),
    schemaVersion: z.literal(1),
    visual: BLOCKS.visual.body.nullable(),
  })
  .strict();

export type MatterVisualView = Pick<
  MatterView,
  | "goal"
  | "id"
  | "name"
  | "nextStep"
  | "openSteps"
  | "owedTo"
  | "projects"
  | "status"
  | "steps"
  | "waitingOn"
  | "with"
>;

export type MatterVisualStored = Pick<
  MatterNow,
  | "body"
  | "bodySuppressed"
  | "control"
  | "deadline"
  | "lifecycle"
  | "mergedInto"
  | "primary"
  | "sources"
  | "steps"
  | "unknowns"
  | "watch"
>;

export interface MatterEvidenceAudio {
  end: number;
  jobId: string;
  start: number;
}

export interface MatterEvidenceSource extends RawRef {
  audio?: MatterEvidenceAudio;
}

export type TurnClipResolver = (
  jobId: string,
  turnIndex: number
) => Promise<{
  at: string | null;
  audio: MatterEvidenceAudio | null;
  conversationId?: string;
  jobId?: string;
  turnIndex?: number;
} | null>;

/** Predicate matching any Matter source or step that belongs to a hidden source (including channel-less voice turns). */
function hiddenFilterOf(hidden: readonly string[]) {
  if (hidden.length === 0) {
    return () => false;
  }
  const voiceHidden = hidden.includes("voice");
  const ids = readIndex((db) => hiddenIdsIn(db, hidden)) ?? {
    episodes: new Set<string>(),
    observations: new Set<string>(),
    units: new Set<string>(),
  };
  const stepHidden = isStepHiddenOf(hidden, ids);
  return (s: { channel?: string; ref: string }): boolean => {
    if (voiceHidden && parseTurnRef(s.ref) !== null) {
      return true;
    }
    return stepHidden(s);
  };
}

/** Canonical `person:<id>` refs involved in a Matter (via `matterPeopleOf`), excluding deleted person refs. */
function visiblePeopleRefsOf(view: MatterVisualView, d: Deletions): string[] {
  return matterPeopleOf(view)
    .filter((id) => Boolean(id) && !id.startsWith("unknown:"))
    .map((id) => (id.startsWith("person:") ? id : `person:${id}`))
    .filter((ref) => !isGone(ref, d));
}

/** Synchronous visibility decision shared by Matter sources and source-backed steps (fails closed on scoped voice deletions). */
export function isMatterRefVisibleSync(
  s: { at?: string; channel?: string; ref: string },
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow(),
  isHidden = hiddenFilterOf(hidden),
  hasScope = hasVoiceDeletionScope(d),
  scope = hasScope ? voiceDeletionScopeOf(d) : undefined
): boolean {
  if (isGone(s.ref, d) || isCut(s.ref, d) || isHidden(s)) {
    return false;
  }
  const turn = parseTurnRef(s.ref);
  if (turn) {
    if (
      isVoiceTurnDeleted(
        { at: s.at, jobId: turn.jobId, turnIndex: turn.turnIndex },
        d,
        scope
      )
    ) {
      return false;
    }
    // Fail closed when unit/episode deletions exist and conversationId cannot be established synchronously.
    if (hasScope) {
      return false;
    }
  }
  return true;
}

/** `isMatterRefVisibleSync` for many refs, what he deleted and hid read once: with a voice deletion, each read costs tens of milliseconds. */
export function matterRefFilterOf(
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
) {
  const isHidden = hiddenFilterOf(hidden);
  const hasScope = hasVoiceDeletionScope(d);
  const scope = hasScope ? voiceDeletionScopeOf(d) : undefined;
  return (s: Parameters<typeof isMatterRefVisibleSync>[0]) =>
    isMatterRefVisibleSync(s, d, hidden, isHidden, hasScope, scope);
}

/**
 * Synchronous privacy filter for Matter sources: enforces `isGone`, `isCut`, hidden-source filtering (including
 * channel-less voice turns when `voice` is hidden), and fails closed on voice-turn refs whenever `d` holds a
 * unit/episode deletion scope whose conversation match cannot be verified synchronously.
 */
export function visibleRawSourcesSyncOf(
  stored: MatterVisualStored | null | undefined,
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
): RawRef[] {
  if (!stored) {
    return [];
  }
  return sourcesOfMatter(stored).filter(matterRefFilterOf(d, hidden));
}

/**
 * Async privacy filter for Matter steps (matching `resolveVisibleMatterSourcesOf`): removes deleted, cut, hidden
 * (including channel-less voice turns), and conversation/episode-deleted voice-turn steps (failing closed if clip
 * lookup fails while a voice deletion scope exists).
 */
export async function filterVisibleMatterStepsOf<
  S extends { at?: string; channel?: string; ref: string },
>(
  steps: readonly S[],
  {
    d = deletionsNow(),
    hidden = hiddenSourcesNow(),
    resolveTurnClip = readTurnClip,
  }: {
    d?: Deletions;
    hidden?: readonly string[];
    resolveTurnClip?: TurnClipResolver;
  } = {}
): Promise<S[]> {
  const isHidden = hiddenFilterOf(hidden);
  const hasScope = hasVoiceDeletionScope(d);
  const scope = hasScope ? voiceDeletionScopeOf(d) : undefined;
  const out: S[] = [];
  for (const s of steps) {
    if (isGone(s.ref, d) || isCut(s.ref, d) || isHidden(s)) {
      continue;
    }
    const turn = parseTurnRef(s.ref);
    if (!turn) {
      out.push(s);
      continue;
    }
    if (
      isVoiceTurnDeleted(
        { at: s.at, jobId: turn.jobId, turnIndex: turn.turnIndex },
        d,
        scope
      )
    ) {
      continue;
    }
    if (!hasScope) {
      out.push(s);
      continue;
    }
    let clip: Awaited<ReturnType<TurnClipResolver>> | undefined;
    try {
      clip = await resolveTurnClip(turn.jobId, turn.turnIndex);
    } catch {
      clip = undefined;
    }
    if (!clip) {
      continue;
    }
    if (
      isVoiceTurnDeleted(
        {
          at: clip.at ?? s.at,
          conversationId: clip.conversationId,
          jobId: clip.jobId ?? turn.jobId,
          turnIndex: clip.turnIndex ?? turn.turnIndex,
        },
        d,
        scope
      )
    ) {
      continue;
    }
    out.push(s);
  }
  return out;
}

/** Visible undeleted, unhidden, uncut sources formatted for Matter visual generation and cache hashing. */
function visibleSourcesOf(
  stored: MatterVisualStored | null | undefined,
  d: Deletions,
  hidden: readonly string[] = hiddenSourcesNow()
) {
  return visibleRawSourcesSyncOf(stored, d, hidden)
    .slice(-12)
    .map((s) => ({
      at: s.at,
      channel: s.channel ?? null,
      quote: s.quote ?? null,
      ref: s.ref,
    }));
}

/**
 * Shared async privacy filter + voice audio enrichment for `read_matter` (`Matter.sources`).
 * Rejects hidden/deleted/cut sources (including channel-less voice turns when `voice` is hidden) before any clip
 * fetch, verifies scoped voice deletions via `isVoiceTurnDeleted` (failing closed if scope cannot be established),
 * and attaches optional `audio` for up to `maxAudioClips` newest visible voice-turn sources.
 */
export async function resolveVisibleMatterSourcesOf(
  stored: MatterVisualStored | null | undefined,
  {
    d = deletionsNow(),
    hidden = hiddenSourcesNow(),
    maxAudioClips = 5,
    resolveTurnClip = readTurnClip,
  }: {
    d?: Deletions;
    hidden?: readonly string[];
    maxAudioClips?: number;
    resolveTurnClip?: TurnClipResolver;
  } = {}
): Promise<MatterEvidenceSource[]> {
  if (!stored) {
    return [];
  }
  const isHidden = hiddenFilterOf(hidden);
  const hasScope = hasVoiceDeletionScope(d);
  const scope = hasScope ? voiceDeletionScopeOf(d) : undefined;

  const base = sourcesOfMatter(stored).filter(
    (s) => !isGone(s.ref, d) && !isCut(s.ref, d) && !isHidden(s)
  );

  // Pick the newest `maxAudioClips` voice-turn sources for audio enrichment; if a voice deletion scope exists,
  // verify EVERY voice-turn source so deleted conversation quotes never leak even for older sources.
  const voiceIndices = base
    .map((s, index) => ({ at: s.at, index, turn: parseTurnRef(s.ref) }))
    .filter((item) => item.turn !== null)
    .sort((a, b) => b.at.localeCompare(a.at));
  const audioEligible = new Set(
    voiceIndices.slice(0, maxAudioClips).map((item) => item.index)
  );

  const out: MatterEvidenceSource[] = [];
  for (let i = 0; i < base.length; i += 1) {
    const s = base[i];
    if (!s) {
      continue;
    }
    const turn = parseTurnRef(s.ref);
    if (!turn) {
      out.push(s);
      continue;
    }
    if (
      isVoiceTurnDeleted(
        { at: s.at, jobId: turn.jobId, turnIndex: turn.turnIndex },
        d,
        scope
      )
    ) {
      continue;
    }
    const wantsClip = hasScope || audioEligible.has(i);
    if (!wantsClip) {
      out.push(s);
      continue;
    }
    let clip: Awaited<ReturnType<TurnClipResolver>> | undefined;
    try {
      clip = await resolveTurnClip(turn.jobId, turn.turnIndex);
    } catch {
      clip = undefined;
    }
    if (!clip) {
      // Fail closed when a voice deletion scope exists and conversation/clip scope cannot be established.
      if (hasScope) {
        continue;
      }
      out.push(s);
      continue;
    }
    if (
      isVoiceTurnDeleted(
        {
          at: clip.at ?? s.at,
          conversationId: clip.conversationId,
          jobId: clip.jobId ?? turn.jobId,
          turnIndex: clip.turnIndex ?? turn.turnIndex,
        },
        d,
        scope
      )
    ) {
      continue;
    }
    if (audioEligible.has(i) && clip.audio) {
      out.push({ ...s, audio: clip.audio });
    } else {
      out.push(s);
    }
  }
  return out;
}

/** Visible undeleted, unhidden, uncut steps of a MatterView (applying the same voice-deletion guard as sources). */
function visibleStepsOf(
  view: MatterVisualView,
  d: Deletions,
  hidden: readonly string[] = hiddenSourcesNow()
) {
  return view.steps
    .filter(matterRefFilterOf(d, hidden))
    .slice(-15)
    .map((s) => ({
      day: s.day,
      ending: s.ending
        ? {
            by: s.ending.by,
            dropped: "dropped" in s.ending && s.ending.dropped === true,
            why:
              s.ending.by === "record"
                ? s.ending.why
                : s.ending.by === "link"
                  ? s.ending.quote
                  : null,
          }
        : null,
      kind: s.kind,
      ref: s.ref,
      text: s.text,
      when: s.when ?? null,
    }));
}

/** Bare refs already present on the visible Matter that may appear in `visual.refs`. */
export function allowedMatterRefsOf(
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
): string[] {
  const refs = new Set<string>();
  for (const s of visibleSourcesOf(stored, d, hidden)) {
    refs.add(s.ref);
  }
  for (const s of visibleStepsOf(view, d, hidden)) {
    refs.add(s.ref);
  }
  for (const personRef of visiblePeopleRefsOf(view, d)) {
    refs.add(personRef);
  }
  for (const id of view.projects) {
    if (id.length === 0) {
      continue;
    }
    const projectRef = id.startsWith("project:") ? id : `project:${id}`;
    if (!isGone(projectRef, d)) {
      refs.add(projectRef);
    }
  }
  return [...refs];
}

/**
 * One canonical visible input for a Matter's visual briefing.
 * Excludes `told` (conversation stays native) and filters hidden/deleted/cut sources so deleted or hidden prose
 * can never enter the prompt or survive in cache.
 */
export function matterVisualInputOf(
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
) {
  const body =
    stored?.body !== undefined &&
    stored.body.length > 0 &&
    stored.bodySuppressed !== true
      ? stored.body
      : null;
  return {
    body,
    control: stored?.control ?? "life",
    deadline: stored?.deadline ?? null,
    goal: view.goal?.text ?? null,
    id: view.id,
    lifecycle: stored?.lifecycle ?? "open",
    name: view.name,
    nextStep: view.nextStep
      ? {
          context: view.nextStep.context ?? null,
          kind: view.nextStep.kind,
          text: view.nextStep.text,
          waitsOn: view.nextStep.waitsOn ?? null,
        }
      : null,
    people: visiblePeopleRefsOf(view, d),
    sources: visibleSourcesOf(stored, d, hidden),
    status: view.status,
    steps: visibleStepsOf(view, d, hidden),
    unknowns: stored?.unknowns ?? [],
    watch: stored?.watch
      ? {
          expects: stored.watch.expects,
          until: stored.watch.until ?? null,
          who: stored.watch.who ?? null,
        }
      : null,
  };
}

/** Stable fingerprint of prompt + canonical visible Matter state. */
export const matterVisualInputHashOf = (
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
) =>
  inputsOf(MATTER_VISUAL_PROMPT, matterVisualInputOf(stored, view, d, hidden));

/** Whether a Matter is eligible for visual generation (open, not suppressed, non-trivial). */
export function isMatterVisualEligible(
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
): boolean {
  if (!stored || !isEligibleForMatterReview(stored) || stored.bodySuppressed) {
    return false;
  }
  if (view.status === "done" || view.status === "dormant") {
    return false;
  }
  const visibleSteps = visibleStepsOf(view, d, hidden);
  if (view.steps.length > 0 && visibleSteps.length === 0) {
    return false;
  }
  const visibleSources = visibleSourcesOf(stored, d, hidden);
  return (
    Boolean(stored.body?.trim()) ||
    stored.watch !== undefined ||
    (stored.unknowns?.length ?? 0) > 0 ||
    visibleSteps.length >= 2 ||
    visibleSources.length >= 2
  );
}

/** Verifies a generated or cached visual is still eligible, matches `inputHash`, and cites only currently visible refs. */
export function canPublishMatterVisual(
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  inputHash: string,
  visual: VisualBody | null,
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
): boolean {
  if (!isMatterVisualEligible(stored, view, d, hidden)) {
    return false;
  }
  if (matterVisualInputHashOf(stored, view, d, hidden) !== inputHash) {
    return false;
  }
  if (visual?.refs && visual.refs.length > 0) {
    const allowed = new Set(allowedMatterRefsOf(stored, view, d, hidden));
    for (const raw of visual.refs) {
      const bare = raw.startsWith("life:") ? raw.slice(5) : raw;
      if (isGone(bare, d) || isCut(bare, d) || !allowed.has(bare)) {
        return false;
      }
    }
  }
  return true;
}

/** Reads the cached visual entry if present, eligible, and fresh for current visible state, deletions, and hidden sources. */
export function readCachedMatterVisualEntry(
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  d: Deletions = deletionsNow(),
  dir = MATTER_VISUALS_DIR,
  hidden: readonly string[] = hiddenSourcesNow()
): { visual: VisualBody | null } | undefined {
  if (!isMatterVisualEligible(stored, view, d, hidden)) {
    return undefined;
  }
  try {
    const raw = JSON.parse(
      readFileSync(join(dir, `${view.id}.json`), "utf8")
    ) as unknown;
    const parsed = CachedMatterVisual.safeParse(raw);
    if (!parsed.success) {
      return undefined;
    }
    if (
      !canPublishMatterVisual(
        stored,
        view,
        parsed.data.inputHash,
        parsed.data.visual,
        d,
        hidden
      )
    ) {
      return undefined;
    }
    return { visual: parsed.data.visual };
  } catch {
    return undefined;
  }
}

/** Reads the validated cached `VisualBody` for a Matter, or `null` if none/stale/ineligible/suppressed. */
export const readCachedMatterVisual = (
  stored: MatterVisualStored | null | undefined,
  view: MatterVisualView,
  d: Deletions = deletionsNow(),
  dir = MATTER_VISUALS_DIR,
  hidden: readonly string[] = hiddenSourcesNow()
): VisualBody | null =>
  readCachedMatterVisualEntry(stored, view, d, dir, hidden)?.visual ?? null;

/** Atomically writes a cached Matter visual (`visual` or explicit `null` when plain text won). */
export function writeCachedMatterVisual(
  id: string,
  inputHash: string,
  visual: VisualBody | null,
  now: Date,
  dir = MATTER_VISUALS_DIR
): void {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${id}.json`);
  const tmp = `${target}.${process.pid}.${now.getTime()}.tmp`;
  const payload = {
    generatedAt: now.toISOString(),
    inputHash,
    schemaVersion: 1 as const,
    visual,
  };
  writeFileSync(tmp, `${JSON.stringify(payload)}\n`, "utf8");
  renameSync(tmp, target);
}
