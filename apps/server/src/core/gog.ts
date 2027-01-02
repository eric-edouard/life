import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { cached } from "./cached";
import { HOUR, MIN } from "./clock";
import { readJson, writeJson, writeWhole } from "./files";
import { log } from "./log";
import { errorOf } from "./log-line";
import { LIFE_STATE_DIR } from "./paths";
import { exec } from "./proc";
import { SECRETS } from "./secret";

/** What Life runs gog for: his accounts (the sign-in), the calendar, Gmail send, Google Tasks, Google Contacts. */
type GogKind = "auth" | "calendar" | "contacts" | "gmail" | "tasks";

/** What running one `gog` command line gave, as `exec` answers it; a test passes its own. */
export type GogRunner = (
  cmd: string[],
  o: { env: Record<string, string | undefined>; timeout: number }
) => Promise<{
  code: number;
  killed?: unknown;
  stderr: string;
  stdout: string;
}>;

/**
 * gog's keyring password: this process's own `GOG_KEYRING_PASSWORD`, else the one `connectGoogle` made and Life keeps
 * in `SECRETS.gogKeyring`, else none. Found here alone, so a keyring never gets a second password (`connect-google.ts`).
 */
export function gogKeyringPassword(): string | undefined {
  const own = process.env.GOG_KEYRING_PASSWORD?.trim();
  if (typeof own === "string" && own !== "") {
    return own;
  }
  const kept = existsSync(SECRETS.gogKeyring)
    ? readFileSync(SECRETS.gogKeyring, "utf8").trim()
    : "";
  return kept || undefined;
}

/** The flags Life passes gog that take no value; every other is written `--name=value`. */
const BOOLEAN_FLAGS = new Set([
  "--all-day",
  "--check",
  "--force",
  "--force-consent",
  "--ids-only",
  "--manual",
  "--no-reminders",
  "--readonly",
  "--show-completed",
  "--show-deleted",
  "--show-hidden",
]);

/** The client Life's OAuth credentials and tokens live under (gog's `--client`), unless a process names its own. */
export const gogClient = () => {
  const client = process.env.GOG_CLIENT?.trim();
  return typeof client === "string" && client !== "" ? client : "life";
};

/**
 * The one way Life runs `gog` (his accounts, the calendar, Gmail, Google Tasks, Contacts): its command line and
 * environment, as `exec`'s two arguments. The keyring is a file (`GOG_KEYRING_BACKEND`), never a Keychain item: the
 * app's helper has no shell profile, and macOS blocks on the prompt a new item raises. `account` is left out for a call
 * that names none (`auth list`); `auth add` keeps its prompts, since it opens his browser (or, `--manual`, reads the redirect on stdin) for the sign-in.
 */
export function gogCall(
  kind: GogKind,
  account: string | undefined,
  args: string[]
): [string[], { env: Record<string, string | undefined> }] {
  const env: Record<string, string | undefined> = {
    ...process.env,
    GOG_CLIENT: gogClient(),
    GOG_KEYRING_BACKEND: "file",
  };
  const password = gogKeyringPassword();
  if (typeof password === "string" && password !== "") {
    env.GOG_KEYRING_PASSWORD = password;
  }
  const signingIn = kind === "auth" && args[0] === "add";
  const own = [
    ...(typeof account === "string" && account !== ""
      ? [`--account=${account}`]
      : []),
    "--json",
    ...(signingIn ? [] : ["--no-input"]),
  ];
  // gog reads any word starting with "-" as a flag (Gmail's query "-in:drafts" read as `-i`): from the first value
  // that does, every flag goes first and the values after "--". Life's own flags are always `--name=value` or one of
  // `BOOLEAN_FLAGS`: a `--name value` would lose its value behind "--", so it is refused on every call.
  const isFlag = (a: string) => a.startsWith("--");
  const split = args.find(
    (a) => isFlag(a) && !a.includes("=") && !BOOLEAN_FLAGS.has(a)
  );
  if (typeof split === "string" && split !== "") {
    throw new Error(
      `gog: write ${split} as --name=value: its value would be cut off behind "--".`
    );
  }
  const at = args.findIndex((a) => a.startsWith("-") && !isFlag(a));
  if (at === -1) {
    return [["gog", kind, ...args, ...own], { env }];
  }
  const rest = args.slice(at);
  return [
    [
      "gog",
      kind,
      ...args.slice(0, at),
      ...rest.filter(isFlag),
      ...own,
      "--",
      ...rest.filter((a) => !isFlag(a)),
    ],
    { env },
  ];
}

// gog 0.48's stable exit codes (internal/cmd/exit_codes.go). Its general permission exit
// also covers unrelated 403s. Accept the specific API reason only from its JSON error envelope.
const scopeDenied = z.object({
  error: z.object({
    class: z.literal("permission_denied"),
    code: z.literal(6),
    message: z
      .string()
      .startsWith("Google API error (403 insufficientPermissions)"),
  }),
});

type GoogleRefusal = "google_sign_in" | "google_scope";

export function gogAccessRefusalOf(
  result: Awaited<ReturnType<GogRunner>>
): GoogleRefusal | undefined {
  const killed = Boolean(result.killed);
  if (killed) return undefined;
  if (result.code === 4) return "google_sign_in";
  if (result.code !== 6) return undefined;
  try {
    return scopeDenied.safeParse(JSON.parse(result.stdout)).success
      ? "google_scope"
      : undefined;
  } catch {
    return undefined;
  }
}

/** Keep the proof from this call. Never infer a refusal from stderr or a cached account. */
export class GoogleAccessRefused extends Error {
  readonly reason: GoogleRefusal;
  constructor(message: string, reason: GoogleRefusal) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Runs one `gog` call (`gogCall`'s own kind, account and arguments) and parses its JSON answer, `{}` when it says
 * nothing: the one place a call's output is decoded. A kill or a non-zero code throws gog's own words, the last 300
 * characters of its stderr (else its stdout).
 */
export async function gogJson<T>(
  kind: GogKind,
  account: string | undefined,
  args: string[],
  run: GogRunner = (cmd, o) => exec(cmd, o),
  timeout = MIN
): Promise<T> {
  const [cmd, { env }] = gogCall(kind, account, args);
  const r = await run(cmd, { env, timeout });
  const isKilled = Boolean(r.killed);
  if (isKilled || r.code !== 0) {
    const output = (r.stderr || r.stdout).trim().slice(-300);
    const fallback = isKilled
      ? "gog didn't answer"
      : `gog exited with code ${r.code}`;
    const message = output.length > 0 ? output : fallback;
    const refusal = gogAccessRefusalOf(r);
    if (refusal) throw new GoogleAccessRefused(message, refusal);
    throw new Error(message);
  }
  const parsed: unknown = JSON.parse(r.stdout.trim() || "{}");
  return z.custom<T>().parse(parsed);
}
/** An account gog holds under Life's OAuth client, as `gog auth list --check --json` gives it. */
export interface GoogleAccount {
  /** Its address, as gog reports it. */
  address: string;
  /** Its token couldn't be tried (no network, Google down): not `valid`, and nothing says it is refused. */
  isUnchecked?: true;
  /** Its granted scopes, as their full URLs: a read that needs one checks it here. */
  scopes: string[];
  /** Whether gog could still exchange its refresh token for an access token (the `--check`). */
  valid: boolean;
}

const SCOPE_URL = "https://www.googleapis.com/auth/";

/** The read-only scope Gmail is read under: only a grant carrying it is copied (`sources/mail/gmail-archive.ts`). */
export const GMAIL_SCOPE = `${SCOPE_URL}gmail.readonly`;

/** The scope a mail is sent under: `connectGoogle` asks for it; only a send proves it (`SCOPE_PROBES`). */
export const GMAIL_SEND_SCOPE = `${SCOPE_URL}gmail.send`;

/** The read-only scope Google Contacts is read under: `connectGoogle` asks for it, and only a grant carrying it is read. */
export const CONTACTS_SCOPE = `${SCOPE_URL}contacts.readonly`;

/**
 * Each service Life reads, its scope and one cheap read that proves Google granted it: gog lists the scopes it asked
 * for, but his consent screen lets him untick any (#1667).
 * ponytail: gmail.send has no read to prove it; a refused send shows on the send itself.
 */
const SCOPE_PROBES: { args: string[]; kind: GogKind; scope: string }[] = [
  { args: ["labels", "list"], kind: "gmail", scope: GMAIL_SCOPE },
  {
    args: ["calendars", "--max=1"],
    kind: "calendar",
    scope: `${SCOPE_URL}calendar`,
  },
  {
    args: ["lists", "list", "--max=1"],
    kind: "tasks",
    scope: `${SCOPE_URL}tasks`,
  },
  { args: ["list", "--max=1"], kind: "contacts", scope: CONTACTS_SCOPE },
];

/** Only a confirmed scope refusal counts. An inconclusive read throws, even when stderr mentions permissions. */
export async function readRefusedScopes(
  address: string,
  run?: GogRunner
): Promise<string[]> {
  const refused = await Promise.all(
    SCOPE_PROBES.map((p) =>
      gogJson(p.kind, address, [...p.args, "--readonly"], run).then(
        () => [],
        (e: unknown) => {
          if (e instanceof GoogleAccessRefused && e.reason === "google_scope") {
            return [p.scope];
          }
          throw new Error("Could not check Google permissions. Try again.", {
            cause: e,
          });
        }
      )
    )
  );
  return refused.flat();
}

/** Whether an account's grant covers `scope`: a token that still works, and a granted scope URL starting with it. */
export const hasGrant = (account: GoogleAccount, scope: string) =>
  account.valid && account.scopes.some((s) => s.startsWith(scope));

/** `gog auth list --check --json`'s answer, as gog writes it. */
interface AccountsAnswer {
  accounts?: {
    email?: string;
    /** Why the check failed: the token refused, or anything that kept gog from asking. */
    error?: string;
    scopes?: string[];
    valid?: boolean;
  }[];
}

/** What only a new sign-in mends: gog's words for a token Google refused, or one it can't read back. */
const TOKEN_REFUSED =
  /invalid_grant|expired or revoked|invalid_client|integrity check failed/i;

/** The accounts in that answer, one per address it holds. */
export function googleAccountsOf(answer: AccountsAnswer): GoogleAccount[] {
  return (answer.accounts ?? []).flatMap((a) =>
    typeof a.email === "string" && a.email !== ""
      ? [
          {
            address: a.email,
            ...(a.valid === false &&
            a.error !== undefined &&
            !TOKEN_REFUSED.test(a.error)
              ? { isUnchecked: true as const }
              : {}),
            scopes: a.scopes ?? [],
            valid: a.valid !== false,
          },
        ]
      : []
  );
}

// A consent revision contains no account or token; the sign-in and status processes share it.
const GOOGLE_CONSENT_REVISION = join(LIFE_STATE_DIR, "google-consent-revision");
/** Last successful `gog auth list --check` result for the current consent revision, for cold-start sync readers. */
const GOOGLE_ACCOUNTS_CACHE = join(LIFE_STATE_DIR, "gog-accounts.json");

export function recordGoogleConsentRevision() {
  mkdirSync(LIFE_STATE_DIR, { recursive: true });
  writeWhole(GOOGLE_CONSENT_REVISION, randomUUID());
}

export const readGoogleConsentRevision = () =>
  existsSync(GOOGLE_CONSENT_REVISION)
    ? readFileSync(GOOGLE_CONSENT_REVISION, "utf8")
    : "";

let isAccountsReadFailed = false;
/** Whether the last read of the accounts failed: its empty answer then means "unknown", never "signed out". */
export const wasLastAccountsReadFailed = () => isAccountsReadFailed;

const ACCOUNTS_MS = 5 * MIN;
const cachedGoogleAccountsSchema = z.object({
  accounts: z.array(
    z.object({
      address: z.string().min(1),
      isUnchecked: z.literal(true).optional(),
      scopes: z.array(z.string()),
      valid: z.boolean(),
    })
  ),
  revision: z.string(),
});
let latestAccounts: GoogleAccount[] | undefined;
let latestAccountsRevision: string | undefined;
let isCachePersisted = false;

/**
 * The accounts gog holds under Life's OAuth client, each with whether its token still works and the scopes gog reports:
 * one read per 5 minutes, its answer also kept for the callers that can't wait (`latestGoogleAccounts`). A read that
 * fails is logged and reads as no accounts: a status read never throws. Pass `{ persist: false }` from read-only paths
 * that must not write `gog-accounts.json`.
 */
export async function readGoogleAccounts(
  run?: GogRunner,
  options?: { persist?: boolean }
): Promise<GoogleAccount[]> {
  return (await readGoogleAccountsResult(run, options)).accounts;
}

/** Keep the probe's failure with its own answer, even across a concurrent sign-in. */
export async function readGoogleAccountsResult(
  run?: GogRunner,
  options?: { persist?: boolean }
) {
  const revision = readGoogleConsentRevision();
  const read = await cached(
    "gog accounts",
    ACCOUNTS_MS,
    async () => {
      const held = await readGoogleAccountsAfresh(run);
      const next = { accounts: held ?? [], failed: held === undefined };
      if (revision === readGoogleConsentRevision()) {
        latestAccounts = next.accounts;
        isAccountsReadFailed = next.failed;
        latestAccountsRevision = revision;
        isCachePersisted = false;
      }
      return next;
    },
    revision
  );
  if (
    options?.persist !== false &&
    !isCachePersisted &&
    !read.failed &&
    revision === readGoogleConsentRevision() &&
    latestAccounts !== undefined &&
    latestAccountsRevision === revision &&
    gogKeyringPassword() !== undefined
  ) {
    isCachePersisted = true;
    try {
      writeJson(GOOGLE_ACCOUNTS_CACHE, { accounts: latestAccounts, revision });
    } catch (error) {
      log("source.read", {
        ...errorOf(error),
        ok: false,
        source: "google accounts cache",
      });
    }
  }
  return read;
}

/** Accounts with refused grants, or null while a probe is inconclusive (retried in a minute). */
export function readAccountsShortOfGrant(
  accounts: GoogleAccount[],
  revision: string,
  run?: GogRunner
) {
  const key = `${revision}:${accounts
    .map((a) => `${a.address}:${a.valid}`)
    .sort()
    .join(",")}`;
  return cached(
    "google grants",
    6 * HOUR,
    () => readAccountsShortOfGrantAfresh(accounts, run),
    key,
    MIN
  );
}

/** Read the grants without consulting or replacing the status cache. */
export function readAccountsShortOfGrantAfresh(
  accounts: GoogleAccount[],
  run?: GogRunner
) {
  return Promise.all(
    accounts
      .filter((a) => a.valid)
      .map(async (a) =>
        (await readRefusedScopes(a.address, run)).length ? [a.address] : []
      )
  ).then(
    (probes) => probes.flat(),
    () => null
  );
}

/** The accounts as `readGoogleAccounts` last read them, for a caller that can't wait (his own mail addresses). */
export const latestGoogleAccounts = () => latestGoogleAccountsIfRead() ?? [];
/** The same, or none before gog's first answer for the current consent revision: unknown, not "no account". */
export const latestGoogleAccountsIfRead = (): GoogleAccount[] | undefined => {
  const revision = readGoogleConsentRevision();
  if (latestAccounts !== undefined && latestAccountsRevision === revision) {
    return latestAccounts;
  }
  latestAccounts = undefined;
  latestAccountsRevision = undefined;
  const parsed = cachedGoogleAccountsSchema.safeParse(
    readJson<unknown>(GOOGLE_ACCOUNTS_CACHE)
  );
  if (parsed.success && parsed.data.revision === revision) {
    latestAccounts = parsed.data.accounts;
    latestAccountsRevision = revision;
    return latestAccounts;
  }
  return undefined;
};

/** The accounts as gog holds them at this moment, never the 5-minute answer; undefined when gog couldn't say. */
export async function readGoogleAccountsAfresh(
  run?: GogRunner
): Promise<GoogleAccount[] | undefined> {
  // No password means no keyring yet, so no account: the first `connectGoogle` makes it, and until then this is no call.
  const password = gogKeyringPassword();
  if (typeof password !== "string" || password === "") {
    return [];
  }
  try {
    return googleAccountsOf(
      await gogJson<AccountsAnswer>("auth", undefined, ["list", "--check"], run)
    );
  } catch (e) {
    log("source.read", { ...errorOf(e), ok: false, source: "google accounts" });
    return undefined;
  }
}
