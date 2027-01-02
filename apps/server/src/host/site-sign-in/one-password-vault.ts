import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";

import { z } from "zod";

import { clock } from "../../core/clock";
import { notDone } from "../../core/refused";
import { SECRETS, writeSecret } from "../../core/secret";
import { isAutoSignInOn } from "../../core/settings";
import { hostPlatform } from "../platform/host-platform";
import type { OpListItem, OpRunner, SignInMatch } from "./one-password-op";
import {
  classifyOpFailure,
  defaultOpRunner,
  extractOnePasswordCredentials,
  extractOnePasswordOtp,
  hasOriginUrl,
  isOpId,
  matchesForOrigin,
  onePasswordOtpCount,
  OpError,
  OpItemDetailSchema,
  OpListSchema,
  OpVaultListSchema,
  readOpVersion,
  requireSupportedOp,
  runOp,
  scrubOpText,
} from "./one-password-op";

// 1Password Vault connection, generation counter, 60 s in-memory match cache, and item retrieval (slice 3a).
// The connection lives in one `SECRETS` file (`SECRETS.onePassword`, mode 0600, out of every export and backup):
// `{token, vaultId, vaultName}`. Connect and Disconnect bump `connectionGeneration`, clear the match cache, and close
// every 1Password-started sign-in session. Never stored in settings, logs, memory, or worker inputs.

/** Match list cache TTL (60 s) to respect 1Password's 1,000-a-day service account limit. */
const MATCH_CACHE_MS = 60_000;

const ConnectionSchema = z
  .object({
    token: z.string().min(1),
    vaultId: z.string().min(1),
    vaultName: z.string().min(1),
  })
  .strict();

type OnePasswordConnection = z.infer<typeof ConnectionSchema>;

interface OnePasswordStatus {
  autoSignIn: boolean;
  connected: boolean;
  opFound: boolean;
  opSupported: boolean;
  opVersion?: string;
  vaultName?: string;
}

interface MatchCache {
  at: number;
  generation: number;
  items: readonly OpListItem[];
  vaultId: string;
}

/** Bumped on every Connect and Disconnect so in-flight or held 1Password sign-ins detect revocation. */
let connectionGeneration = 0;
// Invalidate pending writes immediately, without invalidating reads of a still-working connection on failed setup.
let latestMutation = 0;

/** 60 s in-memory list of Login summaries for the connected vault; never holds passwords. */
let matchCache: MatchCache | undefined;

/** Current 1Password connection generation. */
const onePasswordGeneration = (): number => connectionGeneration;

/** Clears the 60 s in-memory match cache. */
const clearOnePasswordCache = (): void => {
  matchCache = undefined;
};

/** Stores a fresh match list when the connection generation is still `entry.generation`. */
const storeOnePasswordCache = (entry: MatchCache): void => {
  if (connectionGeneration === entry.generation) {
    matchCache = entry;
  }
};

/** Reads the saved 1Password connection from `SECRETS.onePassword`, or undefined when absent or unreadable. */
const readOnePasswordConnection = (
  path = SECRETS.onePassword
): OnePasswordConnection | undefined => {
  try {
    if (!lstatSync(path).isFile()) return undefined;
    const fd = openSync(
      path,
      hostPlatform.hasPosixFilesystem
        ? constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
        : "r"
    );
    let raw: unknown;
    try {
      const file = fstatSync(fd);
      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        (hostPlatform.hasPosixFilesystem &&
          (file.uid !== process.getuid?.() || file.mode % 0o100 !== 0))
      )
        return undefined;
      raw = JSON.parse(readFileSync(fd, "utf8"));
    } finally {
      closeSync(fd);
    }
    const parsed = ConnectionSchema.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.token.trim() === "" ||
      !isOpId(parsed.data.vaultId)
    ) {
      return undefined;
    }
    return parsed.data;
  } catch {
    return undefined;
  }
};

/**
 * Status for Settings → Privacy → Saved logins (`GET /vault/1password`): whether `op` is found and supported, its version, whether a
 * service account is connected, and the connected vault's name. Never returns the token and never appears in `read_settings`.
 */
const readOnePasswordStatus = async (
  runner: OpRunner = defaultOpRunner
): Promise<OnePasswordStatus> => {
  const conn = readOnePasswordConnection();
  let opFound = false;
  let opSupported = false;
  let opVersion: string | undefined;
  try {
    const info = await readOpVersion(runner);
    opFound = info.found;
    opSupported = info.supported;
    opVersion = info.version;
  } catch {
    opFound = runner.findBinary() !== undefined;
    opSupported = false;
  }
  return {
    autoSignIn: isAutoSignInOn(),
    connected: conn !== undefined,
    opFound,
    opSupported,
    ...(opVersion === undefined ? {} : { opVersion }),
    ...(conn === undefined ? {} : { vaultName: conn.vaultName }),
  };
};

/**
 * Whether the saved sign-in still opens its vault: one `op vault list`. `unknown` when 1Password couldn't be asked.
 * Each call counts against the 1,000 a day: keep its answer.
 */
const checkOnePasswordSignIn = async (
  runner: OpRunner = defaultOpRunner,
  conn = readOnePasswordConnection()
): Promise<"refused" | "unknown" | "works"> => {
  if (conn === undefined) {
    return "refused";
  }
  try {
    const result = await runOp(["vault", "list", "--format", "json"], {
      requireToken: true,
      runner,
      token: conn.token,
    });
    if (result.code !== 0) {
      return classifyOpFailure(result, [conn.token]).kind === "revoked"
        ? "refused"
        : "unknown";
    }
    return OpVaultListSchema.parse(JSON.parse(result.stdout)).some(
      ({ id }) => id === conn.vaultId
    )
      ? "works"
      : "refused";
  } catch {
    return "unknown";
  }
};

/**
 * Connects a 1Password service account token: verifies `op` >= 2.18 and runs `op vault list --format json`. Refuses
 * an empty/wrong token, zero vaults, or more than one vault without keeping anything. On success writes
 * `SECRETS.onePassword` (0600), bumps the connection generation, clears the match cache, and runs `onConnected` to
 * close any 1Password sessions from an earlier connection.
 */
const connectOnePassword = async (
  rawToken: string,
  options: {
    onConnected?: () => Promise<void>;
    runner?: OpRunner;
  } = {}
): Promise<OnePasswordStatus> => {
  const { onConnected, runner = defaultOpRunner } = options;
  const token = rawToken.trim();
  if (token === "") {
    throw notDone("paste a 1Password service account token.");
  }
  const mutation = ++latestMutation;
  const opVersion = await requireSupportedOp(runner);
  const result = await runOp(["vault", "list", "--format", "json"], {
    requireToken: true,
    runner,
    token,
  });
  if (result.code !== 0) {
    throw notDone(classifyOpFailure(result, [token]).message);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    throw notDone("1Password returned an unreadable vault list.");
  }
  const parsed = OpVaultListSchema.safeParse(raw);
  if (!parsed.success) {
    throw notDone("1Password returned an unreadable vault list.");
  }
  if (parsed.data.length === 0) {
    throw notDone(
      "this 1Password service account has access to no vault: grant read-only access to one vault."
    );
  }
  if (parsed.data.length > 1) {
    throw notDone(
      "this 1Password service account can see more than one vault: limit it to one vault for Life."
    );
  }
  const vault = parsed.data[0];
  if (
    vault === undefined ||
    !isOpId(vault.id) ||
    vault.name.trim().length === 0
  ) {
    throw notDone("1Password returned an invalid vault.");
  }
  if (mutation !== latestMutation)
    throw notDone("a newer 1Password change replaced this connection attempt.");
  const vaultName = vault.name.trim();
  writeSecret(
    "onePassword",
    JSON.stringify({ token, vaultId: vault.id, vaultName })
  );
  connectionGeneration += 1;
  clearOnePasswordCache();
  await onConnected?.();
  return {
    autoSignIn: isAutoSignInOn(),
    connected: true,
    opFound: true,
    opSupported: true,
    opVersion,
    vaultName,
  };
};

/**
 * Disconnects 1Password: deletes `SECRETS.onePassword`, bumps the connection generation, clears the match cache, and
 * closes every 1Password-started sign-in session via `onDisconnected`.
 */
const disconnectOnePassword = async (
  options: { onDisconnected?: () => Promise<void>; runner?: OpRunner } = {}
): Promise<OnePasswordStatus> => {
  const { onDisconnected, runner = defaultOpRunner } = options;
  latestMutation += 1;
  rmSync(SECRETS.onePassword, { force: true });
  connectionGeneration += 1;
  clearOnePasswordCache();
  await onDisconnected?.();
  return await readOnePasswordStatus(runner);
};

/**
 * Lists matching 1Password Login items for exact `origin` from the connected vault, using the 60 s in-memory cache
 * unless `refresh` is true. Returns `{ matches: [] }` quietly when 1Password is not connected, and `{ matches: [], error }`
 * when 1Password is connected but fails so the card still shows the form alongside the named failure.
 */
const listOnePasswordMatchesForOrigin = async (
  origin: string,
  options: {
    refresh?: boolean;
    runner?: OpRunner;
  } = {}
): Promise<{ error?: string; matches: SignInMatch[] }> => {
  const { refresh = false, runner = defaultOpRunner } = options;
  const conn = readOnePasswordConnection();
  if (conn === undefined) {
    return { matches: [] };
  }
  const gen = connectionGeneration;
  if (refresh) {
    clearOnePasswordCache();
  }
  const nowMs = clock().getTime();
  if (
    matchCache !== undefined &&
    matchCache.generation === gen &&
    matchCache.vaultId === conn.vaultId &&
    nowMs - matchCache.at < MATCH_CACHE_MS
  ) {
    return {
      matches: matchesForOrigin(matchCache.items, conn.vaultId, origin),
    };
  }
  try {
    await requireSupportedOp(runner);
    const result = await runOp(
      [
        "item",
        "list",
        "--vault",
        conn.vaultId,
        "--categories",
        "Login",
        "--format",
        "json",
      ],
      { requireToken: true, runner, token: conn.token }
    );
    if (result.code !== 0) {
      return {
        error: classifyOpFailure(result, [conn.token]).message,
        matches: [],
      };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(result.stdout);
    } catch {
      return {
        error: "1Password returned an unreadable login list.",
        matches: [],
      };
    }
    const parsed = OpListSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        error: "1Password returned an unreadable login list.",
        matches: [],
      };
    }
    storeOnePasswordCache({
      at: clock().getTime(),
      generation: gen,
      items: parsed.data,
      vaultId: conn.vaultId,
    });
    // A Disconnect or a new Connect while the list ran: its logins are no longer this connection's.
    if (connectionGeneration !== gen) {
      return { matches: [] };
    }
    return { matches: matchesForOrigin(parsed.data, conn.vaultId, origin) };
  } catch (error: unknown) {
    const message =
      error instanceof OpError || error instanceof Error
        ? error.message
        : "1Password couldn't list saved logins.";
    return { error: scrubOpText(message, [conn.token]), matches: [] };
  }
};

/**
 * Fetches and validates one 1Password Login item in a single `op item get` call, checking id, vault, Login category,
 * version, exact origin URL, password field by `purpose`, and username (by `purpose` or `cardAccount`). Never writes
 * to 1Password; returns credentials in memory only alongside the connection generation and every secret to scrub.
 */
const fetchOnePasswordLogin = async ({
  cardAccount,
  itemId,
  itemVersion,
  origin,
  requireItemUsername = false,
  runner = defaultOpRunner,
  vaultId,
}: {
  cardAccount?: string | undefined;
  itemId: string;
  itemVersion: string;
  origin: string;
  requireItemUsername?: boolean;
  runner?: OpRunner;
  vaultId: string;
}): Promise<{
  account: string;
  generation: number;
  hasOtp: boolean;
  password: string;
  secrets: string[];
}> => {
  if (!(isOpId(vaultId) && isOpId(itemId))) {
    throw notDone("invalid 1Password vault or item id.");
  }
  const conn = readOnePasswordConnection();
  if (conn === undefined) {
    throw notDone("1Password is not connected.");
  }
  const startGen = connectionGeneration;
  if (vaultId !== conn.vaultId) {
    throw notDone("that login is not in the connected 1Password vault.");
  }
  try {
    await requireSupportedOp(runner);
  } catch (error: unknown) {
    throw notDone(
      error instanceof Error ? error.message : "1Password CLI is unavailable."
    );
  }
  const result = await runOp(
    [
      "item",
      "get",
      "--vault",
      conn.vaultId,
      "--format",
      "json",
      "--reveal",
      "--",
      itemId,
    ],
    { requireToken: true, runner, token: conn.token }
  ).catch((error: unknown): never => {
    throw notDone(
      scrubOpText(
        error instanceof Error
          ? error.message
          : "1Password couldn't read that login.",
        [conn.token]
      )
    );
  });
  if (result.code !== 0) {
    const failure = classifyOpFailure(result, [conn.token]);
    if (failure.kind === "notFound" || failure.kind === "revoked") {
      clearOnePasswordCache();
    }
    throw notDone(failure.message);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    throw notDone("1Password returned an unreadable login.");
  }
  const parsed = OpItemDetailSchema.safeParse(raw);
  if (!parsed.success) {
    throw notDone("1Password returned an unreadable login.");
  }
  try {
    const creds = extractOnePasswordCredentials(
      parsed.data,
      { itemId, itemVersion, origin, vaultId: conn.vaultId },
      cardAccount,
      { requireItemUsername }
    );
    if (connectionGeneration !== startGen) {
      throw notDone("1Password was disconnected during sign-in.");
    }
    return {
      account: creds.account,
      generation: startGen,
      hasOtp: creds.hasOtp,
      password: creds.password,
      secrets: [conn.token, ...creds.secrets],
    };
  } catch (error: unknown) {
    clearOnePasswordCache();
    throw error;
  }
};

/**
 * Fetches one bound TOTP code for an active 1Password sign-in challenge after verifying id, vault, Login category,
 * item version, exact challenge origin, connection generation, and that the item has exactly one OTP field.
 * Missing or ambiguous OTP fields refuse cleanly so the owner enters the code manually.
 */
const fetchOnePasswordOtp = async ({
  itemId,
  itemVersion,
  origin,
  runner = defaultOpRunner,
  vaultId,
}: {
  itemId: string;
  itemVersion: string;
  origin: string;
  runner?: OpRunner;
  vaultId: string;
}): Promise<{
  code: string;
  generation: number;
  secrets: string[];
}> => {
  if (!(isOpId(vaultId) && isOpId(itemId))) {
    throw notDone("invalid 1Password vault or item id.");
  }
  const conn = readOnePasswordConnection();
  if (conn === undefined) {
    throw notDone("1Password is not connected.");
  }
  const startGen = connectionGeneration;
  if (vaultId !== conn.vaultId) {
    throw notDone("that login is not in the connected 1Password vault.");
  }
  try {
    await requireSupportedOp(runner);
  } catch (error: unknown) {
    throw notDone(
      error instanceof Error ? error.message : "1Password CLI is unavailable."
    );
  }
  const metaResult = await runOp(
    ["item", "get", "--vault", conn.vaultId, "--format", "json", "--", itemId],
    { requireToken: true, runner, token: conn.token }
  ).catch((error: unknown): never => {
    throw notDone(
      scrubOpText(
        error instanceof Error
          ? error.message
          : "1Password couldn't read that login.",
        [conn.token]
      )
    );
  });
  if (metaResult.code !== 0) {
    const failure = classifyOpFailure(metaResult, [conn.token]);
    if (failure.kind === "notFound" || failure.kind === "revoked") {
      clearOnePasswordCache();
    }
    throw notDone(failure.message);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(metaResult.stdout);
  } catch {
    throw notDone("1Password returned an unreadable login.");
  }
  const parsed = OpItemDetailSchema.safeParse(raw);
  if (!parsed.success) {
    throw notDone("1Password returned an unreadable login.");
  }
  const item = parsed.data;
  if (item.id !== itemId) {
    throw notDone("1Password returned a different login.");
  }
  if (item.vault.id !== conn.vaultId) {
    throw notDone("that login moved out of the connected 1Password vault.");
  }
  if (item.category.toUpperCase() !== "LOGIN") {
    throw notDone("that 1Password item is no longer a login.");
  }
  if (item.version !== itemVersion) {
    clearOnePasswordCache();
    throw notDone(
      "that 1Password login changed: enter the code manually or start over."
    );
  }
  if (!hasOriginUrl(item.urls, origin)) {
    throw notDone("that 1Password login is no longer for this site.");
  }
  const otpCount = onePasswordOtpCount(item);
  if (otpCount === 0) {
    throw notDone("that 1Password login has no one-time code: enter it below.");
  }
  if (otpCount > 1) {
    throw notDone(
      "that 1Password login has more than one one-time code: enter it below."
    );
  }
  if (connectionGeneration !== startGen) {
    throw notDone("1Password was disconnected during sign-in.");
  }
  const otpResult = await runOp(
    ["item", "get", "--vault", conn.vaultId, "--otp", "--", itemId],
    { requireToken: true, runner, token: conn.token }
  ).catch((error: unknown): never => {
    throw notDone(
      scrubOpText(
        error instanceof Error
          ? error.message
          : "1Password couldn't read that one-time code.",
        [conn.token]
      )
    );
  });
  if (otpResult.code !== 0) {
    throw notDone(classifyOpFailure(otpResult, [conn.token]).message);
  }
  if (connectionGeneration !== startGen) {
    throw notDone("1Password was disconnected during sign-in.");
  }
  const code = extractOnePasswordOtp(otpResult.stdout);
  return {
    code,
    generation: startGen,
    secrets: [conn.token, code],
  };
};

export type { OnePasswordConnection, OnePasswordStatus };
export {
  checkOnePasswordSignIn,
  clearOnePasswordCache,
  connectOnePassword,
  disconnectOnePassword,
  fetchOnePasswordLogin,
  fetchOnePasswordOtp,
  listOnePasswordMatchesForOrigin,
  MATCH_CACHE_MS,
  onePasswordGeneration,
  readOnePasswordConnection,
  readOnePasswordStatus,
};
