import type { ProviderDiagnostic } from "../../core/developer-reporting";
import { providerDiagnosticOf } from "../../core/developer-reporting";
import type { RunEnd } from "../contracts/contract";

// Privacy: only the allowlisted provider family and outcome may leave under Share error reports.
export function runProviderDiagnosticOf(
  end: Pick<RunEnd, "providerFailure" | "providerUsage" | "usedBackup">,
  instanceId?: string
): ProviderDiagnostic {
  const provider = end.providerUsage?.provider;
  const driver =
    provider === "Claude"
      ? "claudeAgent"
      : provider === "Codex"
        ? "codex"
        : provider === "OpenRouter"
          ? "pi"
          : instanceId;
  const cause =
    end.providerFailure !== "usage_limit"
      ? "failed"
      : end.providerUsage?.limit
        ? "plan_limit"
        : "limit_unknown";
  return providerDiagnosticOf(
    driver,
    end.usedBackup === true ? `backup_${cause}` : cause
  );
}
