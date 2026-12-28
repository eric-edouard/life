import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import type { GogRunner } from "../../core/gog";
import {
  CONTACTS_SCOPE,
  gogCall,
  gogClient,
  gogJson,
  gogKeyringPassword,
  readRefusedScopes,
  recordGoogleConsentRevision,
} from "../../core/gog";
import { LIFE_CODE_DIR } from "../../core/paths";
import { writeSecret } from "../../core/secret";
import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import { isMailAddress } from "../../sources/shared/normalize";
import { settleReportSignIn } from "../outputs/report-delivery";
import { changeSetting } from "../settings/settings-gate";

// Connect Google: one of the owner's Google accounts signed in through gog, so Life can read Gmail, his Google
// calendar, Google Tasks and his Google Contacts, and send mail from that address (`bun life connect-google <address>`).
// `connectGoogle` itself only performs the OAuth sign-in; `cli.ts`'s `connect-google` command calls
// `applyGoogleConnectDefaults` to wire `gmail`, `appointmentsCalendar` and `todoList` when unset.
// Privacy: the sign-in goes between this computer and Google; the tokens stay in gog's file keyring on this computer,
// never at Life's developer, and what Life reads with them reaches only the AI he chose (SECURITY.md).

/** How long the sign-in is given: gog's own `--timeout=5m` for his answer in the browser, and a moment more. */
const AUTH_MS = 6 * MIN;

/** gog's words for a sign-in that stopped short: a timeout, a cancel, Google's `access_denied`. */
const NOT_FINISHED_WORDS =
  /timed out|timeout waiting|deadline exceeded|cancel|access_denied|didn't answer|interrupt/iu;

/** Google Workspace admin policy blocks (explicit OAuth or browser policy errors). */
const WORKSPACE_BLOCKED_WORDS =
  /admin_policy_enforced|org_internal|not authorized to access google workspace|blocked by your organization/iu;

/** What `connectGoogle` runs gog through, and the client JSON this build carries; a test passes both. */
interface ConnectOptions {
  /** The JSON `scripts/packaging/app.ts` copied in, `<LIFE_CODE_DIR>/google-client.json` by default. */
  clientFile?: string;
  /** How gog is run; a test passes its own (`gogJson`'s own default runs it for real). */
  run?: GogRunner;
}

/** What `gog auth add` is asked for one address, whether his browser opens here or on his phone. */
const googleAddArgs = (address: string): string[] => [
  "add",
  address,
  "--services=gmail,calendar,tasks",
  "--gmail-scope=read-send",
  `--extra-scopes=${CONTACTS_SCOPE}`,
  "--force-consent",
  "--timeout=5m",
];

/** The sign-in's command and environment with its browser on another device: `--manual` reads the redirect on stdin. */
export const googleManualCall = (address: string) =>
  gogCall("auth", undefined, [...googleAddArgs(address), "--manual"]);

/**
 * What a sign-in needs before it starts: gog holds a keyring password (made here once, if Life has none yet) and an
 * OAuth client under Life's own name (`gogClient`, from this build's JSON unless he stored his own). Everything goes
 * through `gogJson`, so `core/gog.ts` stays the one place naming gog.
 */
export async function prepareGoogleSignIn(
  address: string,
  o: ConnectOptions = {}
): Promise<void> {
  if (!isMailAddress(address)) {
    throw new Error(`"${address}" isn't a mail address.`);
  }
  /** One `gog auth` call, its JSON answer; a failure is gog's own words. */
  const call = <T>(args: string[]) =>
    gogJson<T>("auth", undefined, args, o.run, MIN);
  // The keyring's password is made once and read later as `gogCall` finds it: a second one would lose the tokens.
  const keyringPassword = gogKeyringPassword();
  if (keyringPassword === undefined || keyringPassword === "") {
    writeSecret("gogKeyring", randomBytes(32).toString("base64url"));
  }
  // Life's OAuth client, in gog's own bucket: a client he stored himself under that name stays.
  const client = gogClient();
  const listed = await call<{ clients?: { client?: string }[] }>([
    "credentials",
    "list",
  ]);
  if (!(listed.clients ?? []).some((c) => c.client === client)) {
    const file = o.clientFile ?? join(LIFE_CODE_DIR, "google-client.json");
    if (!existsSync(file)) {
      throw new Error(
        `This build has no Google client: store your own with \`gog auth credentials set <file> --client ${client}\`, then connect again.`
      );
    }
    await call(["credentials", "set", file, `--client=${client}`]);
  }
}

/** After gog took the sign-in: his consent is recorded, a scope he left unticked refuses it, and a whole one mends a report refused for it. */
export async function confirmGoogleSignIn(
  address: string,
  run?: GogRunner
): Promise<void> {
  recordGoogleConsentRevision();
  // His consent screen lets him untick boxes: signed in short of a scope is no sign-in Life can read with.
  const refused = await readRefusedScopes(address, run);
  if (refused.length > 0) {
    throw new Error(
      `Google didn't grant everything for ${address} (${refused.join(", ")}): connect again and tick every box.`
    );
  }
  settleReportSignIn(address);
}

/** Signs `address` in: `gog` opens his browser on this computer for Google's consent. */
export async function connectGoogle(
  address: string,
  o: ConnectOptions = {}
): Promise<void> {
  await prepareGoogleSignIn(address, o);
  // His sign-in, in his own browser on a loopback port: no `--no-input`, which would stop gog from opening it.
  try {
    await gogJson("auth", undefined, googleAddArgs(address), o.run, AUTH_MS);
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    throw new Error(signInWhyOf(words), { cause: error });
  }
  await confirmGoogleSignIn(address, o.run);
}

/**
 * Turns on Google's defaults after `connectGoogle` succeeds (owner's ruling, 6 Dec 2026): adds `"gmail"` to `sources`
 * if absent, and seeds `appointmentsCalendar` and `todoList` (Google Tasks) on `address` when unset.
 */
export async function applyGoogleConnectDefaults(address: string) {
  const cur = settings();
  const google = SOURCES.find((s) => s.googleAccount)?.name;
  const sources =
    google === undefined || google === "" || cur.sources.includes(google)
      ? undefined
      : [...cur.sources, google];
  const appointmentsCalendar = cur.appointmentsCalendar
    ? undefined
    : { account: address, calendar: "primary" };
  const todoList = cur.todoList
    ? undefined
    : ({ account: address, backend: "google" } as const);
  const changes = [
    ...(appointmentsCalendar
      ? [{ key: "appointmentsCalendar", value: appointmentsCalendar }]
      : []),
    ...(sources ? [{ key: "sources", value: sources }] : []),
    ...(todoList ? [{ key: "todoList", value: todoList }] : []),
  ];
  if (changes.length > 0) {
    await changeSetting(changes, "setup: connected Google", "setup", {
      by: "tap",
    });
  }
}

/** What setup shows when a Google Workspace admin blocks OAuth for Life. */
export const SIGN_IN_WORKSPACE_BLOCKED =
  "Your Google Workspace admin blocked Life. Ask your admin to allow it, or connect a personal Google account.";

/** What setup shows when he closed, refused or let the browser's sign-in run out. */
export const SIGN_IN_NOT_FINISHED =
  "Sign-in wasn't finished. If you use Google Workspace, your admin may have blocked Life. Try again or skip for now.";

/** What setup shows for gog's words: Workspace policy guidance, plain words for a sign-in he didn't finish, else gog's own words. */
export const signInWhyOf = (gogWords: string): string => {
  if (WORKSPACE_BLOCKED_WORDS.test(gogWords)) {
    return SIGN_IN_WORKSPACE_BLOCKED;
  }
  return NOT_FINISHED_WORDS.test(gogWords) ? SIGN_IN_NOT_FINISHED : gogWords;
};
