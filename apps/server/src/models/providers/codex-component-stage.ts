import type { CodexDiscoveryRejection } from "./codex-binary";
import { isCodexUnpackError } from "./codex-package";
import { CodexBusyError, isCodexBusyError } from "./codex-use";

const CODEX_COMPONENT_STAGES = [
  "lock",
  "latest",
  "prepare",
  "download",
  "unpack",
  "stage",
  "version",
  "catalog",
  "isolation",
  "preflight",
  "idle",
  "publish",
  "confirm",
  "prune",
] as const;
type CodexComponentStage = (typeof CODEX_COMPONENT_STAGES)[number];

const CODEX_FAILURE_REASONS = [
  "acl",
  "archive",
  "busy",
  "catalog",
  "downgrade",
  "identity",
  "integrity",
  "isolation",
  "network",
  "reused",
  "signature",
  "timeout",
  "unknown",
  "version",
] as const;
type CodexFailureReason = (typeof CODEX_FAILURE_REASONS)[number];

const MAX_SAFE_DIAGNOSTIC_CHARS = 140;
const UNSAFE_DIAGNOSTIC_RE =
  /[\r\n\t:/\\]|\b(?:bearer|token|secret|password|auth\.json)\b|sk-|ghp_/iu;
const SIZE_LIMIT_RE = /size limit/iu;
const INTERRUPTED_DURING_RE = /interrupted during/iu;
const ACCESS_TIMEOUT_RE = /access check failed \(timeout\)/iu;
const ACCESS_FAILED_RE = /access check failed/iu;
const IDENTITY_DETAIL_RE = /digest changed|identity/iu;
const STAGE_TAG_RE = new RegExp(
  `\\[stage:(${CODEX_COMPONENT_STAGES.join("|")}) reason:(${CODEX_FAILURE_REASONS.join("|")})\\]`,
  "u"
);
const STAGE_LOOKUP = new Map<string, CodexComponentStage>(
  CODEX_COMPONENT_STAGES.map((stage) => [stage, stage])
);
const REASON_LOOKUP = new Map<string, CodexFailureReason>(
  CODEX_FAILURE_REASONS.map((reason) => [reason, reason])
);
const REASON_PATTERNS: readonly [RegExp, CodexFailureReason][] = [
  [
    /timed? ?out|interrupted during|access check failed \(timeout\)/iu,
    "timeout",
  ],
  [/\b(?:busy|in use)\b/iu, "busy"],
  [
    /access check failed|not private|unsafe codex (?:component )?directory|unsafe codex executable|staged executable link/iu,
    "acl",
  ],
  [
    /signature|publisher|signing chain|codex verification failed/iu,
    "signature",
  ],
  [/integrity|size limit/iu, "integrity"],
  [
    /identity|digest changed|missing codex host digest|unexpected codex host format|changed while verifying|wrong_format|wrong_arch/iu,
    "identity",
  ],
  [
    /archive|both executables|invalid codex executable entry|unsupported codex platform/iu,
    "archive",
  ],
  [/older codex/iu, "downgrade"],
  [/reused the active/iu, "reused"],
  [/unexpected codex version/iu, "version"],
  [/cannot use the selected model|model_unavailable|catalog/iu, "catalog"],
  [/isolation/iu, "isolation"],
  [/fetch|npm|network|offline|econn|enotfound|etimedout/iu, "network"],
];

interface CodexStageErrorOptions extends ErrorOptions {
  reason: CodexFailureReason;
  stage: CodexComponentStage;
}

const stageTagOf = (
  stage: CodexComponentStage,
  reason: CodexFailureReason
): string => `[stage:${stage} reason:${reason}]`;

const isSafeDiagnosticText = (text: string): boolean =>
  text.length > 0 &&
  text.length <= MAX_SAFE_DIAGNOSTIC_CHARS &&
  !UNSAFE_DIAGNOSTIC_RE.test(text);

const safeDiagnosticOf = (
  stage: CodexComponentStage,
  reason: CodexFailureReason,
  rawMessage: string
): string => {
  const tag = stageTagOf(stage, reason);

  const base =
    !STAGE_TAG_RE.test(rawMessage) && isSafeDiagnosticText(rawMessage)
      ? rawMessage
      : `Codex update failed at stage ${stage} (${reason}).`;
  return `${base} ${tag}`;
};

const reasonOf = (error: unknown): CodexFailureReason => {
  if (isCodexBusyError(error)) {
    return "busy";
  }
  const name = error instanceof Error ? error.name : "";
  if (
    name === "timed_out" ||
    name === "TimeoutError" ||
    name === "AbortError"
  ) {
    return "timeout";
  }
  const raw = error instanceof Error ? error.message : "";
  if (isCodexUnpackError(error)) {
    return SIZE_LIMIT_RE.test(raw) ? "integrity" : "archive";
  }
  const matched = REASON_PATTERNS.find(([pattern]) => pattern.test(raw));
  return matched ? matched[1] : "unknown";
};

class CodexComponentStageError extends Error {
  override name = "CodexComponentStageError";
  readonly stage: CodexComponentStage;
  readonly reason: CodexFailureReason;

  constructor(message: string, options: CodexStageErrorOptions) {
    super(message, options);
    this.stage = options.stage;
    this.reason = options.reason;
  }
}

const stageError = (
  stage: CodexComponentStage,
  reason: CodexFailureReason,
  message: string,
  cause?: unknown
): CodexComponentStageError =>
  new CodexComponentStageError(
    safeDiagnosticOf(stage, reason, message),
    cause === undefined ? { reason, stage } : { cause, reason, stage }
  );

const parseCodexFailureStage = (
  text: string
): { reason: CodexFailureReason; stage: CodexComponentStage } | undefined => {
  const match = STAGE_TAG_RE.exec(text);
  const stage = match?.[1] ? STAGE_LOOKUP.get(match[1]) : undefined;
  const reason = match?.[2] ? REASON_LOOKUP.get(match[2]) : undefined;
  return stage && reason ? { reason, stage } : undefined;
};

const wrapStageError = (stage: CodexComponentStage, error: unknown): Error => {
  if (error instanceof CodexComponentStageError) {
    return error;
  }
  if (error instanceof CodexBusyError) {
    return new CodexBusyError(safeDiagnosticOf("idle", "busy", error.message));
  }
  const effectiveStage: CodexComponentStage = isCodexUnpackError(error)
    ? "unpack"
    : stage;
  const reason = reasonOf(error);
  const raw = error instanceof Error ? error.message : "";
  return stageError(effectiveStage, reason, raw, error);
};

const inStage = async <T>(
  stage: CodexComponentStage,
  run: () => Promise<T>
): Promise<T> => {
  console.error(`[trace] ${new Date().toISOString()} ${stage} start`);
  try {
    const out = await run();
    console.error(`[trace] ${new Date().toISOString()} ${stage} end`);
    return out;
  } catch (error) {
    console.error(`[trace] ${new Date().toISOString()} ${stage} fail ${String(error)}`);
    throw wrapStageError(stage, error);
  }
};

const stageFailedRejectionError = (
  detail: string
): CodexComponentStageError => {
  if (ACCESS_TIMEOUT_RE.test(detail)) {
    return stageError(
      "stage",
      "timeout",
      "Codex staging access check timed out."
    );
  }
  if (ACCESS_FAILED_RE.test(detail)) {
    return stageError("stage", "acl", "Codex staging access check failed.");
  }
  if (IDENTITY_DETAIL_RE.test(detail)) {
    return stageError(
      "stage",
      "identity",
      "Codex staged identity check failed."
    );
  }
  return stageError(
    "stage",
    "unknown",
    "Could not stage the Codex executable."
  );
};

const stageRejectionError = (
  rejection: CodexDiscoveryRejection
): CodexComponentStageError => {
  if (rejection.code === "untrusted_signature") {
    return INTERRUPTED_DURING_RE.test(rejection.detail)
      ? stageError(
          "stage",
          "timeout",
          "Codex publisher verification timed out."
        )
      : stageError(
          "stage",
          "signature",
          "Could not verify the Codex publisher signature."
        );
  }
  if (rejection.code === "stage_failed") {
    return stageFailedRejectionError(rejection.detail);
  }
  if (rejection.code === "world_writable") {
    return stageError("stage", "acl", "Codex staging path is not private.");
  }
  return stageError(
    "stage",
    "identity",
    "Could not verify the Codex executable format."
  );
};

export type { CodexComponentStage, CodexFailureReason };
export {
  CODEX_COMPONENT_STAGES,
  CODEX_FAILURE_REASONS,
  CodexComponentStageError,
  inStage,
  parseCodexFailureStage,
  stageError,
  stageRejectionError,
};
