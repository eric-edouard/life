import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { sameSecret } from "./hash";
import { LIFE_STATE_DIR } from "./paths";
import { APP_MACHINE_DIR, MACHINE_DIR } from "./platform";

/**
 * Every secret file Life keeps, in its state (and his account on the bridges' homeserver, beside it): the OAuth issuer's clients and tokens,
 * the key of the app's local reads, gog's keyring password. Only `writeSecret` and `secretIn` write them, and an export leaves exactly these out
 * (`stage`, export.ts): a secret is known by its place, since not every system has Unix file modes.
 */
export const SECRETS = {
  /** A new install's backup password, minted by `init` (`host/backups/backup.ts`). */
  backupKey: join(LIFE_STATE_DIR, "backup.key"),
  /** The key a chat file token is sealed with (`chatFileTokenOf`, `core/chat-file-token.ts`); it never leaves the Mac. */
  chatFileKey: join(LIFE_STATE_DIR, "chat-file.key"),
  /**
   * The homeserver's double-puppet registration (`host/bridges/bridges.ts`, `doublePuppetTokenOf`): its `as_token` sends as him on
   * every network double puppeting is on for, so it lives here and in those bridges' configs only, each written 0600.
   */
  doublePuppet: join(
    MACHINE_DIR,
    "bridges",
    "doublepuppet",
    "registration.yaml"
  ),
  /** gog's keyring password for the helper, which has no shell profile (`core/gog.ts`): made at the first `bun life connect-google`, or kept from a shell by `bun life gog-keyring`. */
  gogKeyring: join(LIFE_STATE_DIR, "gog-keyring"),
  /**
   * His keys for the live voice's providers (`core/live-voice-providers.ts` alone reads and writes them). Apart from the
   * sign-in keys, which the helper's whole environment holds.
   */
  liveVoiceKeys: join(LIFE_STATE_DIR, "live-voice-keys.json"),
  localKey: join(LIFE_STATE_DIR, "local.key"),
  /** The Mac's key on the Mac link (`host/http/mac-link.ts`), made at the first pairing: the iPhone app dials this Mac by its public half. */
  macLinkKey: join(LIFE_STATE_DIR, "mac-link.key"),
  /**
   * His account on the bridges' homeserver (`sources/matrix/matrix-homeserver.ts`): `{password, token}`, written when `bun life bridge`
   * sets the homeserver up. Beside the homeserver, which every install on this Mac shares (`MACHINE_DIR`).
   */
  matrix: join(MACHINE_DIR, "bridges", "owner.json"),
  /** His sign-in form for a network that remembers it (`remembersForm`; LINE's email and password), by network: written by `rememberForm` alone. */
  networkForms: join(MACHINE_DIR, "bridges", "sign-in-forms.json"),
  /** Life's own sign-in: its key, the apps and their tokens. */
  oauth: join(LIFE_STATE_DIR, "oauth", "state.json"),
  /** Capped, short-TTL pending `/oauth2/register` entries (separate lock from `oauth`, never exported). */
  oauthPending: join(LIFE_STATE_DIR, "oauth", "pending.json"),
  /** Connected 1Password service account (`{token, vaultId, vaultName}`, `host/site-sign-in/one-password-vault.ts`): never exported or backed up. */
  onePassword: join(LIFE_STATE_DIR, "1password.json"),
  /** The key a card's push id is made with (`pushIdOf`, `core/push-id.ts`); it never leaves the Mac. */
  pushIdKey: join(LIFE_STATE_DIR, "push-id.key"),
  /**
   * The keys the sign-in command made, OpenRouter's: written by `life sign-in` alone, and loaded into the helper's
   * environment at its start, winning over the environment, so a newer sign-in is never shadowed by an older copy.
   */
  signInKeys: join(LIFE_STATE_DIR, "sign-in-keys.json"),
  /**
   * Voice's secrets (its tokens): Life writes it in `host/processes/voice.ts` alone (`mintVoiceSecrets`).
   */
  voiceSecrets: join(APP_MACHINE_DIR, "voice-quiet", "secrets.json"),
};

type Secret = keyof typeof SECRETS;

/** Every folder of secret files, each written only by `writePrivate` and left out of an export like `SECRETS`. */
export const SECRET_DIRS = {
  /** Per-pairing Live Activity delivery keys. A restored host needs fresh registration from the phone. */
  activityBindings: join(LIFE_STATE_DIR, "activity-bindings"),
  /**
   * Explicitly opted-in retained browser profiles (`host/platform/browser-profiles.ts`): registry and per-account
   * Chromium cookies/storage. Mode 0700/0600, kept out of every export, backup and restore.
   */
  browserProfiles: join(LIFE_STATE_DIR, "browser-profiles"),
  /**
   * Paired peer Lives (`host/connector/peer-store.ts`): peer endpoint ids, pairing invites, exchange ledger and inbound
   * queue. Mode 0700/0600, kept out of every export and backup.
   */
  peers: join(LIFE_STATE_DIR, "peers"),
  /**
   * Private plugin chat home (`agent-service/runtimes/t3/t3-plugin-chat.ts`): `auth.json` (the plugin's chat key),
   * Pi's chat sessions and chat state. Kept out of every export and backup; preserved in place beside `EMBEDDED_T3_BASE`
   * on local restores.
   */
  pluginChat: join(LIFE_STATE_DIR, "plugin-chat"),
  /**
   * Per-plugin secret stores (`plugins/plugin-secrets.ts`): mode 0700/0600, excluded from every export and backup.
   */
  pluginSecrets: join(LIFE_STATE_DIR, "plugin-secrets"),
  /**
   * The web address (`host/http/web-address.ts`): its ACME account key, its TLS key, its certificate and its state. It
   * stays on this Mac: TLS ends here, so no one else, the web relay included, can read what passes; a new Mac gets a new
   * address (`docs/use/move.md`).
   */
  webAddress: join(LIFE_STATE_DIR, "web-address"),
};

/**
 * Writes a file only its owner reads (the sign-in's key, the bridges' account), whole or not at all: to a
 * temporary file beside it, then renamed over it, so a crash mid-write never leaves a key that no longer parses, and no
 * reader sees half of one.
 */
export const writeSecret = (name: Secret, text: string) =>
  writePrivate(SECRETS[name], text);

/** Writes `path`, a secret file (`SECRETS`, one in a folder `SECRET_DIRS` names, or a file that may carry one: a bridge's config), as `writeSecret` does. */
export function writePrivate(path: string, text: string | Uint8Array) {
  publishPrivate(path, text, "replace");
}

export function publishPrivate(
  path: string,
  text: string,
  mode: "create",
  parseWinner?: (value: string) => string | undefined
): string;
export function publishPrivate(
  path: string,
  text: string | Uint8Array,
  mode: "replace"
): void;
export function publishPrivate(
  path: string,
  text: string | Uint8Array,
  mode: "replace" | "create",
  parseWinner: (value: string) => string | undefined = (value) =>
    KEY.test(value) ? value : undefined
) {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  // A collision belongs to another writer. Only clean up after exclusive creation.
  let published = text;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text);
    } catch (error) {
      try {
        closeSync(fd);
      } catch {
        /* Preserve the write error. */
      }
      throw error;
    }
    closeSync(fd);
    chmodSync(tmp, 0o600);
    if (mode === "replace") {
      renameSync(tmp, path);
      return;
    }
    try {
      linkSync(tmp, path);
    } catch (error) {
      const winner = readWinner(path, parseWinner);
      if (winner === undefined) throw error;
      published = winner;
    }
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* Preserve the publication error. */
    }
    throw error;
  }
  unlinkSync(tmp);
  return published;
}

function readWinner(
  path: string,
  parseWinner: (value: string) => string | undefined
) {
  try {
    if (!lstatSync(path).isFile()) return undefined;
    return parseWinner(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The keys the sign-in command made, by name: `{}` without the file or when it doesn't parse. */
export function readSignInKeys(): Record<string, string> {
  try {
    const parsed = z
      .record(z.string(), z.unknown())
      .safeParse(JSON.parse(readFileSync(SECRETS.signInKeys, "utf8")));
    if (!parsed.success) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed.data).flatMap(([k, v]): [string, string][] =>
        typeof v === "string" && v !== "" ? [[k, v]] : []
      )
    );
  } catch {
    return {};
  }
}

/** Adds a key the sign-in command made to its file, every other key kept. */
export function writeSignInKey(name: string, value: string) {
  writeSecret(
    "signInKeys",
    JSON.stringify({ ...readSignInKeys(), [name]: value })
  );
}

/** The sign-in keys into this process's environment, over whatever copy it started with. */
export function loadSignInKeys() {
  for (const [name, value] of Object.entries(readSignInKeys())) {
    process.env[name] = value;
  }
}

/**
 * Reads the configured OpenRouter key from Life's sign-in keys first (`SECRETS.signInKeys`), else `Bun.env`;
 * undefined when absent or blank. Never reads voice's `server.env`.
 */
export function readOpenRouterKey(
  signInKeys: Record<string, string | undefined> = readSignInKeys(),
  env: Record<string, string | undefined> = Bun.env
): string | undefined {
  const fromSignIn = signInKeys.OPENROUTER_API_KEY?.trim();
  if (typeof fromSignIn === "string" && fromSignIn !== "") {
    return fromSignIn;
  }
  const fromEnv = env.OPENROUTER_API_KEY?.trim();
  return typeof fromEnv === "string" && fromEnv !== "" ? fromEnv : undefined;
}

/**
 * Whether `given` is the secret `want`, in constant time, compared as bytes (a string's length in characters is not);
 * never for an empty secret.
 */
export function same(given: string, want: string) {
  return sameSecret(given, want);
}

const KEY = /^[0-9a-f]{64}$/;
/**
 * A random secret in its file (`path`, its own by default; a frozen copy's for that copy), made once, then read:
 * written whole to a file of its own, then linked in place, which fails if another process got there first (its key it
 * is), so no reader ever sees half a key or an empty one.
 */
export function secretIn(
  name: "chatFileKey" | "localKey" | "macLinkKey" | "pushIdKey",
  path = SECRETS[name]
): string {
  if (existsSync(path)) {
    const key = readFileSync(path, "utf8");
    if (KEY.test(key)) {
      return key;
    }
    rmSync(path, { force: true });
  }
  return publishPrivate(path, randomBytes(32).toString("hex"), "create");
}
