// Shared durable TestFlight receipt store (`$COMMON/life-release/testflight.json`) and strict ASC client helpers
// (Pilots-only internal group resolution, build listing, and read-only ASC reconciliation).
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { HOUR, MIN } from "@life/server/src/core/clock";
import { takeOwned, releasePath } from "@life/server/src/core/lock";
import { execOk } from "@life/server/src/core/proc";
import { z } from "zod";

const PILOTS_GROUP_NAME = "Pilots";
const RELEASE_DIR_NAME = "life-release";
const TESTFLIGHT_STATE_FILE = "testflight.json";
const JSON_INDENT = 2;
const MAX_HISTORY = 50;
const MAX_BUILD_BUMPS = 1440;
const MAX_DELIVERY_RETRIES = 3;
const RELEASE_TIMEOUT: number = HOUR / 2;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/u;

// A release build's hop from Pilots to the app's external group; `submittedAt` is set only from Apple's own state.
const ExternalDeliverySchema = z.strictObject({
  alertedAt: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  groupId: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  submittedAt: z.string().min(1).optional(),
  updatedAt: z.string().min(1),
});

const ConfirmedDeliverySchema = z.strictObject({
  adoptedAt: z.string().min(1).optional(),
  appId: z.string().min(1),
  buildId: z.string().min(1),
  buildNumber: z.string().min(1),
  commit: z.string().regex(COMMIT_SHA_RE),
  confirmedAt: z.string().min(1),
  external: ExternalDeliverySchema.optional(),
  groupId: z.string().min(1),
  groupName: z.literal(PILOTS_GROUP_NAME),
  source: z.enum(["auto", "manual"]),
  version: z.string().min(1).optional(),
});

const DeliveryAttemptSchema = z.strictObject({
  alertedAt: z.string().min(1).optional(),
  appId: z.string().min(1).optional(),
  buildId: z.string().min(1).optional(),
  buildNumber: z.string().min(1).optional(),
  commit: z.string().regex(COMMIT_SHA_RE),
  enqueuedAt: z.string().min(1),
  error: z.string().min(1).optional(),
  groupId: z.string().min(1).optional(),
  groupName: z.literal(PILOTS_GROUP_NAME).optional(),
  notes: z.string().optional(),
  previous: z.string().min(1).optional(),
  /** Its "TestFlight repair" agent: when it started, launches tried and the retries it used (testflight-repair.ts). */
  repair: z
    .strictObject({
      launches: z.number(),
      retries: z.number(),
      startedAt: z.string().min(1).optional(),
    })
    .optional(),
  status: z.enum(["queued", "uploading", "uncertain", "failed"]),
  updatedAt: z.string().min(1),
  version: z.string().min(1),
});

const ManualAttemptSchema = z.strictObject({
  appId: z.string().min(1),
  buildId: z.string().min(1).optional(),
  buildNumber: z.string().min(1),
  commit: z.string().regex(COMMIT_SHA_RE),
  dirty: z.boolean(),
  error: z.string().min(1).optional(),
  groupId: z.string().min(1),
  groupName: z.literal(PILOTS_GROUP_NAME),
  notes: z.string().optional(),
  startedAt: z.string().min(1),
  status: z.enum(["uploading", "uncertain", "confirmed", "failed"]),
  updatedAt: z.string().min(1),
});

const TestFlightStateSchema = z.strictObject({
  attempt: DeliveryAttemptSchema.optional(),
  bootstrapBaseline: z
    .strictObject({
      commit: z.string().regex(COMMIT_SHA_RE),
      version: z.string().min(1),
    })
    .optional(),
  confirmed: z.array(ConfirmedDeliverySchema),
  lastConfirmed: ConfirmedDeliverySchema.optional(),
  lastSkipped: z
    .strictObject({
      baselineCommit: z.string().regex(COMMIT_SHA_RE),
      checkedAt: z.string().min(1),
      commit: z.string().regex(COMMIT_SHA_RE),
      version: z.string().min(1),
    })
    .optional(),
  manualAttempts: z.array(ManualAttemptSchema),
});

type ConfirmedDelivery = z.infer<typeof ConfirmedDeliverySchema>;
type ExternalDelivery = z.infer<typeof ExternalDeliverySchema>;
type DeliveryAttempt = z.infer<typeof DeliveryAttemptSchema>;
type ManualAttempt = z.infer<typeof ManualAttemptSchema>;
type TestFlightState = z.infer<typeof TestFlightStateSchema>;

const ProjectConfigSchema = z.object({
  settings: z.object({
    base: z.object({
      DEVELOPMENT_TEAM: z.string().min(1),
      PHONE_BUNDLE_ID: z.string().min(1),
    }),
  }),
});

const AscAppListSchema = z.object({
  data: z.array(
    z.object({
      attributes: z.object({ name: z.string().min(1) }),
      id: z.string().min(1),
    })
  ),
});

const AscGroupListSchema = z.object({
  data: z.array(
    z.object({
      attributes: z.object({
        isInternalGroup: z.boolean().optional(),
        name: z.string().min(1),
      }),
      id: z.string().min(1),
    })
  ),
});

const AscBuildListSchema = z.object({
  data: z.array(
    z.object({
      attributes: z.object({
        expired: z.boolean().optional(),
        processingState: z.string().optional(),
        uploadedDate: z.string().optional(),
        version: z.string().min(1),
      }),
      id: z.string().min(1),
    })
  ),
});

const AscBuildUploadStateSchema = z.union([
  z.string(),
  z.object({ state: z.string().optional() }),
]);

const AscBuildUploadsSchema = z.object({
  data: z.array(
    z.object({
      attributes: z.object({
        cfBundleVersion: z.string().optional(),
        state: AscBuildUploadStateSchema.optional(),
      }),
      id: z.string().min(1),
    })
  ),
});

const AscLinkListSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1) })),
});

type AscRunner = (args: string[], timeoutMs?: number) => Promise<string>;

interface AscBuildRecord {
  expired: boolean;
  id: string;
  processingState: string;
  uploadedDate?: string;
  version: string;
}

interface PilotsTarget {
  appId: string;
  appName: string;
  groupId: string;
  groupName: typeof PILOTS_GROUP_NAME;
}

type AscReconcileResult =
  | { buildId: string; outcome: "confirmed" }
  | { buildId: string; outcome: "valid-not-in-group" }
  | { buildId?: string; detail: string; outcome: "processing" }
  | { buildId?: string; detail: string; outcome: "failed" }
  | { detail: string; outcome: "absent" };

// Enqueueing, manual uploads and reconciliation all update the same receipt.
// A busy signer leaves the publication pending for the next promoter tick.
export async function claimTestFlight(stateDir: string) {
  await mkdir(stateDir, { recursive: true });
  const path = join(stateDir, "testflight.lock");
  const owner = takeOwned(path);
  if (owner === null) return null;
  return {
    [Symbol.dispose]() {
      releasePath(path, owner);
    },
  };
}

const readTestFlightState = async (
  stateDir: string
): Promise<TestFlightState> => {
  const file = Bun.file(join(stateDir, TESTFLIGHT_STATE_FILE));
  if (!(await file.exists())) {
    return { confirmed: [], manualAttempts: [] };
  }
  const parsed = TestFlightStateSchema.safeParse(await file.json());
  if (!parsed.success) {
    throw new Error("TestFlight delivery state is corrupted");
  }
  return parsed.data;
};

const writeTestFlightState = async (
  stateDir: string,
  state: TestFlightState
): Promise<void> => {
  const checked = TestFlightStateSchema.parse(state);
  await mkdir(stateDir, { recursive: true });
  const target = join(stateDir, TESTFLIGHT_STATE_FILE);
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(checked, undefined, JSON_INDENT)}\n`);
  await rename(tmp, target);
};

const appendConfirmedDelivery = (
  confirmed: ConfirmedDelivery[],
  entry: ConfirmedDelivery
): ConfirmedDelivery[] =>
  [
    ...confirmed.filter(
      (item) =>
        !(item.buildNumber === entry.buildNumber && item.appId === entry.appId)
    ),
    entry,
  ].slice(-MAX_HISTORY);

const upsertManualAttempt = (
  attempts: ManualAttempt[],
  entry: ManualAttempt
): ManualAttempt[] =>
  [
    ...attempts.filter(
      (item) =>
        !(item.buildNumber === entry.buildNumber && item.appId === entry.appId)
    ),
    entry,
  ].slice(-MAX_HISTORY);

const knownBuildNumbersOf = (state: TestFlightState): Set<string> => {
  const used = new Set<string>();
  if (state.lastConfirmed !== undefined) {
    used.add(state.lastConfirmed.buildNumber);
  }
  if (state.attempt?.buildNumber !== undefined) {
    used.add(state.attempt.buildNumber);
  }
  for (const entry of state.confirmed) {
    used.add(entry.buildNumber);
  }
  for (const entry of state.manualAttempts) {
    used.add(entry.buildNumber);
  }
  return used;
};

const formatUtcBuildNumber = (date: Date): string => {
  const isoText = date.toISOString();
  return `${isoText.slice(0, 10).replaceAll("-", "")}.${isoText.slice(11, 16).replace(":", "")}`;
};

/**
 * Apple drops a build number's leading zero ("20261221.0641" comes back as "20261221.641"); put it back so Apple's
 * numbers compare equal to the ones Life pinned.
 */
const pinnedBuildNumberOf = (appleNumber: string): string => {
  const match = /^(\d{8})\.(\d{1,4})$/u.exec(appleNumber);
  return match === null
    ? appleNumber
    : `${match[1]}.${(match[2] ?? "").padStart(4, "0")}`;
};

const pickPinnedBuildNumber = (
  now: Date,
  usedBuildNumbers: ReadonlySet<string>
): string => {
  for (let offset = 0; offset < MAX_BUILD_BUMPS; offset += 1) {
    const candidate = formatUtcBuildNumber(
      new Date(now.getTime() + offset * MIN)
    );
    if (!usedBuildNumbers.has(candidate)) {
      return candidate;
    }
  }
  throw new Error("Could not allocate a unique TestFlight build number");
};

const readIosProjectConfig = async (
  sourceDir: string
): Promise<{ bundleId: string; developmentTeam: string }> => {
  const raw = await Bun.file(join(sourceDir, "apps/ios/project.yml")).text();
  const parsed = ProjectConfigSchema.safeParse(Bun.YAML.parse(raw));
  if (!parsed.success) {
    throw new Error(
      `Invalid apps/ios/project.yml in ${sourceDir}: missing PHONE_BUNDLE_ID or DEVELOPMENT_TEAM`
    );
  }
  return {
    bundleId: parsed.data.settings.base.PHONE_BUNDLE_ID,
    developmentTeam: parsed.data.settings.base.DEVELOPMENT_TEAM,
  };
};

const defaultAscRunner: AscRunner = (
  args: string[],
  timeoutMs = RELEASE_TIMEOUT
): Promise<string> => execOk(["asc", ...args], { timeout: timeoutMs });

const ascJson = async <T>(
  runAsc: AscRunner,
  args: string[],
  schema: z.ZodType<T>
): Promise<T> => {
  const raw = await runAsc([...args, "--output", "json"]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: unknown) {
    throw new Error(`Invalid JSON from asc ${args.slice(0, 2).join(" ")}`, {
      cause: error,
    });
  }
  const checked = schema.safeParse(parsed);
  if (!checked.success) {
    throw new Error(
      `Unexpected JSON shape from asc ${args.slice(0, 2).join(" ")}`
    );
  }
  return checked.data;
};

/** Resolves the ASC app and strictly requires a single internal TestFlight group named "Pilots". */
const resolvePilotsTarget = async (
  runAsc: AscRunner,
  bundleId: string
): Promise<PilotsTarget> => {
  const apps = await ascJson(
    runAsc,
    ["apps", "list", "--bundle-id", bundleId],
    AscAppListSchema
  );
  const [app] = apps.data;
  if (app === undefined) {
    throw new Error(
      `no app ${bundleId} in App Store Connect: the owner creates its record once`
    );
  }
  const group = await internalPilotsGroup(runAsc, app.id);
  return {
    appId: app.id,
    appName: app.attributes.name,
    groupId: group.id,
    groupName: PILOTS_GROUP_NAME,
  };
};

const internalPilotsGroup = async (runAsc: AscRunner, appId: string) => {
  const groups = await ascJson(
    runAsc,
    [
      "testflight",
      "groups",
      "list",
      "--app",
      appId,
      "--internal",
      "--paginate",
    ],
    AscGroupListSchema
  );
  const pilotsGroups = groups.data.filter(
    (entry) => entry.attributes.name === PILOTS_GROUP_NAME
  );
  if (pilotsGroups.length !== 1) {
    throw new Error(
      `App ${appId} must have exactly one internal TestFlight group named "${PILOTS_GROUP_NAME}" (found ${pilotsGroups.length})`
    );
  }
  const [group] = pilotsGroups;
  if (group === undefined || group.attributes.isInternalGroup !== true) {
    throw new Error(
      `TestFlight group "${PILOTS_GROUP_NAME}" is not an internal group; refusing external delivery`
    );
  }
  return group;
};

const listAscBuilds = async (
  runAsc: AscRunner,
  appId: string,
  buildNumber?: string
): Promise<AscBuildRecord[]> => {
  const args = [
    "builds",
    "list",
    "--app",
    appId,
    "--platform",
    "IOS",
    "--processing-state",
    "all",
    "--limit",
    "50",
    ...(buildNumber === undefined ? [] : ["--build-number", buildNumber]),
  ];
  const res = await ascJson(runAsc, args, AscBuildListSchema);
  return res.data.map((entry) => ({
    expired: entry.attributes.expired === true,
    id: entry.id,
    processingState: (entry.attributes.processingState ?? "").toUpperCase(),
    uploadedDate: entry.attributes.uploadedDate,
    version: pinnedBuildNumberOf(entry.attributes.version),
  }));
};

const uploadStateOf = (
  state: z.infer<typeof AscBuildUploadStateSchema> | undefined
): string =>
  typeof state === "string"
    ? state.toUpperCase()
    : (state?.state ?? "").toUpperCase();

const isBuildInGroup = async (
  runAsc: AscRunner,
  groupId: string,
  buildId: string
): Promise<boolean> => {
  const links = await ascJson(
    runAsc,
    [
      "testflight",
      "groups",
      "links",
      "view",
      "--group-id",
      groupId,
      "--type",
      "builds",
      "--paginate",
    ],
    AscLinkListSchema
  );
  return links.data.some((item) => item.id === buildId);
};

/** Reconciles one pinned build number against ASC without uploading or mutating anything. */
const reconcileBuildOnAsc = async (
  runAsc: AscRunner,
  target: { appId: string; buildNumber: string; groupId: string }
): Promise<AscReconcileResult> => {
  const builds = await listAscBuilds(runAsc, target.appId, target.buildNumber);
  const matches = builds.filter((item) => item.version === target.buildNumber);
  if (matches.length > 1)
    return { outcome: "failed", detail: "Ambiguous pinned iOS build number" };
  const [matched] = matches;
  if (matched !== undefined) {
    if (matched.expired) {
      return {
        buildId: matched.id,
        detail: `ASC build ${target.buildNumber} (${matched.id}) is expired`,
        outcome: "failed",
      };
    }
    if (matched.processingState === "VALID") {
      return (await isBuildInGroup(runAsc, target.groupId, matched.id))
        ? { buildId: matched.id, outcome: "confirmed" }
        : { buildId: matched.id, outcome: "valid-not-in-group" };
    }
    if (
      matched.processingState === "PROCESSING" ||
      matched.processingState === ""
    ) {
      return {
        buildId: matched.id,
        detail: `ASC build ${target.buildNumber} (${matched.id}) is still processing`,
        outcome: "processing",
      };
    }
    return {
      buildId: matched.id,
      detail: `ASC build ${target.buildNumber} (${matched.id}) ended in state ${matched.processingState}`,
      outcome: "failed",
    };
  }

  const uploads = await ascJson(
    runAsc,
    [
      "builds",
      "uploads",
      "list",
      "--app",
      target.appId,
      "--cf-bundle-version",
      target.buildNumber,
      "--platform",
      "IOS",
    ],
    AscBuildUploadsSchema
  );
  const upload = uploads.data.find(
    (entry) =>
      entry.attributes.cfBundleVersion === undefined ||
      pinnedBuildNumberOf(entry.attributes.cfBundleVersion) ===
        target.buildNumber
  );
  if (upload === undefined) {
    return {
      detail: `Pinned build ${target.buildNumber} was not found in ASC`,
      outcome: "absent",
    };
  }
  const state = uploadStateOf(upload.attributes.state);
  if (state === "FAILED" || state === "INVALID") {
    return {
      buildId: upload.id,
      detail: `ASC build upload ${target.buildNumber} (${upload.id}) ended in state ${state}`,
      outcome: "failed",
    };
  }
  return {
    buildId: upload.id,
    detail: `ASC build upload ${target.buildNumber} (${upload.id}) is in state ${state || "IN_PROGRESS"}`,
    outcome: "processing",
  };
};

// App Store Connect rejects emojis / non-BMP characters in TestFlight whatsNew
// (e.g. "Text for whatsNew contains invalid characters:'[🎉]'").
const sanitizeTestFlightNotes = (notes: string): string =>
  notes
    .replaceAll(/[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]/gu, "")
    .replaceAll(/[\uD800-\uDFFF]/g, "")
    .replaceAll(/[ \t]+\n/g, "\n")
    .replaceAll(/ {2,}/g, " ")
    .trim();

// asc publish can time out after the upload, before assigning the internal group.
// Resume only the distribution step for the receipt's existing iOS build.
export async function finishPilotsDelivery(
  runAsc: AscRunner,
  target: {
    appId: string;
    buildNumber: string;
    groupId: string;
    notes?: string;
  }
): Promise<AscReconcileResult> {
  const result = await reconcileBuildOnAsc(runAsc, target);
  if (result.outcome !== "valid-not-in-group") return result;
  const group = await internalPilotsGroup(runAsc, target.appId);
  if (group.id !== target.groupId || group.id.includes(",")) {
    return {
      outcome: "failed",
      buildId: result.buildId,
      detail: "The pinned internal Pilots group changed",
    };
  }
  const cleanNotes =
    target.notes === undefined ? "" : sanitizeTestFlightNotes(target.notes);
  await runAsc(
    [
      "publish",
      "testflight",
      "--app",
      target.appId,
      "--build",
      result.buildId,
      "--group",
      group.id,
      ...(cleanNotes !== ""
        ? ["--test-notes", cleanNotes, "--locale", "en-US"]
        : []),
    ],
    RELEASE_TIMEOUT
  );
  // A successful CLI exit is not evidence that the group received this build.
  return (await isBuildInGroup(runAsc, group.id, result.buildId))
    ? { outcome: "confirmed", buildId: result.buildId }
    : result;
}

export type {
  AscBuildRecord,
  AscReconcileResult,
  AscRunner,
  ConfirmedDelivery,
  DeliveryAttempt,
  ExternalDelivery,
  ManualAttempt,
  PilotsTarget,
  TestFlightState,
};
export {
  appendConfirmedDelivery,
  COMMIT_SHA_RE,
  defaultAscRunner,
  knownBuildNumbersOf,
  listAscBuilds,
  MAX_DELIVERY_RETRIES,
  PILOTS_GROUP_NAME,
  pickPinnedBuildNumber,
  pinnedBuildNumberOf,
  readIosProjectConfig,
  readTestFlightState,
  isBuildInGroup,
  reconcileBuildOnAsc,
  sanitizeTestFlightNotes,
  RELEASE_DIR_NAME,
  RELEASE_TIMEOUT,
  resolvePilotsTarget,
  upsertManualAttempt,
  writeTestFlightState,
};
