import { z } from "zod";

import { parseJsonWith } from "../../../core/json";
import { exec } from "../../../core/proc";
import type { SignatureVerifyResult } from "./codex-binary";
import { hostPlatform } from "./codex-binary";
import type { SignatureExec } from "./codex-windows-stage";
import { runWindowsCheck } from "./codex-windows-stage";

/** Apple-anchored Developer ID requirement for OpenAI's signed macOS CLI executable. */
const OPENAI_APPLE_REQUIREMENT =
  'identifier "codex" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "2DC432GLL2"';

const VERIFY_TIMEOUT_MS = 15_000;
const WINDOWS_TERMINATED = 143;

const PS_SPLIT_EXPR = [
  "$parts = $cert.Subject -split '",
  ",\\s*",
  "(?=(?:[^",
  '"',
  ']*"[^',
  '"',
  ']*")*[^',
  '"',
  "]*$",
  ")'",
].join("");

const PS_REVOCATION_MODE = [
  "$chain.ChainPolicy.RevocationMode = ",
  "[System.Security.",
  "Cryptography.",
  "X509Certificates.",
  "X509",
  "Revocation",
  "Mode]::NoCheck",
].join("");

// PowerShell Authenticode + X509Chain check reading target path strictly from env var (never interpolated).
// Name each cmdlet's module: a bare name makes PowerShell scan every installed module, 20 s or more on a cold PC.
const WINDOWS_AUTHENTICODE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$p = $env:LIFE_VERIFY_PATH",
  "if (-not $p) { exit 2 }",
  "[Console]::Error.WriteLine('signature')",
  "$sig = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $p",
  "if ($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate) { exit 3 }",
  "[Console]::Error.WriteLine('name')",
  "$cert = $sig.SignerCertificate",
  "if ($cert.Subject -eq $cert.Issuer) { exit 4 }",
  PS_SPLIT_EXPR,
  "$o = ($parts | Where-Object { $_ -eq 'O=\"OpenAI OpCo, LLC\"' -or $_ -eq 'O=OpenAI OpCo, LLC' }).Count -gt 0",
  "$cn = ($parts | Where-Object { $_ -eq 'CN=\"OpenAI OpCo, LLC\"' -or $_ -eq 'CN=OpenAI OpCo, LLC' }).Count -gt 0",
  "if (-not ($o -and $cn)) { exit 5 }",
  "[Console]::Error.WriteLine('chain')",
  "$chain = Microsoft.PowerShell.Utility\\New-Object System.Security.Cryptography.X509Certificates.X509Chain",
  PS_REVOCATION_MODE,
  "$valid = $chain.Build($cert)",
  "if ($chain.ChainElements.Count -lt 2) { exit 6 }",
  "if ($valid) { [Console]::WriteLine('verified'); exit 0 }",
  "$issuers = @($chain.ChainElements | Microsoft.PowerShell.Utility\\Select-Object -Skip 1 | ForEach-Object { $_.ChainElementStatus })",
  "$evidence = @{issuerErrors = $issuers.Count}",
  "$evidence.timestamped = ($null -ne $sig.TimeStamperCertificate)",
  "$evidence.expired = ($cert.NotAfter -lt [DateTime]::Now)",
  "$evidence.chain = @($chain.ChainStatus | ForEach-Object { [int]$_.Status })",
  "$evidence.leaf = @($chain.ChainElements[0].ChainElementStatus | ForEach-Object { [int]$_.Status })",
  "$evidence | Microsoft.PowerShell.Utility\\ConvertTo-Json -Compress",
  "exit 0",
].join("; ");

const verifyFailureDetail = (
  stderr: string,
  stdout: string,
  fallback: string
): string => {
  const combined = stderr === "" ? stdout : stderr;
  const trimmed = combined.trim();
  return trimmed === "" ? fallback : trimmed;
};

export const verifyDarwinSignature = async (
  stagedPath: string,
  runExec: SignatureExec,
  isHost = false
): Promise<SignatureVerifyResult> => {
  const requirement = isHost
    ? OPENAI_APPLE_REQUIREMENT.replace('"codex"', '"codex-code-mode-host"')
    : OPENAI_APPLE_REQUIREMENT;
  const r = await runExec(
    [
      "/usr/bin/codesign",
      "--verify",
      "--strict",
      "-R",
      `=${requirement}`,
      stagedPath,
    ],
    { timeout: VERIFY_TIMEOUT_MS }
  );
  return r.code === 0
    ? { ok: true }
    : {
        detail: verifyFailureDetail(
          r.stderr,
          r.stdout,
          `codesign exited ${r.code}`
        ),
        ok: false,
      };
};

// Authenticode already validated the signed file at its trusted timestamp. A new X509Chain
// checks today's date. Only the signing leaf may have expired since the file was signed.
const NOT_TIME_VALID = 1; // X509ChainStatusFlags.NotTimeValid
const timestampedExpiry = z.strictObject({
  chain: z.tuple([z.literal(NOT_TIME_VALID)]),
  expired: z.literal(true),
  issuerErrors: z.literal(0),
  leaf: z.tuple([z.literal(NOT_TIME_VALID)]),
  timestamped: z.literal(true),
});

const windowsProofOf = (stdout: string): SignatureVerifyResult => {
  if (stdout.trim() === "verified") {
    return { ok: true };
  }
  try {
    parseJsonWith(stdout, timestampedExpiry, "Windows signing chain");
    return { ok: true };
  } catch {
    return {
      detail: "Windows signing chain invalid or proof incomplete",
      ok: false,
    };
  }
};

const verifyWindowsSignature = async (
  stagedPath: string,
  env: Record<string, string | undefined>,
  runExec: SignatureExec
): Promise<SignatureVerifyResult> => {
  const r = await runWindowsCheck(
    WINDOWS_AUTHENTICODE_SCRIPT,
    stagedPath,
    env,
    runExec
  );
  const stage =
    r.stderr
      .split("\n")
      .map((line) => line.trim())
      .findLast((line) => ["signature", "name", "chain"].includes(line)) ??
    "PowerShell startup";
  if (r.timedOut === true || r.code === WINDOWS_TERMINATED) {
    return {
      detail: `Windows verification interrupted during ${stage}`,
      ok: false,
    };
  }
  if (r.code !== 0) {
    return {
      detail: `Windows verification exited ${r.code} during ${stage}`,
      ok: false,
    };
  }
  return windowsProofOf(r.stdout);
};

/** Verifies OS publisher signature on an already-staged executable file via absolute system paths. */
export const verifyOsPublisherSignature = async (
  stagedPath: string,
  platform: NodeJS.Platform = hostPlatform(),
  opts: {
    env?: Record<string, string | undefined>;
    runExec?: SignatureExec;
  } = {}
): Promise<SignatureVerifyResult> => {
  const runExec = opts.runExec ?? exec;
  if (platform === "darwin") {
    return await verifyDarwinSignature(stagedPath, runExec);
  }
  if (platform === "win32") {
    return await verifyWindowsSignature(
      stagedPath,
      opts.env ?? Bun.env,
      runExec
    );
  }
  return { detail: `unsupported platform ${platform}`, ok: false };
};
