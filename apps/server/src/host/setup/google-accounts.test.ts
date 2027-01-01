import { afterEach, beforeEach, expect, test } from "bun:test";

import { recordGoogleConsentRevision } from "../../core/gog";
import type { GoogleAccount } from "../../core/gog";
import { setSettings, settings } from "../../core/settings";
import {
  googleAccountShownOf,
  readGoogleAccountsShown,
  removeGoogleAccount,
} from "./google-accounts";

const NORA = "nora@home.example";
const STUDIO = "nora@studio.example";
const KEYS = [
  "appointmentsCalendar",
  "nightlyReportAccount",
  "pastCalendar",
  "sources",
  "todoList",
] as const;

const before = settings();
const password = process.env.GOG_KEYRING_PASSWORD;
beforeEach(() => {
  process.env.GOG_KEYRING_PASSWORD = "made-up";
  setSettings({
    appointmentsCalendar: { account: NORA, calendar: "primary" },
    nightlyReportAccount: NORA,
    pastCalendar: undefined,
    sources: ["gmail", "notes"],
    todoList: { account: NORA, backend: "google" },
  });
});
afterEach(() => {
  if (password === undefined) {
    delete process.env.GOG_KEYRING_PASSWORD;
  } else {
    process.env.GOG_KEYRING_PASSWORD = password;
  }
  setSettings(Object.fromEntries(KEYS.map((k) => [k, before[k]])));
});

/** A made-up gog holding `held`; a removal takes the account out, unless it is refused. */
function gog(held: string[], refuses: "list" | "remove" | null = null) {
  const accounts = new Set(held);
  const removed: string[][] = [];
  const run = (cmd: string[]) => {
    const [, kind, verb, address] = cmd;
    const isRefused = kind === "auth" && verb === refuses;
    if (kind === "auth" && verb === "remove" && !isRefused) {
      removed.push(cmd);
      accounts.delete(address ?? "");
    }
    const stdout =
      kind === "auth" && verb === "list"
        ? JSON.stringify({
            accounts: [...accounts].map((email) => ({
              email,
              ...(email === STUDIO
                ? { error: "invalid_grant", valid: false }
                : { valid: true }),
            })),
          })
        : "{}";
    return Promise.resolve({
      code: isRefused ? 1 : 0,
      stderr: isRefused ? "a made-up refusal" : "",
      stdout,
    });
  };
  return { removed, run };
}

const working: GoogleAccount = { address: NORA, scopes: [], valid: true };

test("google-accounts-words: each account says only what Life does with it", () => {
  const now = settings();
  expect(googleAccountShownOf(working, false, now)).toEqual({
    about:
      "Life uses its mail, calendar, tasks and contacts, and can send mail from it when you approve.",
    address: NORA,
    line: "Mail, calendar, tasks, contacts",
    needsSignIn: false,
    removal:
      "Life stops reading it and can’t send from it. Your to-do list is there: choose another one in Settings after. Life stops adding appointments to its calendar. The nightly report by email stops.",
  });
  // A second account: the calendar and the to-do list are on the first one.
  const second = { ...working, address: STUDIO };
  expect(googleAccountShownOf(second, false, now)).toMatchObject({
    line: "Mail, contacts",
    removal: "Life stops reading it and can’t send from it.",
  });
  expect(
    googleAccountShownOf(second, false, { ...now, sources: [] })
  ).toMatchObject({
    about: "Life can send mail from it when you approve.",
    line: "Only to send mail",
  });
  expect(googleAccountShownOf(second, true, now)).toMatchObject({
    line: "Google didn’t allow everything.",
    needsSignIn: true,
  });
  // No network says nothing of the sign-in.
  expect(
    googleAccountShownOf(
      { ...second, isUnchecked: true, valid: false },
      false,
      now
    )
  ).toMatchObject({
    line: "Life couldn’t check it just now.",
    needsSignIn: false,
  });
});

test("google-accounts-remove: the account goes, with what was kept on it, and the others stay", async () => {
  const { removed, run } = gog([NORA, STUDIO]);
  expect((await readGoogleAccountsShown(run)).summary).toBe(
    "2 accounts, 1 needs you"
  );
  await removeGoogleAccount(NORA.toUpperCase(), run);
  expect(removed.map((cmd) => cmd.slice(0, 5))).toEqual([
    ["gog", "auth", "remove", NORA, "--force"],
  ]);
  const now = settings();
  expect(now.appointmentsCalendar).toBeUndefined();
  expect(now.nightlyReportAccount).toBeUndefined();
  expect(now.todoList).toBeUndefined();
  expect(now.sources).toEqual(["gmail", "notes"]);
  // Read again at once, not from the minutes-old answer.
  expect(await readGoogleAccountsShown(run)).toMatchObject({
    accounts: [{ address: STUDIO, needsSignIn: true }],
    summary: "1 account, 1 needs you",
  });
});

test("google-accounts-remove-last: Google's source goes off with its last account", async () => {
  const { run } = gog([NORA]);
  await removeGoogleAccount(NORA, run);
  expect(settings().sources).toEqual(["notes"]);
  expect((await readGoogleAccountsShown(run)).summary).toBe("None yet");
});

test("google-accounts-remove-other: another account's removal leaves the settings alone", async () => {
  const { run } = gog([NORA, STUDIO]);
  await removeGoogleAccount(STUDIO, run);
  expect(settings().todoList).toEqual({ account: NORA, backend: "google" });
  expect(settings().sources).toEqual(["gmail", "notes"]);
});

test("google-accounts-unread: a failed read or removal is said, and changes nothing", async () => {
  await expect(
    removeGoogleAccount(NORA, gog([NORA], "list").run)
  ).rejects.toThrow("couldn’t check");
  await expect(
    removeGoogleAccount(NORA, gog([NORA], "remove").run)
  ).rejects.toThrow("couldn’t remove");
  expect(settings().todoList).toEqual({ account: NORA, backend: "google" });
});

test("google-accounts-remove-again: a removal that stopped halfway finishes", async () => {
  const { removed, run } = gog([STUDIO]);
  await removeGoogleAccount(NORA, run);
  expect(removed).toEqual([]);
  expect(settings().todoList).toBeUndefined();
});

test("google-accounts-try-again: a failed read asks once and is said; the next one asks again", async () => {
  recordGoogleConsentRevision();
  const failing = gog([NORA], "list");
  let calls = 0;
  await expect(
    readGoogleAccountsShown((cmd) => {
      calls += 1;
      return failing.run(cmd);
    })
  ).rejects.toThrow("couldn’t check");
  expect(calls).toBe(1);
  // Within the minutes the failed answer is kept, and with no account at all.
  expect((await readGoogleAccountsShown(gog([NORA]).run)).summary).toBe(
    "1 account"
  );
  expect((await readGoogleAccountsShown(gog([]).run)).summary).toBe("None yet");
});
