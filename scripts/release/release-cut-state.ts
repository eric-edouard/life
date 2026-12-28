import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

const JSON_INDENT = 2;
const RELEASE_DIR_NAME = "life-release";
const PENDING_FILE = "pending.json";
const SPECULATIVE_FILE = "speculative.json";
const PROMOTION_PAUSED_FILE = "life-promotion-paused";
const RELEASE_PAUSE_MARKER = "paused-promotion";
const PROMOTION_STATE_FILE = "life-promotion.json";

const PendingReleaseSchema = z.strictObject({
  awaitingApproval: z.boolean().optional(),
  awaitingTestFlight: z.boolean().optional(),
  changesFile: z.string().min(1),
  commit: z.string().min(1),
  completedAt: z.string().min(1).optional(),
  header: z.string().min(1),
  launchedAt: z.string().min(1),
  previous: z.string().min(1).optional(),
  pushUncertain: z.boolean().optional(),
  reusedSpeculative: z.boolean().optional(),
  /** Its TestFlight enqueue threw: what was done about it. Each half is retried alone until it worked. */
  testFlightRepair: z
    .strictObject({
      isAgentStarted: z.boolean(),
      isMailed: z.boolean(),
      launches: z.number().int().nonnegative(),
    })
    .optional(),
  thread: z.string().min(1).optional(),
  tokenHash: z.string().min(1).optional(),
  version: z.string().min(1),
});

const ReleasePauseMarkerSchema = z.object({
  notifiedAttempt: z.number().optional(),
  version: z.string().min(1),
});

const PromotionPhaseSchema = z.object({
  phase: z.enum([
    "idle",
    "approval",
    "hosted",
    "local",
    "repairing",
    "escalated",
  ]),
});

const SpeculativeReleaseSchema = z.strictObject({
  auditReceiptHash: z.string(),
  authorizedAt: z.string().min(1),
  candidate: z.string().regex(/^[0-9a-f]{40}$/u),
  changesFile: z.string().min(1).optional(),
  completedAt: z.string().min(1).optional(),
  header: z.string().min(1),
  intendedVersion: z.string().regex(/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u),
  notesPath: z.string().min(1),
  notesSha256: z.string(),
  previous: z.string().min(1).optional(),
  rcTag: z
    .string()
    .regex(
      /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0-rc\.[0-9a-f]{8}(?:-[1-9]\d*)?$/u
    ),
  thread: z.string().min(1).optional(),
  tokenHash: z.string().min(1).optional(),
  verifierReceiptHash: z.string(),
});

export type PendingRelease = z.infer<typeof PendingReleaseSchema>;
export type SpeculativeRelease = z.infer<typeof SpeculativeReleaseSchema>;
export type ReleasePauseMarker = z.infer<typeof ReleasePauseMarkerSchema>;
export type PauseStatus = "already-paused" | "paused";

export const releaseDirOf = (common: string): string =>
  join(common, RELEASE_DIR_NAME);
export const pendingPathOf = (common: string): string =>
  join(releaseDirOf(common), PENDING_FILE);
export const speculativePathOf = (common: string): string =>
  join(releaseDirOf(common), SPECULATIVE_FILE);
export const promotionPausedPathOf = (common: string): string =>
  join(common, PROMOTION_PAUSED_FILE);
export const releasePauseMarkerPathOf = (common: string): string =>
  join(releaseDirOf(common), RELEASE_PAUSE_MARKER);

export const assertReleaseReady = async (io: {
  common: string;
  cwd: string;
}): Promise<void> => {
  const { cwd, common } = io;
  if (gitOut(cwd, ["status", "--porcelain"]) !== "") {
    throw new Error("Release requires a clean working tree");
  }

  if (
    await Bun.file(join(common, "life-publication-production.json")).exists()
  ) {
    throw new Error("Production write needs reconciliation before release");
  }
  const file = Bun.file(join(common, PROMOTION_STATE_FILE));
  if (
    (await file.exists()) &&
    !PromotionPhaseSchema.safeParse(await file.json()).success
  ) {
    throw new Error("a promotion is running, try again after it lands");
  }
};

export const readPending = async (
  common: string
): Promise<PendingRelease | undefined> => {
  const file = Bun.file(pendingPathOf(common));
  if (!(await file.exists())) {
    return undefined;
  }
  const parsed = PendingReleaseSchema.safeParse(await file.json());
  if (!parsed.success) {
    throw new Error("Pending release state is corrupted");
  }
  return parsed.data;
};

export const writePending = async (
  common: string,
  state: PendingRelease
): Promise<void> => {
  await mkdir(releaseDirOf(common), { recursive: true });
  const path = pendingPathOf(common);
  await writeFile(
    `${path}.tmp`,
    `${JSON.stringify(state, undefined, JSON_INDENT)}\n`
  );
  await rename(`${path}.tmp`, path);
};

export const readSpeculative = async (
  common: string
): Promise<SpeculativeRelease | undefined> => {
  const file = Bun.file(speculativePathOf(common));
  if (!(await file.exists())) {
    return undefined;
  }
  try {
    const parsed = SpeculativeReleaseSchema.safeParse(await file.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

export const writeSpeculative = async (
  common: string,
  state: SpeculativeRelease
): Promise<void> => {
  await mkdir(releaseDirOf(common), { recursive: true });
  const path = speculativePathOf(common);
  await writeFile(
    `${path}.tmp`,
    `${JSON.stringify(state, undefined, JSON_INDENT)}\n`
  );
  await rename(`${path}.tmp`, path);
};

export const clearSpeculative = async (common: string): Promise<void> => {
  await rm(speculativePathOf(common), { force: true });
};

export const clearAwaitingTestFlight = async (
  common: string,
  pending: PendingRelease
): Promise<void> => {
  const {
    awaitingApproval: _approved,
    awaitingTestFlight: _cleared,
    testFlightRepair: _settled,
    ...rest
  } = pending;
  await writePending(common, rest);
};

export const readReleasePauseMarker = async (
  common: string
): Promise<ReleasePauseMarker | undefined> => {
  const file = Bun.file(releasePauseMarkerPathOf(common));
  if (!(await file.exists())) {
    return undefined;
  }
  try {
    const parsed = ReleasePauseMarkerSchema.safeParse(
      JSON.parse(await file.text())
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

export const writeReleasePauseMarker = async (
  common: string,
  marker: ReleasePauseMarker
): Promise<void> => {
  const path = releasePauseMarkerPathOf(common);
  await writeFile(`${path}.tmp`, JSON.stringify(marker));
  await rename(`${path}.tmp`, path);
};

export const clearReleasePause = async (common: string): Promise<void> => {
  await rm(promotionPausedPathOf(common), { force: true });
  await rm(releasePauseMarkerPathOf(common), { force: true });
};

/** Pauses promotion before pushing a tag, without claiming an owner-set pause. */
export const pausePromotionForRelease = async (
  common: string,
  version: string
): Promise<PauseStatus> => {
  const pausedPath = promotionPausedPathOf(common);
  const existingMarker = await readReleasePauseMarker(common);
  if (await Bun.file(pausedPath).exists()) {
    return existingMarker?.version === version ? "paused" : "already-paused";
  }
  await mkdir(releaseDirOf(common), { recursive: true });
  await writeFile(pausedPath, "");
  await writeReleasePauseMarker(common, { version });
  return "paused";
};
