import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";
import { notDone } from "../../core/refused";
import { hostPlatform } from "../platform/host-platform";
import { isOnOrigin } from "./signed-in-page";

// Running 1Password's `op` CLI for Life Vault (slice 3a, his ruling of 18 Dec 2026): spawned directly (no shell, stdin
// closed), bounded timeout, clean environment (`OP_SERVICE_ACCOUNT_TOKEN`, `OP_BIOMETRIC_UNLOCK_ENABLED=false`, a
// throwaway `OP_CONFIG_DIR` removed after with `HOME` set to it, `OP_CACHE=false`, `PATH` and `TMPDIR` only: no
// inherited `OP_*`, `XDG_*` or session variables), so `op` can never fall back to his desktop app's vaults. Every error
// is scrubbed of the token and any field values.
//
// Privacy: `op` talks to his 1Password account's servers with his service account token to list Login items in the one
// vault he chose and reveal one item he tapped to sign in with (SECURITY.md, "What leaves the Mac"). Off: Disconnect in
// Settings → Privacy → Saved logins (deletes `SECRETS.onePassword` and closes every 1Password-started sign-in).

/** Bounded timeout for every `op` CLI call. */
const OP_TIMEOUT_MS = 15_000;
const MIN_OP_MAJOR = 2;
const MIN_OP_MINOR = 18;
/** 1Password vault and item ids: letters and digits only, never a leading `-`. */
const OP_ID = /^[A-Za-z0-9]{1,128}$/;
const VERSION_PATTERN = /(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?/;

const RATE_LIMIT_PATTERN =
  /rate limit|too many requests|\b429\b|limit exceeded|hourly limit|daily limit/i;
const REVOKED_PATTERN =
  /unauthorized|\b401\b|invalid.*token|token.*invalid|revoked|expired|authentication|not signed in|sign in/i;
const OFFLINE_PATTERN =
  /no such host|dial tcp|network is unreachable|connection refused|i\/o timeout|tls handshake|temporary failure in name resolution|offline|no route to host|eof/i;
const NOT_FOUND_PATTERN =
  /isn't an item|not found|\b404\b|doesn't exist|no item|could not find item/i;

interface OpExecResult {
  code: number;
  stderr: string;
  stdout: string;
  timedOut: boolean;
}

interface OpRunner {
  readonly exec: (
    args: readonly string[],
    options: { env: Record<string, string>; timeoutMs: number }
  ) => Promise<OpExecResult>;
  readonly findBinary: () => string | undefined;
}

type OpErrorKind =
  | "failed"
  | "missing"
  | "notFound"
  | "offline"
  | "rateLimit"
  | "revoked"
  | "timeout"
  | "tooOld";

/** A structured `op` failure with scrubbed, user-safe text. */
class OpError extends Error {
  readonly kind: OpErrorKind;
  constructor(kind: OpErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

interface OpVersionInfo {
  found: boolean;
  supported: boolean;
  version?: string;
}

interface SignInMatch {
  itemId: string;
  itemVersion: string;
  source: "1password";
  title: string;
  username?: string;
  vaultId: string;
}

const OpVaultSchema = z.object({
  id: z.string(),
  name: z.string(),
});
const OpVaultListSchema = z.array(OpVaultSchema);

const OpUrlSchema = z.object({
  href: z.string().optional(),
});

const OpVersionValueSchema = z
  .union([z.number().int().nonnegative(), z.string().min(1)])
  .transform(String);

const OpListItemSchema = z.object({
  additional_information: z.string().optional(),
  category: z.string(),
  id: z.string(),
  title: z.string(),
  urls: z.array(OpUrlSchema).optional(),
  vault: z.object({
    id: z.string(),
    name: z.string().optional(),
  }),
  version: OpVersionValueSchema,
});
const OpListSchema = z.array(OpListItemSchema);
type OpListItem = z.infer<typeof OpListItemSchema>;

const OpFieldSchema = z.object({
  id: z.string().optional(),
  label: z.string().optional(),
  purpose: z.string().optional(),
  type: z.string().optional(),
  value: z.string().optional(),
});

const OpItemDetailSchema = OpListItemSchema.extend({
  fields: z.array(OpFieldSchema).optional(),
});
type OpItemDetail = z.infer<typeof OpItemDetailSchema>;

/** Whether `id` matches 1Password's id form (letters and digits, never a leading `-`). */
const isOpId = (id: string): boolean => OP_ID.test(id);

const NODE_MODULES_BIN = /(?:^|[\\/])node_modules[\\/]\.bin[\\/]*$/i;
const WINDOWS_ENV_KEYS = [
  "APPDATA",
  "COMSPEC",
  "LOCALAPPDATA",
  "PATHEXT",
  "SystemRoot",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "WINDIR",
] as const;

/** Finds `op` on the helper's `PATH`, excluding any `node_modules/.bin` (POSIX or Windows). */
const findOpBinary = (
  envPath = process.env.PATH ?? "",
  opts: {
    isWindows?: boolean;
    pathDelimiter?: string;
    which?: (
      bin: string,
      options: { PATH: string }
    ) => string | null | undefined;
  } = {}
): string | undefined => {
  const isWin = opts.isWindows ?? hostPlatform.windows;
  const pathDelimiter = opts.pathDelimiter ?? (isWin ? ";" : delimiter);
  const which = opts.which ?? Bun.which;
  const cleanPath = envPath
    .split(pathDelimiter)
    .filter((d): boolean => d !== "" && !NODE_MODULES_BIN.test(d))
    .join(pathDelimiter);
  if (cleanPath === "") {
    return undefined;
  }
  const names = isWin ? ["op.exe", "op"] : ["op"];
  for (const name of names) {
    const found = which(name, { PATH: cleanPath });
    if (found !== null && found !== undefined && found !== "") {
      return found;
    }
  }
  return undefined;
};

/**
 * Clean environment for every `op` call: `OP_SERVICE_ACCOUNT_TOKEN` (when given), `OP_BIOMETRIC_UNLOCK_ENABLED=false`,
 * a throwaway `OP_CONFIG_DIR` with `HOME` set to it, `OP_CACHE=false`, plus `PATH`, `TMPDIR`, and standard Windows
 * system variables when present. No inherited `OP_*`, `XDG_*` or session variables.
 */
const opEnvOf = (
  configDir: string,
  token?: string,
  hostEnv: Record<string, string | undefined> = process.env
): Record<string, string> => {
  const env: Record<string, string> = {
    HOME: configDir,
    OP_BIOMETRIC_UNLOCK_ENABLED: "false",
    OP_CACHE: "false",
    OP_CONFIG_DIR: configDir,
    TMPDIR: hostEnv.TMPDIR ?? tmpdir(),
  };
  if (hostEnv.PATH !== undefined) {
    env.PATH = hostEnv.PATH;
  }
  for (const key of WINDOWS_ENV_KEYS) {
    if (hostEnv[key] !== undefined) {
      env[key] = hostEnv[key];
    }
  }
  if (token !== undefined) {
    env.OP_SERVICE_ACCOUNT_TOKEN = token;
  }
  return env;
};

/** Default `op` runner: finds `op` on PATH and runs it directly through `core/proc.ts` (no shell, stdin closed). */
const defaultOpRunner: OpRunner = {
  exec: async (
    args: readonly string[],
    options: { env: Record<string, string>; timeoutMs: number }
  ): Promise<OpExecResult> => {
    const binary = findOpBinary();
    if (binary === undefined) {
      return { code: -1, stderr: "op not found", stdout: "", timedOut: false };
    }
    const r = await exec([binary, ...args], {
      env: options.env,
      timeout: options.timeoutMs,
    });
    return {
      code: r.code,
      stderr: r.stderr,
      stdout: r.stdout,
      timedOut: r.timedOut,
    };
  },
  findBinary: (): string | undefined => findOpBinary(),
};

/**
 * Scrubs every non-empty secret in `secrets` from `text`, longest first: a shorter value inside a longer one (a username
 * inside the password) never cuts the longer one before it is hidden whole.
 */
const scrubOpText = (text: string, secrets: readonly string[]): string => {
  let clean = text;
  const longestFirst = secrets
    .filter((secret: string): boolean => secret !== "")
    .toSorted((a: string, b: string): number => b.length - a.length);
  for (const secret of longestFirst) {
    clean = clean.replaceAll(secret, "[hidden]");
  }
  return clean;
};

/** Parses `op --version` output into `{ major, minor, raw }`, or undefined when unreadable. */
const parseOpVersion = (
  stdout: string
): { major: number; minor: number; raw: string } | undefined => {
  const trimmed = stdout.trim();
  const match = VERSION_PATTERN.exec(trimmed);
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!(Number.isInteger(major) && Number.isInteger(minor))) {
    return undefined;
  }
  return { major, minor, raw: match[0] };
};

/** Whether a parsed `op` version meets Life's minimum (2.18). */
const isSupportedOpVersion = (version: {
  major: number;
  minor: number;
}): boolean =>
  version.major > MIN_OP_MAJOR ||
  (version.major === MIN_OP_MAJOR && version.minor >= MIN_OP_MINOR);

/**
 * Runs one `op` command in a clean environment with a throwaway `OP_CONFIG_DIR`/`HOME` removed in `finally`.
 * When `requireToken` is true, refuses an empty token before spawning anything.
 */
const runOp = async (
  args: readonly string[],
  options: {
    requireToken?: boolean;
    runner?: OpRunner;
    timeoutMs?: number;
    token?: string;
  } = {}
): Promise<OpExecResult> => {
  const {
    requireToken = false,
    runner = defaultOpRunner,
    timeoutMs = OP_TIMEOUT_MS,
    token,
  } = options;
  if (requireToken && (token === undefined || token.trim() === "")) {
    throw notDone("1Password service account token is empty.");
  }
  if (runner.findBinary() === undefined) {
    throw new OpError(
      "missing",
      "1Password CLI (op) is not installed on this computer."
    );
  }
  const configDir = await mkdtemp(join(tmpdir(), "life-op-"));
  await chmod(configDir, 0o700);
  try {
    const env = opEnvOf(configDir, requireToken ? token : undefined);
    return await runner.exec(args, { env, timeoutMs });
  } finally {
    await rm(configDir, { force: true, recursive: true }).catch(
      (error: unknown) => {
        log("run.error", {
          ...errorOf(error),
          step: "site-sign-in.op-cleanup",
        });
      }
    );
  }
};

/** Maps a failed `op` exit to a clean, scrubbed `OpError` without ever leaking tokens or field values. */
const classifyOpFailure = (
  result: OpExecResult,
  secrets: readonly string[]
): OpError => {
  if (result.timedOut) {
    return new OpError("timeout", "1Password timed out.");
  }
  if (result.code === -1) {
    return new OpError(
      "missing",
      "1Password CLI (op) is not installed on this computer."
    );
  }
  // Read stderr only: stdout can hold revealed fields on partial output.
  const raw = scrubOpText(result.stderr.trim(), secrets);
  if (RATE_LIMIT_PATTERN.test(raw)) {
    return new OpError(
      "rateLimit",
      "1Password rate limit reached. Try again later or enter your password below."
    );
  }
  if (REVOKED_PATTERN.test(raw)) {
    return new OpError(
      "revoked",
      "Your 1Password token was refused or revoked."
    );
  }
  if (OFFLINE_PATTERN.test(raw)) {
    return new OpError(
      "offline",
      "Could not reach 1Password (offline or network error)."
    );
  }
  if (NOT_FOUND_PATTERN.test(raw)) {
    return new OpError(
      "notFound",
      "That login is no longer in the connected 1Password vault."
    );
  }
  const brief = raw.split("\n")[0]?.trim().slice(0, 160) ?? "";
  return new OpError(
    "failed",
    brief === "" ? "1Password couldn't complete that request." : brief
  );
};

/** Reads whether `op` is installed and meets version 2.18+. Never uses a token. */
const readOpVersion = async (
  runner: OpRunner = defaultOpRunner
): Promise<OpVersionInfo> => {
  if (runner.findBinary() === undefined) {
    return { found: false, supported: false };
  }
  const result = await runOp(["--version"], { requireToken: false, runner });
  if (result.timedOut) {
    throw new OpError("timeout", "1Password CLI timed out.");
  }
  if (result.code === -1) {
    return { found: false, supported: false };
  }
  if (result.code !== 0) {
    throw classifyOpFailure(result, []);
  }
  const parsed = parseOpVersion(result.stdout);
  if (parsed === undefined) {
    throw new OpError("failed", "Couldn't read the 1Password CLI version.");
  }
  return {
    found: true,
    supported: isSupportedOpVersion(parsed),
    version: parsed.raw,
  };
};

/** Asserts `op` is installed and >= 2.18, returning its version string. */
const requireSupportedOp = async (
  runner: OpRunner = defaultOpRunner
): Promise<string> => {
  const info = await readOpVersion(runner);
  if (!info.found) {
    throw new OpError(
      "missing",
      "1Password CLI (op) is not installed on this computer."
    );
  }
  if (!info.supported || info.version === undefined) {
    throw new OpError(
      "tooOld",
      `1Password CLI (op) is ${info.version ?? "too old"}; install 2.18 or later.`
    );
  }
  return info.version;
};

/** Whether any URL on an item parses as `https:` with the card's exact `origin` (same check as `isOnOrigin`). */
const hasOriginUrl = (
  urls: readonly { href?: string | undefined }[] | undefined,
  origin: string
): boolean =>
  urls?.some(
    (u): boolean => u.href !== undefined && isOnOrigin(u.href, origin)
  ) === true;

/** Filters `op item list` items to Login items in `vaultId` matching `origin` exactly. */
const matchesForOrigin = (
  items: readonly OpListItem[],
  vaultId: string,
  origin: string
): SignInMatch[] => {
  const out: SignInMatch[] = [];
  for (const item of items) {
    if (
      item.category.toUpperCase() !== "LOGIN" ||
      item.vault.id !== vaultId ||
      !isOpId(item.id) ||
      !hasOriginUrl(item.urls, origin)
    ) {
      continue;
    }
    const hint = item.additional_information?.trim();
    out.push({
      itemId: item.id,
      itemVersion: item.version,
      source: "1password",
      title: item.title,
      ...(hint !== undefined && hint !== "" ? { username: hint } : {}),
      vaultId: item.vault.id,
    });
  }
  return out;
};

/** All non-empty field values on a revealed item, so any error can scrub them too. */
const fieldSecretsOf = (item: OpItemDetail): string[] =>
  (item.fields ?? [])
    .map((f): string => f.value ?? "")
    .filter((v): boolean => v !== "");

/** Counts OTP fields on a 1Password item (`type === "OTP"`). */
const onePasswordOtpCount = (item: OpItemDetail): number =>
  (item.fields ?? []).filter((f): boolean => f.type?.toUpperCase() === "OTP")
    .length;

/** Whether a 1Password item has exactly one OTP field (missing or ambiguous means manual only). */
const hasUniqueOnePasswordOtp = (item: OpItemDetail): boolean =>
  onePasswordOtpCount(item) === 1;

/** Validates a one-time code returned by `op item get --otp` without ever echoing it on failure. */
const extractOnePasswordOtp = (stdout: string): string => {
  const code = stdout.replaceAll(/\s+/g, "");
  if (!/^\d{4,10}$/.test(code)) {
    throw notDone("1Password returned no valid one-time code: enter it below.");
  }
  return code;
};

/**
 * Validates a revealed `op item get` answer against the requested id, vault, version, Login category, and exact card
 * origin, then reads password and username by `purpose` (falling back to `cardAccount` for username unless
 * `requireItemUsername` is set; when `requireItemUsername` is set, the item must carry its own username and match
 * `cardAccount` when the card names one).
 */
const extractOnePasswordCredentials = (
  item: OpItemDetail,
  expected: {
    itemId: string;
    itemVersion: string;
    origin: string;
    vaultId: string;
  },
  cardAccount?: string,
  options: { requireItemUsername?: boolean } = {}
): {
  account: string;
  hasOtp: boolean;
  password: string;
  secrets: string[];
} => {
  if (item.id !== expected.itemId) {
    throw notDone("1Password returned a different login.");
  }
  if (item.vault.id !== expected.vaultId) {
    throw notDone("that login moved out of the connected 1Password vault.");
  }
  if (item.category.toUpperCase() !== "LOGIN") {
    throw notDone("that 1Password item is no longer a login.");
  }
  if (item.version !== expected.itemVersion) {
    throw notDone("that login changed in 1Password: refresh and try again.");
  }
  if (!hasOriginUrl(item.urls, expected.origin)) {
    throw notDone("that login is no longer for this site.");
  }
  const fields = item.fields ?? [];
  const password = fields.find(
    (f): boolean =>
      f.purpose === "PASSWORD" &&
      typeof f.value === "string" &&
      f.value.length > 0
  )?.value;
  if (password === undefined) {
    throw notDone("that 1Password login has no password: enter it below.");
  }
  const itemUser = fields
    .find(
      (f): boolean =>
        f.purpose === "USERNAME" &&
        typeof f.value === "string" &&
        f.value.trim().length > 0
    )
    ?.value?.trim();
  const fallbackUser = cardAccount?.trim();
  if (options.requireItemUsername === true) {
    if (itemUser === undefined || itemUser === "") {
      throw notDone("that 1Password login has no username.");
    }
    if (
      fallbackUser !== undefined &&
      fallbackUser !== "" &&
      itemUser !== fallbackUser
    ) {
      throw notDone("that 1Password login is for a different account.");
    }
    return {
      account: itemUser,
      hasOtp: hasUniqueOnePasswordOtp(item),
      password,
      secrets: fieldSecretsOf(item),
    };
  }
  const account =
    itemUser !== undefined && itemUser.length > 0
      ? itemUser
      : fallbackUser !== undefined && fallbackUser.length > 0
        ? fallbackUser
        : undefined;
  if (account === undefined) {
    throw notDone(
      "that 1Password login has no username, and the card names no account: enter it below."
    );
  }
  return {
    account,
    hasOtp: hasUniqueOnePasswordOtp(item),
    password,
    secrets: fieldSecretsOf(item),
  };
};

export type {
  OpErrorKind,
  OpExecResult,
  OpItemDetail,
  OpListItem,
  OpRunner,
  OpVersionInfo,
  SignInMatch,
};
export {
  classifyOpFailure,
  defaultOpRunner,
  extractOnePasswordCredentials,
  extractOnePasswordOtp,
  findOpBinary,
  hasOriginUrl,
  hasUniqueOnePasswordOtp,
  isOpId,
  isSupportedOpVersion,
  matchesForOrigin,
  onePasswordOtpCount,
  OP_TIMEOUT_MS,
  OpError,
  OpItemDetailSchema,
  OpListSchema,
  OpVaultListSchema,
  opEnvOf,
  parseOpVersion,
  readOpVersion,
  requireSupportedOp,
  runOp,
  scrubOpText,
};
