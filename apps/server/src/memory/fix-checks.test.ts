import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRIDGES } from "../sources/matrix";
import { checksOf } from "./checks";
import { inputs } from "./checks-test-inputs";
import { fixesOf, signInsOf, withPins } from "./fix-checks";

const budget = (spent: number, projected: number) => ({
  isPassed: spent >= 50,
  monthly: 50,
  projected,
  spent,
});

test("the fix list: a bridge to sign in (signed out, or never linked) points to the Mac, and the month's amount only while its pace would pass it and it is not passed yet", () => {
  const signIns = [
    { label: "LINE", name: "line", state: "signed-out" as const },
    { label: "Telegram", name: "telegram", state: "never-linked" as const },
  ];
  expect(fixesOf(signIns, undefined, "2026-11")).toMatchObject([
    {
      context:
        "LINE signed Life out, so its messages stop reaching Life until you sign back in from the Life menu bar on your Mac.",
      network: "line",
      options: ["later"],
      question: "Sign in to LINE again in Life on your Mac.",
      ref: "fix:signed-out/line",
      title: "Sign LINE back in",
    },
    {
      network: "telegram",
      options: ["later"],
      question: "Connect Telegram in Life on your Mac.",
      ref: "fix:not-linked/telegram",
    },
  ]);
  expect(fixesOf([], budget(20, 60), "2026-11")).toMatchObject([
    {
      options: ["raise", "keep"],
      question: "Raise this month's amount to $100?",
      ref: "fix:budget/2026-11",
    },
  ]);
  expect(fixesOf([], budget(20, 45), "2026-11")).toEqual([]);
  expect(fixesOf([], budget(55, 80), "2026-11")).toEqual([]);
  expect(fixesOf([], undefined, "2026-11")).toEqual([]);
});

test("a messaging sign-in fix card offers Later only (cleared automatically once reconnected on Mac)", () => {
  const fixes = fixesOf(
    [{ label: "LINE", name: "line", state: "signed-out" }],
    undefined,
    "2026-11"
  );
  const [card] = checksOf({ ...inputs([]), fixes });
  expect(card?.options.map((o) => o.id)).toEqual(["later"]);
});

test("a failed bridge read is never a change: it keeps the network's last good sign-in, and a read sees it gone only from the bridge's own word", () => {
  const signedOut = {
    label: "LINE",
    name: "line",
    state: "signed-out" as const,
  };
  const read = (logins?: { state?: { state_event?: string } }[]) => [
    { label: "LINE", logins, name: "line" },
  ];
  expect(signInsOf([signedOut], read(undefined))).toEqual([signedOut]);
  expect(signInsOf([], read(undefined))).toEqual([]);
  expect(
    signInsOf([signedOut], read([{ state: { state_event: "CONNECTED" } }]))
  ).toEqual([]);
  expect(signInsOf([], read([]))).toEqual([
    { label: "LINE", name: "line", state: "never-linked" },
  ]);
});

test("a sign-in Life started itself puts its PIN on the card, under the same ref", () => {
  const [fix] = fixesOf(
    [{ label: "LINE", name: "line", pin: "482913", state: "signed-out" }],
    undefined,
    "2026-12"
  );
  expect(fix?.question).toBe("Open LINE on your phone and enter 482913.");
  expect(fix?.ref).toBe("fix:signed-out/line");
});

test("a PIN the watcher got shows at once, before the bridges' read sees LINE signed out", () => {
  const started = join(BRIDGES, "sign-back-in.json");
  mkdirSync(BRIDGES, { recursive: true });
  writeFileSync(
    started,
    JSON.stringify({
      line: { pin: "111222", pinUntil: Date.now() + 60_000, retryAt: 0 },
    })
  );
  try {
    expect(withPins([])).toEqual([
      { label: "LINE", name: "line", pin: "111222", state: "signed-out" },
    ]);
  } finally {
    rmSync(started, { force: true });
  }
});
