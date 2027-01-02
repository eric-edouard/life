// Plans which hosted CI check groups must run for an event, diff, and proof-cache hits.
// Single source of truth: delegates all path/scope rules to check-scope.ts, hosted-digest.ts and swift-check-steps.ts.
import { appendFile } from "node:fs/promises";

import { sha256Hex } from "@life/server/src/core/hash";

import { parseScriptArgs } from "../shared/script-cli";
import {
  isDesignFile,
  isNonProductionOnly,
  isSwiftFile,
  NON_IMPORT_EDGES,
  readChangedPaths,
  scopeOf,
} from "./check-scope";
import { scopedHostedSteps } from "./hosted-check";
import type { HostedGroup } from "./hosted-digest";
import { doesAffectHostedGroup, readHostedGroupDigests } from "./hosted-digest";
import { swiftGateStepsOf } from "./swift-check-steps";

interface HostedMatrixEntry {
  concurrencyGroup?: string;
  group: HostedGroup;
  label: string;
  proofKey?: string;
  runner: "ubuntu-24.04" | "xcode-27";
}

interface HostedPlanInput {
  changedFiles?: readonly string[];
  dispatchGroup?: string;
  eventName: string;
  filter?: string;
  proofKeys?: Partial<Record<HostedGroup, string>>;
  ref?: string;
  skipGroups?: readonly string[];
  title?: string;
}

const BRANCH_REF_PREFIX = "refs/heads/";
const PROMOTE_REF_PREFIX = "refs/heads/promote/";
const PROMOTE_BRANCH_PREFIX = "promote/";
const PROTECTED_BRANCH_REFS = new Set([
  "refs/heads/main",
  "refs/heads/production",
]);
const MAC_MAIN_SLOT_GROUP = "mac-slot-main";
const MAC_RELEASE_SLOT_GROUP = "mac-slot-release";
const MAC_PROMOTE_APPLE_SLOT_GROUP = "mac-slot-promote-apple";
const MAC_PROMOTE_PACKAGED_SLOT_GROUP = "mac-slot-promote-packaged";

const isMacRunner = (runner: string): boolean =>
  runner.startsWith("xcode-") || runner.startsWith("macos-");

/** The one-at-a-time group of a promotion or main Mac job. Empty for a branch: GitHub gives it the next free Mac. */
const macConcurrencyGroupOf = ({
  ref,
  runner,
}: {
  ref?: string;
  runner: string;
}): string => {
  if (!isMacRunner(runner)) {
    return "";
  }
  const normalizedRef = ref?.trim() ?? "";
  if (
    normalizedRef.startsWith(PROMOTE_REF_PREFIX) ||
    normalizedRef.startsWith(PROMOTE_BRANCH_PREFIX)
  ) {
    return runner.startsWith("xcode-")
      ? MAC_PROMOTE_APPLE_SLOT_GROUP
      : MAC_PROMOTE_PACKAGED_SLOT_GROUP;
  }
  if (PROTECTED_BRANCH_REFS.has(normalizedRef)) {
    return MAC_MAIN_SLOT_GROUP;
  }
  return "";
};

/** Promotion dispatches (titled or on promote/* refs) always verify in full. */
const isPromotionDispatch = (ref?: string, title?: string): boolean => {
  const normalizedRef = ref?.trim() ?? "";
  return (
    (title ?? "") !== "" ||
    normalizedRef.startsWith(PROMOTE_REF_PREFIX) ||
    normalizedRef.startsWith(PROMOTE_BRANCH_PREFIX)
  );
};

/** Proof reuse on workflow_dispatch is restricted to unfiltered, non-promotion branch dispatches. */
const canReuseDispatchProof = ({
  filter,
  ref,
  title,
}: {
  filter?: string;
  ref?: string;
  title?: string;
}): boolean => {
  if ((filter ?? "") !== "" || isPromotionDispatch(ref, title)) {
    return false;
  }
  const normalizedRef = ref?.trim() ?? "";
  return normalizedRef.startsWith(BRANCH_REF_PREFIX);
};

/** Diff scoping on workflow_dispatch applies only to unfiltered, non-promotion, non-main/production branch dispatches. */
const isScopedBranchDispatch = ({
  filter,
  ref,
  title,
}: {
  filter?: string;
  ref?: string;
  title?: string;
}): boolean =>
  canReuseDispatchProof({ filter, ref, title }) &&
  !PROTECTED_BRANCH_REFS.has(ref?.trim() ?? "");

/** Effective diff base for scoping; empty string means run full checks. */
const scopeBaseOf = ({
  base,
  eventName,
  filter,
  ref,
  title,
}: {
  base?: string;
  eventName: string;
  filter?: string;
  ref?: string;
  title?: string;
}): string => {
  const trimmedBase = base?.trim() ?? "";
  if (!trimmedBase) {
    return "";
  }
  if (eventName === "pull_request") {
    return trimmedBase;
  }
  if (
    eventName === "workflow_dispatch" &&
    isScopedBranchDispatch({ filter, ref, title })
  ) {
    return trimmedBase;
  }
  return "";
};

const ALL_HOSTED_MATRIX: readonly HostedMatrixEntry[] = [
  {
    group: "static",
    label: "Static checks (Linux)",
    runner: "ubuntu-24.04",
  },
  {
    group: "voice",
    label: "Voice tests (Linux)",
    runner: "ubuntu-24.04",
  },
  {
    group: "application",
    label: "Server & script tests (Linux)",
    runner: "ubuntu-24.04",
  },
  {
    group: "apple",
    label: "iOS & macOS Swift checks (macOS)",
    runner: "xcode-27",
  },
];

const NON_PROD_APP_PATTERN =
  /^(?:scripts\/|tools\/|\.githooks\/|apps\/design\/|AGENTS\.md$|CONTRIBUTING\.md$|docs\/(?:operations|builders|architecture)\.md$)/u;

const hasNonProdApplicationTests = (files: string[]): boolean =>
  files.some(
    (file: string): boolean =>
      isDesignFile(file) ||
      NON_PROD_APP_PATTERN.test(file) ||
      Boolean(NON_IMPORT_EDGES[file])
  );

const withMatrixFields = (
  entries: readonly HostedMatrixEntry[],
  {
    proofKeys,
    ref,
  }: {
    proofKeys?: Partial<Record<HostedGroup, string>>;
    ref?: string;
  }
): HostedMatrixEntry[] =>
  entries.map((entry: HostedMatrixEntry): HostedMatrixEntry => {
    const proofKey = proofKeys?.[entry.group];
    const concurrencyGroup = macConcurrencyGroupOf({
      ref,
      runner: entry.runner,
    });
    return {
      ...entry,
      ...(concurrencyGroup !== "" ? { concurrencyGroup } : {}),
      ...(proofKey !== undefined && proofKey !== "" ? { proofKey } : {}),
    };
  });

const planPullRequestMatrix = (
  files: string[],
  skipSet: ReadonlySet<string>
): HostedMatrixEntry[] => {
  const scope = scopeOf(files);
  if (!scope) {
    return ALL_HOSTED_MATRIX.filter(
      (entry: HostedMatrixEntry): boolean =>
        entry.group === "static" || !skipSet.has(entry.group)
    );
  }
  const isNonProd = isNonProductionOnly(files);
  const shouldRunVoice =
    scope.voice ||
    files.some(
      (file: string): boolean =>
        file.startsWith("apps/voice-server/") ||
        file.startsWith("packages/voice-db/")
    );
  const shouldRunApple =
    files.some((file: string): boolean => isSwiftFile(file)) ||
    Object.keys(swiftGateStepsOf(files, false, "darwin")).length > 0;
  const shouldRunApplication = isNonProd
    ? hasNonProdApplicationTests(files)
    : files.some((file: string): boolean =>
        doesAffectHostedGroup("application", file)
      );

  const needed = new Set<HostedGroup>(["static"]);
  if (shouldRunVoice && !skipSet.has("voice")) {
    needed.add("voice");
  }
  if (shouldRunApplication && !skipSet.has("application")) {
    needed.add("application");
  }
  if (shouldRunApple && !skipSet.has("apple")) {
    needed.add("apple");
  }
  return ALL_HOSTED_MATRIX.filter((entry: HostedMatrixEntry): boolean =>
    needed.has(entry.group)
  );
};

// What a Windows host runs or packs: a branch run touching these gets the Windows install proof (windows-codex.yml).
const WINDOWS_PATHS =
  /^(?:apps\/server\/src\/host\/(?:windows|bridges|platform|health|connector|remote-control|updates|status)\/|apps\/server\/src\/host\/http\/(?:channel-events|computer-screen|event|owner-request-events)[^/]*$|apps\/server\/src\/core\/(?:chrome|windows-powershell|platform|helper-environment|paths|lock|process-start)\.ts$|apps\/server\/src\/agent-service\/runtimes\/(?:send-guard|tool-guard|t3\/)|apps\/server\/src\/models\/providers\/codex\/codex-|apps\/(?:voice-identity|windows-screen)\/|apps\/server\/src\/sources\/shared\/networks\.ts$|scripts\/packaging\/(?:bundled-tools|telegram-app|windows|check-windows-)|scripts\/e2e\/(?:fake-models\.ts$|windows-)|\.github\/workflows\/windows-(?:codex|t3-stage)\.yml$|bun\.lock$)/u;

const dispatchGroupOf = (dispatchGroup?: string): string => {
  const trimmed = dispatchGroup?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : "all";
};

/** Whether this Life CI dispatch runs the Windows install proof: promotion and full runs always, a scoped branch run
 * only when it touches Windows, a filtered run never. Push and pull request events don't run it. */
const isWindowsCheckPlanned = ({
  changedFiles,
  dispatchGroup,
  eventName,
  filter,
}: HostedPlanInput): boolean => {
  const requested = dispatchGroupOf(dispatchGroup);
  if (eventName !== "workflow_dispatch" || (filter ?? "") !== "") {
    return false;
  }
  if (requested === "windows") {
    return true;
  }
  return (
    (requested === "all" || requested === "all-without-apple") &&
    (changedFiles === undefined ||
      changedFiles.some((file: string): boolean => WINDOWS_PATHS.test(file)))
  );
};

// What a Mac packaged build or onboarding change touches: promotion always runs `mac-packaged`, and scoped
// branch dispatches touching these paths run it too without slowing main landings.
const MAC_PACKAGED_PATHS =
  /^(?:apps\/mac\/|apps\/server\/src\/host\/(?:platform|health|connector|updates|processes|bridges|messaging|setup|status)\/|apps\/server\/src\/host\/http\/(?:(?:channel-events|event|owner-request-events)[^/]*|status-reads\.ts)$|apps\/server\/src\/core\/(?:git|helper-environment|paths|pinned|platform|lock|proc)\.ts$|apps\/server\/src\/models\/providers\/codex\/codex-|apps\/voice-server\/scripts\/build-server\.ts$|scripts\/packaging\/(?:app|bundled-tools|embedded-t3|google-client|helper|reporting-flags|rollback-shape|telegram-app)|scripts\/release\/(?:release|check-mac-)|scripts\/e2e\/(?:clean-env|packaged-homeserver|packaged-onboarding|pair-fixture)\.ts$|\.github\/workflows\/(?:portable|release)\.yml$|bun\.lock$)/u;

/** Whether this Life CI dispatch runs the Mac packaged onboarding & Codex proof (`mac-packaged` job):
 * promotion and full runs always, `mac-e2e` dispatch always, scoped branch runs only when Mac packaging/onboarding
 * paths change, filtered/push/PR runs never. */
const isMacPackagedPlanned = ({
  changedFiles,
  dispatchGroup,
  eventName,
  filter,
  ref,
  title,
}: HostedPlanInput): boolean => {
  const requested = dispatchGroupOf(dispatchGroup);
  if (eventName !== "workflow_dispatch" || (filter ?? "") !== "") {
    return false;
  }
  if (requested === "mac-e2e") {
    return true;
  }
  if (requested !== "all" && requested !== "all-without-apple") {
    return false;
  }
  if (isPromotionDispatch(ref, title)) {
    return true;
  }
  return (
    changedFiles === undefined ||
    changedFiles.some((file: string): boolean => MAC_PACKAGED_PATHS.test(file))
  );
};

/** Selects the hosted matrix entries required for a workflow event, diff, and proof-cache hits. */
const planHostedMatrix = ({
  changedFiles,
  proofKeys,
  dispatchGroup,
  eventName,
  filter,
  ref,
  skipGroups = [],
  title,
}: HostedPlanInput): HostedMatrixEntry[] => {
  const fieldOptions = { proofKeys, ref };
  if (eventName === "workflow_dispatch") {
    const requested = dispatchGroupOf(dispatchGroup);
    if (requested === "windows" || requested === "mac-e2e") {
      return [];
    }
    const selected =
      requested === "all"
        ? ALL_HOSTED_MATRIX
        : requested === "all-without-apple"
          ? ALL_HOSTED_MATRIX.filter(
              (entry: HostedMatrixEntry): boolean => entry.group !== "apple"
            )
          : ALL_HOSTED_MATRIX.filter((entry: HostedMatrixEntry): boolean =>
              requested === "linux"
                ? !isMacRunner(entry.runner)
                : entry.group === requested
            );
    if (selected.length === 0) {
      throw new Error(`Unknown dispatch group: ${requested}`);
    }
    // A filter runs one Bun test file: only the application and voice groups run it (`selectSteps`).
    const runsFilter = (entry: HostedMatrixEntry): boolean =>
      entry.group === "application" || entry.group === "voice";
    if ((filter ?? "") !== "") {
      const filtered = selected.filter(runsFilter);
      if (filtered.length === 0) {
        throw new Error(
          `a filter runs one Bun test file, only in the application or voice group, not ${requested}`
        );
      }
      return withMatrixFields(filtered, fieldOptions);
    }
    const skipSet = canReuseDispatchProof({ filter, ref, title })
      ? new Set(skipGroups.filter(Boolean))
      : new Set<string>();
    const planned = selected.filter(
      (entry: HostedMatrixEntry): boolean =>
        entry.group === "static" || !skipSet.has(entry.group)
    );
    return withMatrixFields(planned, fieldOptions);
  }

  // A push to main only refreshes main's Swift build cache. Nobody waits on it; promotion verifies in full.
  if (eventName === "push") {
    return withMatrixFields(
      ALL_HOSTED_MATRIX.filter(
        (entry: HostedMatrixEntry): boolean => entry.group === "apple"
      ),
      fieldOptions
    );
  }

  if (eventName !== "pull_request" || changedFiles === undefined) {
    return withMatrixFields(ALL_HOSTED_MATRIX, fieldOptions);
  }

  const files = changedFiles.filter(Boolean);
  if (files.length === 0) {
    return withMatrixFields(ALL_HOSTED_MATRIX, fieldOptions);
  }

  const skipSet =
    (filter ?? "") === ""
      ? new Set(skipGroups.filter(Boolean))
      : new Set<string>();
  return withMatrixFields(planPullRequestMatrix(files, skipSet), fieldOptions);
};

const BASE_PREFIX_LENGTH = 8;

// Swift gates compare their inventories against the merge base. Run them on every inventory edit.
const APPLE_BASELINE =
  /^scripts\/gates\/(?:swiftlint|swift-ast|periphery)-baseline\.json$/u;

interface ProofKeyPlan {
  full: Partial<Record<HostedGroup, string>>;
  save: Partial<Record<HostedGroup, string>>;
}

interface ProofKeyOptions {
  filter?: string;
  ref?: string;
  title?: string;
}

const fullProofKeysForDigests = async (
  digests: Record<HostedGroup, string>
): Promise<Partial<Record<HostedGroup, string>>> => {
  const fullSteps = await scopedHostedSteps("apple", "", [], "darwin");
  const fullAppleScope = sha256Hex(
    JSON.stringify(fullSteps.map((step) => step.name))
  );
  return {
    apple: `hosted-proof-v2-apple-${digests.apple}-${fullAppleScope}`,
    application: `hosted-proof-v1-application-${digests.application}-full`,
    voice: `hosted-proof-v1-voice-${digests.voice}-full`,
  };
};

// Scoped runs namespace every saved proof key under `-scoped-` (or `pr-`) so a scoped run can never
// write a key that a later full run could reuse as full proof; `full` carries read-only fallback lookup keys.
const proofKeyPlanOf = async (
  digests: Record<HostedGroup, string> | undefined,
  eventName: string,
  base: string,
  changedFiles?: readonly string[],
  options?: ProofKeyOptions
): Promise<ProofKeyPlan> => {
  const isPr = eventName === "pull_request";
  if (
    !digests ||
    (isPr && (!(base && changedFiles) || changedFiles.length === 0))
  ) {
    return { full: {}, save: {} };
  }
  const effectiveBase = scopeBaseOf({
    base,
    eventName,
    filter: options?.filter,
    ref: options?.ref,
    title: options?.title,
  });
  const files = changedFiles?.filter(Boolean) ?? [];
  const isScoped = effectiveBase !== "" && files.length > 0;
  const fullKeys = await fullProofKeysForDigests(digests);
  if (!isScoped) {
    return { full: {}, save: fullKeys };
  }
  const hasAppleBaseline = files.some((path) => APPLE_BASELINE.test(path));
  const steps = await scopedHostedSteps(
    "apple",
    effectiveBase,
    files,
    "darwin"
  );
  const appleScope = sha256Hex(JSON.stringify(steps.map((step) => step.name)));
  const scopePrefix = isPr ? "pr" : "scoped";
  const scopeTag = `${scopePrefix}-${effectiveBase.slice(0, BASE_PREFIX_LENGTH)}`;
  return {
    full: {
      ...(hasAppleBaseline ? {} : { apple: fullKeys.apple }),
      application: fullKeys.application,
      voice: fullKeys.voice,
    },
    save: {
      ...(hasAppleBaseline
        ? {}
        : {
            apple: `hosted-proof-v2-apple-${digests.apple}-scoped-${appleScope}`,
          }),
      application: `hosted-proof-v1-application-${digests.application}-${scopeTag}`,
      voice: `hosted-proof-v1-voice-${digests.voice}-${scopeTag}`,
    },
  };
};

// Other groups can use --changed=<base>.
const proofKeysOf = async (
  digests: Record<HostedGroup, string> | undefined,
  eventName: string,
  base: string,
  changedFiles?: readonly string[],
  options?: ProofKeyOptions
): Promise<Partial<Record<HostedGroup, string>>> =>
  (await proofKeyPlanOf(digests, eventName, base, changedFiles, options)).save;

const CLI_OPTIONS = {
  options: {
    base: { type: "string" },
    event: { type: "string" },
    filter: { type: "string" },
    "github-output": { type: "string" },
    group: { type: "string" },
    head: { type: "string" },
    mode: { type: "string" },
    ref: { type: "string" },
    "skip-groups": { type: "string" },
    title: { type: "string" },
  },
  usage:
    "Usage: bun scripts/gates/hosted-plan.ts --event <name> [--mode digests|matrix] [--group <group>] [--ref <ref>] [--title <title>] [--filter <path>] [--base <sha>] [--head <sha>] [--skip-groups <csv>] [--github-output <path>]",
} as const;

const reusedGroupsOf = (
  input: HostedPlanInput,
  matrix: readonly HostedMatrixEntry[]
): string[] => {
  const isReusable =
    input.eventName === "pull_request" ||
    (input.eventName === "workflow_dispatch" &&
      canReuseDispatchProof({
        filter: input.filter,
        ref: input.ref,
        title: input.title,
      }));
  if (!isReusable) {
    return [];
  }
  const plannedGroups = new Set<string>(matrix.map((entry) => entry.group));
  return (input.skipGroups ?? []).filter(
    (group: string): boolean => group !== "static" && !plannedGroups.has(group)
  );
};

const writeDigestsOutput = async (
  outputPath: string,
  effectiveScopeBase: string,
  keyPlan: ProofKeyPlan
): Promise<void> => {
  if (!outputPath) {
    return;
  }
  const keys = keyPlan.save;
  await appendFile(
    outputPath,
    `${[
      `scope_base=${effectiveScopeBase}`,
      `voice_key=${keys.voice ?? ""}`,
      `voice_full_key=${keyPlan.full.voice ?? ""}`,
      `application_key=${keys.application ?? ""}`,
      `application_full_key=${keyPlan.full.application ?? ""}`,
      `apple_key=${keys.apple ?? ""}`,
      `apple_full_key=${keyPlan.full.apple ?? ""}`,
    ].join("\n")}\n`
  );
};

const writePlanOutput = async (
  outputPath: string,
  planInput: HostedPlanInput,
  matrix: HostedMatrixEntry[]
): Promise<void> => {
  if (!outputPath) {
    return;
  }
  const hasStatic = matrix.some(
    (entry: HostedMatrixEntry): boolean => entry.group === "static"
  );
  const checkMatrix = matrix.filter(
    (entry: HostedMatrixEntry): boolean => entry.group !== "static"
  );
  const macPackaged = isMacPackagedPlanned(planInput);
  // Promotions run `apple` (xcode-27) and `mac-packaged` (macos-26) in separate pools so they run concurrently.
  const macPackagedConcurrency = macConcurrencyGroupOf({
    ref: planInput.ref,
    runner: "macos-26",
  });
  await appendFile(
    outputPath,
    `${[
      `matrix=${JSON.stringify(checkMatrix)}`,
      `all_matrix=${JSON.stringify(matrix)}`,
      `has_static=${hasStatic ? "true" : "false"}`,
      `has_jobs=${checkMatrix.length > 0 ? "true" : "false"}`,
      `windows=${isWindowsCheckPlanned(planInput)}`,
      `mac_packaged=${macPackaged}`,
      `mac_packaged_concurrency=${macPackagedConcurrency}`,
    ].join("\n")}\n`
  );
};

const runCli = async (): Promise<void> => {
  const { values } = parseScriptArgs(CLI_OPTIONS);
  const eventName = values.event?.trim() ?? "";
  if (!eventName) {
    throw new Error("Missing required --event");
  }
  const base = values.base?.trim() ?? "";
  const rawHead = values.head?.trim();
  const head = rawHead !== undefined && rawHead !== "" ? rawHead : "HEAD";
  const outputPath = values["github-output"]?.trim() ?? "";
  const effectiveScopeBase = scopeBaseOf({
    base,
    eventName,
    filter: values.filter,
    ref: values.ref,
    title: values.title,
  });
  const changedFiles = effectiveScopeBase
    ? readChangedPaths(".", `${effectiveScopeBase}...${head}`)
    : undefined;
  const keyPlan = await proofKeyPlanOf(
    readHostedGroupDigests(".", head),
    eventName,
    effectiveScopeBase,
    changedFiles,
    {
      filter: values.filter,
      ref: values.ref,
      title: values.title,
    }
  );

  if (values.mode?.trim() === "digests") {
    await writeDigestsOutput(outputPath, effectiveScopeBase, keyPlan);
    return;
  }

  const skipGroups = (values["skip-groups"] ?? "")
    .split(",")
    .map((item: string): string => item.trim())
    .filter(Boolean);
  const planInput: HostedPlanInput = {
    changedFiles,
    dispatchGroup: values.group,
    eventName,
    filter: values.filter,
    proofKeys: keyPlan.save,
    ref: values.ref,
    skipGroups,
    title: values.title,
  };
  const matrix = planHostedMatrix(planInput);
  await writePlanOutput(outputPath, planInput, matrix);
  const reusedGroups = reusedGroupsOf(planInput, matrix);
  const reusedNote =
    reusedGroups.length > 0 ? ` (reused: ${reusedGroups.join(", ")})` : "";
  process.stdout.write(
    `Planned hosted groups (${eventName}): ${matrix.map((entry) => entry.group).join(", ") || "none"}${reusedNote}\n`
  );
};

if (import.meta.main) {
  await runCli();
}

export type { HostedGroup } from "./hosted-digest";
export type {
  HostedMatrixEntry,
  HostedPlanInput,
  ProofKeyOptions,
  ProofKeyPlan,
};
export {
  ALL_HOSTED_MATRIX,
  canReuseDispatchProof,
  isMacPackagedPlanned,
  isMacRunner,
  isPromotionDispatch,
  isScopedBranchDispatch,
  isWindowsCheckPlanned,
  MAC_MAIN_SLOT_GROUP,
  MAC_PROMOTE_APPLE_SLOT_GROUP,
  MAC_PROMOTE_PACKAGED_SLOT_GROUP,
  MAC_RELEASE_SLOT_GROUP,
  macConcurrencyGroupOf,
  planHostedMatrix,
  proofKeyPlanOf,
  proofKeysOf,
  scopeBaseOf,
};
