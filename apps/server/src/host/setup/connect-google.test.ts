import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import {
  gogClient,
  gogKeyringPassword,
  readAccountsShortOfGrant,
  readGoogleConsentRevision,
} from "../../core/gog";
import { SECRETS } from "../../core/secret";
import * as schedule from "../../memory/runs/schedule";
import {
  applyGoogleConnectDefaults,
  connectGoogle,
  SIGN_IN_NOT_FINISHED,
  SIGN_IN_WORKSPACE_BLOCKED,
  signInWhyOf,
} from "./connect-google";

const ANA = "ana@example.test";
/** A 32-byte secret in base64url: how the keyring password is made. */
const KEYRING = /^[\w-]{43}$/;

beforeEach(() => {
  delete process.env.GOG_KEYRING_PASSWORD;
  delete process.env.GOG_CLIENT;
  rmSync(SECRETS.gogKeyring, { force: true });
});
afterEach(() => {
  rmSync(SECRETS.gogKeyring, { force: true });
});

/** What a call did: which `auth` verb, `credentials`' own for a pair. */
const did = (cmd: string[]) => (cmd[2] === "credentials" ? cmd[3] : cmd[2]);

/** How a made-up gog answers a command. */
type GogRun = (
  cmd: string[]
) => Promise<{ code: number; stderr: string; stdout: string }>;

/**
 * A made-up gog holding the clients named: its `credentials list` answers them, a read of a service in `refused` answers
 * Google's 403, everything else succeeds. `calls` holds its `auth` calls alone.
 */
function gog(clients: string[] = [], refused: string[] = []) {
  const calls: string[][] = [];
  const run: GogRun = (cmd: string[]) => {
    const ok = (stdout: string) =>
      Promise.resolve({ code: 0, stderr: "", stdout });
    if (cmd[1] !== "auth") {
      return refused.includes(cmd[1] ?? "")
        ? Promise.resolve({
            code: 6,
            stderr: "",
            stdout: JSON.stringify({
              error: {
                class: "permission_denied",
                code: 6,
                message: "Google API error (403 insufficientPermissions)",
              },
            }),
          })
        : ok("{}");
    }
    calls.push(cmd);
    return did(cmd) === "list"
      ? ok(JSON.stringify({ clients: clients.map((client) => ({ client })) }))
      : ok("{}");
  };
  return { calls, run };
}

/** A file that looks like the Desktop OAuth client `scripts/packaging/app.ts` copies in. */
function clientFile() {
  const file = join(mkdtempSync(join(tmpdir(), "google-client-")), "c.json");
  writeFileSync(
    file,
    JSON.stringify({
      installed: {
        client_id: "123-made-up.apps.googleusercontent.com",
        client_secret: "made-up",
      },
    })
  );
  return file;
}

test("the client this build carries goes into gog's own bucket, then his sign-in asks for what Life reads", async () => {
  const g = gog();
  await connectGoogle(ANA, { clientFile: clientFile(), run: g.run });
  expect(g.calls[0]).toEqual([
    "gog",
    "auth",
    "credentials",
    "list",
    "--json",
    "--no-input",
  ]);
  expect(g.calls[1]?.slice(0, 5)).toEqual([
    "gog",
    "auth",
    "credentials",
    "set",
    expect.stringContaining("c.json"),
  ]);
  expect(g.calls[1]).toContain("--client=life");
  expect(g.calls[2]).toEqual([
    "gog",
    "auth",
    "add",
    ANA,
    "--services=gmail,calendar,tasks",
    "--gmail-scope=read-send",
    "--extra-scopes=https://www.googleapis.com/auth/contacts.readonly",
    "--force-consent",
    "--timeout=5m",
    "--json",
  ]);
  // The keyring's password is made here, once: gog reads the same one at every later call.
  expect(gogKeyringPassword()).toMatch(KEYRING);
});

test("a client gog already holds under Life's name, or his own name, stays as it is", async () => {
  const kept = gog(["life"]);
  await connectGoogle(ANA, {
    clientFile: "/nowhere/client.json",
    run: kept.run,
  });
  expect(kept.calls.map(did)).toEqual(["list", "add"]);

  const own = gog(["his-own"]);
  process.env.GOG_CLIENT = "his-own";
  await connectGoogle(ANA, { run: own.run });
  expect(own.calls.map(did)).toEqual(["list", "add"]);
});

test("re-consent refreshes a cached partial Google grant", async () => {
  const accounts = [{ address: ANA, scopes: [], valid: true }];
  const partial = gog(["life"], ["calendar"]);
  const full = gog(["life"]);
  const read = (run: typeof full.run) =>
    readAccountsShortOfGrant(accounts, readGoogleConsentRevision(), run);
  await expect(connectGoogle(ANA, { run: partial.run })).rejects.toThrow(
    "Google didn't grant everything"
  );
  expect(await read(partial.run)).toEqual([ANA]);
  expect(await read(full.run)).toEqual([ANA]);
  await connectGoogle(ANA, { run: full.run });
  const failed = () =>
    Promise.resolve({ code: 1, stderr: "timeout", stdout: "" });
  const timer = spyOn(performance, "now").mockReturnValue(performance.now());
  try {
    expect(await read(failed)).toBeNull();
    expect(await read(full.run)).toBeNull();
    timer.mockReturnValue(performance.now() + MIN + 1);
    expect(await read(full.run)).toEqual([]);
  } finally {
    timer.mockRestore();
  }
});

test("a sign-in Google granted less than Life reads is refused, naming what's missing (#1667)", async () => {
  const g = gog(["life"], ["calendar", "tasks"]);
  await expect(connectGoogle(ANA, { run: g.run })).rejects.toThrow(
    `Google didn't grant everything for ${ANA} (https://www.googleapis.com/auth/calendar, https://www.googleapis.com/auth/tasks): connect again and tick every box.`
  );
});

test("a build with no Google client says so in one sentence, and nothing is signed in", async () => {
  const g = gog();
  await expect(
    connectGoogle(ANA, { clientFile: "/nowhere/client.json", run: g.run })
  ).rejects.toThrow(
    "This build has no Google client: store your own with `gog auth credentials set <file> --client life`, then connect again."
  );
  expect(g.calls.map(did)).toEqual(["list"]);
});

test("a sign-in he didn't finish in the browser reads as plain words, not gog's", async () => {
  for (const words of [
    "timed out waiting for OAuth callback",
    "timeout waiting for the browser",
    "context deadline exceeded",
    "oauth error: access_denied",
    "authorization canceled",
    "gog didn't answer",
  ]) {
    expect(signInWhyOf(words)).toBe(SIGN_IN_NOT_FINISHED);
  }
  expect(signInWhyOf("keyring is locked")).toBe("keyring is locked");
  // A flag gog doesn't know is a real error to act on, though it names `--timeout`: its words stay.
  expect(signInWhyOf("unknown flag: --timeout")).toBe(
    "unknown flag: --timeout"
  );
  const g = gog(["life"]);
  const run: GogRun = (cmd: string[]) =>
    cmd[2] === "add"
      ? Promise.resolve({
          code: 1,
          stderr: "oauth error: access_denied",
          stdout: "",
        })
      : g.run(cmd);
  await expect(connectGoogle(ANA, { run })).rejects.toThrow(
    SIGN_IN_NOT_FINISHED
  );
  for (const wsWords of [
    "oauth error: admin_policy_enforced",
    "error: org_internal",
    "gog is not authorized to access Google Workspace",
  ]) {
    expect(signInWhyOf(wsWords)).toBe(SIGN_IN_WORKSPACE_BLOCKED);
  }
  expect(SIGN_IN_NOT_FINISHED).toContain("Google Workspace");
});

test("nightly-report-by-email: a sign-in stands when the report's own record can't be changed", async () => {
  const settling = spyOn(
    schedule,
    "forgetNightlyDeliveryFailure"
  ).mockImplementation(() => {
    throw new Error("lock held");
  });
  try {
    await connectGoogle(ANA, { run: gog([gogClient()]).run });
    expect(settling).toHaveBeenCalledTimes(1);
  } finally {
    settling.mockRestore();
  }
});

test("an address that isn't one is refused before gog runs", async () => {
  const g = gog();
  await expect(connectGoogle("not-an-address", { run: g.run })).rejects.toThrow(
    `"not-an-address" isn't a mail address.`
  );
  expect(g.calls).toEqual([]);
  expect(gogKeyringPassword()).toBeUndefined();
});

test("applyGoogleConnectDefaults enables gmail, primary appointmentsCalendar and Google Tasks when unset, and preserves existing choices", async () => {
  const { setSettings, settings } = await import("../../core/settings");
  const before = settings();
  try {
    setSettings({
      appointmentsCalendar: undefined,
      sources: [],
      todoList: undefined,
    });
    await applyGoogleConnectDefaults(ANA);
    expect(settings().sources).toContain("gmail");
    expect(settings().appointmentsCalendar).toEqual({
      account: ANA,
      calendar: "primary",
    });
    expect(settings().todoList).toEqual({
      account: ANA,
      backend: "google",
    });

    // Existing calendar and to-do backend are not overwritten on a second account.
    await applyGoogleConnectDefaults("other@example.com");
    expect(settings().appointmentsCalendar?.account).toBe(ANA);
    expect(settings().todoList).toEqual({ account: ANA, backend: "google" });
  } finally {
    setSettings({
      appointmentsCalendar: before.appointmentsCalendar,
      sources: before.sources,
      todoList: before.todoList,
    });
  }
});
