import { afterEach, beforeEach, describe, expect, it, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "./files";
import type { GogRunner } from "./gog";
import {
  GMAIL_SCOPE,
  GoogleAccessRefused,
  gogCall,
  gogJson,
  googleAccountsOf,
  latestGoogleAccountsIfRead,
  readGoogleAccounts,
  readGoogleAccountsResult,
  readGoogleConsentRevision,
  recordGoogleConsentRevision,
} from "./gog";
import { LIFE_STATE_DIR } from "./paths";
import { exec } from "./proc";
import { SECRETS, writeSecret } from "./secret";

const VAR = "GOG_KEYRING_PASSWORD";
const CLIENT = "GOG_CLIENT";
let had: string | undefined;
let hadClient: string | undefined;
beforeEach(() => {
  had = process.env[VAR];
  hadClient = process.env[CLIENT];
  Reflect.deleteProperty(process.env, VAR);
  Reflect.deleteProperty(process.env, CLIENT);
  rmSync(SECRETS.gogKeyring, { force: true });
});
afterEach(() => {
  rmSync(SECRETS.gogKeyring, { force: true });
  if (had === undefined) {
    Reflect.deleteProperty(process.env, VAR);
  } else {
    process.env[VAR] = had;
  }
  if (hadClient === undefined) {
    Reflect.deleteProperty(process.env, CLIENT);
  } else {
    process.env[CLIENT] = hadClient;
  }
});

test("the command line is the one both callers built before", () => {
  expect(gogCall("calendar", "a@example.test", ["events", "c"])[0]).toEqual([
    "gog",
    "calendar",
    "events",
    "c",
    "--account=a@example.test",
    "--json",
    "--no-input",
  ]);
  expect(
    gogCall("tasks", "a@example.test", ["lists", "list"])[0].slice(0, 3)
  ).toEqual(["gog", "tasks", "lists"]);
});

// Regression case gog-flag-value-split: a `--name value` after a dash value would reach gog as a bare flag, its value a query word.
// Regression case gog-split-flag-every-call: refused only beside a dash value, so only production data caught it.
test("a flag and its value as two words is refused on every call; a known boolean flag is not", () => {
  for (const query of ["-in:drafts", "in:inbox"]) {
    expect(() =>
      gogCall("gmail", "a@example.test", [
        "messages",
        "search",
        query,
        "--max",
        "50",
      ])
    ).toThrow("write --max as --name=value");
  }
  expect(
    gogCall("tasks", "a@example.test", ["list", "--show-completed", "l1"])[0]
  ).toContain("--show-completed");
});

// Regression case gmail-query-read-as-flag: the backfill's "-in:drafts -in:spam" reached gog as the flag `-i`.
test("a value starting with a dash goes after --, every flag before it", () => {
  expect(
    gogCall("gmail", "a@example.test", [
      "messages",
      "search",
      "-in:drafts -in:spam",
      "--max=50",
      "--ids-only",
      "--readonly",
    ])[0]
  ).toEqual([
    "gog",
    "gmail",
    "messages",
    "search",
    "--max=50",
    "--ids-only",
    "--readonly",
    "--account=a@example.test",
    "--json",
    "--no-input",
    "--",
    "-in:drafts -in:spam",
  ]);
});

test("the child gets the keyring password from its file when the process has none, trimmed", () => {
  writeSecret("gogKeyring", "made-up-password\n");
  expect(gogCall("tasks", "a", [])[1].env[VAR]).toBe("made-up-password");
});

test("the process's own variable wins over the file", () => {
  writeSecret("gogKeyring", "from-file");
  process.env[VAR] = "from-shell";
  expect(gogCall("tasks", "a", [])[1].env[VAR]).toBe("from-shell");
});

test("no file and no variable leaves the environment as it is", () => {
  expect(gogCall("tasks", "a", [])[1].env[VAR]).toBeUndefined();
});

test("the keyring is always a file and the client is Life's, unless the process names its own", () => {
  const [, { env }] = gogCall("calendar", "a", []);
  expect(env.GOG_KEYRING_BACKEND).toBe("file");
  expect(env.GOG_CLIENT).toBe("life");
  process.env[CLIENT] = "his-own";
  expect(gogCall("calendar", "a", [])[1].env.GOG_CLIENT).toBe("his-own");
});

test("a call that names no account leaves it out; the sign-in keeps its prompts", () => {
  expect(gogCall("auth", undefined, ["list", "--check"])[0]).toEqual([
    "gog",
    "auth",
    "list",
    "--check",
    "--json",
    "--no-input",
  ]);
  expect(
    gogCall("auth", undefined, ["add", "ana@example.test"])[0]
  ).not.toContain("--no-input");
});

test("an account is what gog reports: its address, its check and its scopes", () => {
  expect(
    googleAccountsOf({
      accounts: [
        {
          email: "ana@example.test",
          scopes: ["https://www.googleapis.com/auth/gmail-send.readonly"],
          valid: true,
        },
        { email: "bo@example.test", valid: false },
        { valid: true },
      ],
    })
  ).toEqual([
    {
      address: "ana@example.test",
      scopes: ["https://www.googleapis.com/auth/gmail-send.readonly"],
      valid: true,
    },
    {
      address: "bo@example.test",
      scopes: [],
      valid: false,
    },
  ]);
  expect(googleAccountsOf({})).toEqual([]);
});

test("a gog call's answer is parsed; a failure or a kill is gog's own words", async () => {
  const run =
    (answer: Partial<Awaited<ReturnType<GogRunner>>>): GogRunner =>
    () =>
      Promise.resolve({
        code: 0,
        killed: null,
        stderr: "",
        stdout: "",
        timedOut: false,
        ...answer,
      });
  expect(
    await gogJson("auth", undefined, ["list"], run({ stdout: '{"a":1}' }))
  ).toEqual({ a: 1 });
  // gog says nothing: an empty answer, not a crash.
  expect(await gogJson("auth", undefined, ["list"], run({}))).toEqual({});
  await expect(
    gogJson(
      "auth",
      undefined,
      ["list"],
      run({ code: 1, stderr: " invalid_grant " })
    )
  ).rejects.toThrow("invalid_grant");
  // A call killed before it answered is a failure too: its stdout is the words when stderr says nothing.
  await expect(
    gogJson(
      "auth",
      undefined,
      ["list"],
      run({ killed: "SIGTERM", stdout: "too slow" })
    )
  ).rejects.toThrow("too slow");
});

test("gog keeps confirmed setup refusals distinct from a killed or unrelated read", async () => {
  const scope = {
    code: 6,
    stdout: JSON.stringify({
      error: {
        class: "permission_denied",
        code: 6,
        message:
          "Google API error (403 insufficientPermissions): missing grant",
      },
    }),
  };
  const read = (answer: Partial<Awaited<ReturnType<GogRunner>>>) =>
    gogJson("tasks", "list@example.test", ["lists", "list"], () =>
      Promise.resolve({
        code: 1,
        stderr: "insufficient disk permission",
        stdout: "",
        ...answer,
      })
    );
  await expect(read({ code: 4 })).rejects.toMatchObject({
    reason: "google_sign_in",
  });
  await expect(read(scope)).rejects.toMatchObject({ reason: "google_scope" });
  for (const failed of [
    { code: 4, killed: "SIGTERM" },
    { ...scope, killed: "SIGTERM" },
    { ...scope, code: 8 },
    { code: 6, stdout: "{" },
    {
      code: 6,
      stdout: scope.stdout.replace("insufficientPermissions", "quota"),
    },
    { code: 1, stderr: "invalid_grant" },
  ]) {
    await expect(read(failed)).rejects.not.toBeInstanceOf(GoogleAccessRefused);
  }
});

const EXIT_TWO = 2;

describe("gog-killed-empty-output", () => {
  it("gog-killed-fallback-message: throws a readable fallback when killed or non-zero with no output", async () => {
    const run =
      (answer: object) =>
      (): Promise<{
        code: number;
        killed?: unknown;
        stderr: string;
        stdout: string;
      }> =>
        Promise.resolve({ code: 0, stderr: "", stdout: "", ...answer });
    await expect(
      gogJson("auth", undefined, ["list"], run({ killed: "SIGTERM" }))
    ).rejects.toThrow("gog didn't answer");
    await expect(
      gogJson("auth", undefined, ["list"], run({ code: EXIT_TWO }))
    ).rejects.toThrow("gog exited with code 2");
    // Real `exec` returns `killed: null` on normal non-zero exit; keep the exit code fallback.
    await expect(
      gogJson("auth", undefined, ["list"], () => exec(["sh", "-c", "exit 2"]))
    ).rejects.toThrow("gog exited with code 2");
  });
});

test("google-unchecked-offline: an account gog couldn't try is unchecked, not signed out; only a refused token is", () => {
  const accounts = (error: string) =>
    googleAccountsOf({
      accounts: [{ email: "a@example.com", error, valid: false }],
    });
  expect(
    accounts(
      'Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host'
    )[0]?.isUnchecked
  ).toBe(true);
  expect(
    accounts(
      "OAuth token expired or revoked (invalid_grant); run 'gog auth add <email>' to re-authorize."
    )[0]?.isUnchecked
  ).toBeUndefined();
});

describe("gog-accounts.json cache", () => {
  const cachePath = join(LIFE_STATE_DIR, "gog-accounts.json");
  const revisionPath = join(LIFE_STATE_DIR, "google-consent-revision");
  const sampleRun: GogRunner = () =>
    Promise.resolve({
      code: 0,
      stderr: "",
      stdout: JSON.stringify({
        accounts: [
          {
            email: "ana@example.test",
            scopes: [GMAIL_SCOPE],
            valid: true,
          },
        ],
      }),
    });

  beforeEach(() => {
    rmSync(cachePath, { force: true, recursive: true });
    rmSync(revisionPath, { force: true });
    process.env[VAR] = "test-keyring-password";
  });

  afterEach(() => {
    rmSync(cachePath, { force: true, recursive: true });
    rmSync(revisionPath, { force: true });
    latestGoogleAccountsIfRead();
  });

  it("persists accounts on read and invalidates memory and disk when consent revision changes", async () => {
    recordGoogleConsentRevision();
    const rev1 = readGoogleConsentRevision();
    const accounts = await readGoogleAccounts(sampleRun);
    expect(accounts).toEqual([
      { address: "ana@example.test", scopes: [GMAIL_SCOPE], valid: true },
    ]);
    expect(readJson(cachePath)).toEqual({ accounts, revision: rev1 });
    expect(latestGoogleAccountsIfRead()).toEqual(accounts);

    // Changing consent revision invalidates both in-memory latestAccounts and stale disk cache.
    recordGoogleConsentRevision();
    expect(latestGoogleAccountsIfRead()).toBeUndefined();

    // Cold-start read picks up a valid disk cache matching the current consent revision.
    const rev2 = readGoogleConsentRevision();
    writeFileSync(cachePath, JSON.stringify({ accounts, revision: rev2 }));
    expect(latestGoogleAccountsIfRead()).toEqual(accounts);
  });

  it("keeps a failed check distinct from a successful empty list, including a cache hit", async () => {
    recordGoogleConsentRevision();
    const failed = { accounts: [], failed: true };
    const result = await readGoogleAccountsResult(() =>
      Promise.resolve({ code: 1, stderr: "unavailable", stdout: "" })
    );
    expect(result).toEqual(failed);
    expect(await readGoogleAccountsResult(sampleRun)).toEqual(failed);
    recordGoogleConsentRevision();
    expect(
      await readGoogleAccountsResult(() =>
        Promise.resolve({ code: 0, stderr: "", stdout: '{"accounts":[]}' })
      )
    ).toEqual({ accounts: [], failed: false });
  });

  it("ignores malformed or wrong-shape cache files", () => {
    recordGoogleConsentRevision();
    const rev = readGoogleConsentRevision();
    mkdirSync(LIFE_STATE_DIR, { recursive: true });

    writeFileSync(cachePath, "{not valid json");
    expect(latestGoogleAccountsIfRead()).toBeUndefined();

    writeFileSync(
      cachePath,
      JSON.stringify({ accounts: "not-an-array", revision: rev })
    );
    expect(latestGoogleAccountsIfRead()).toBeUndefined();

    writeFileSync(
      cachePath,
      JSON.stringify({
        accounts: [{ address: "", scopes: [], valid: true }],
        revision: rev,
      })
    );
    expect(latestGoogleAccountsIfRead()).toBeUndefined();
  });

  it("does not throw from readGoogleAccounts when writing the cache fails", async () => {
    recordGoogleConsentRevision();
    mkdirSync(cachePath, { recursive: true });
    const accounts = await readGoogleAccounts(sampleRun);
    expect(accounts).toEqual([
      { address: "ana@example.test", scopes: [GMAIL_SCOPE], valid: true },
    ]);
    expect(latestGoogleAccountsIfRead()).toEqual(accounts);
  });

  it("skips writing gog-accounts.json when persist is false, then persists on a normal read", async () => {
    recordGoogleConsentRevision();
    const rev = readGoogleConsentRevision();
    const accounts = await readGoogleAccounts(sampleRun, { persist: false });
    expect(accounts).toEqual([
      { address: "ana@example.test", scopes: [GMAIL_SCOPE], valid: true },
    ]);
    expect(readJson(cachePath)).toBeUndefined();
    expect(latestGoogleAccountsIfRead()).toEqual(accounts);

    await readGoogleAccounts(sampleRun);
    expect(readJson(cachePath)).toEqual({ accounts, revision: rev });
  });
});
