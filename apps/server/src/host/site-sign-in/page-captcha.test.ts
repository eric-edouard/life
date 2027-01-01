import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import { MIN } from "../../core/clock";
import { recordDoneSeenIfOpen } from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import { undoOf } from "../owner-requests/answer-undo";
import {
  closeBrowserSessions,
  releaseCaptcha,
} from "../platform/browser-sessions";
import * as captcha from "../platform/captcha";

// A public page's CAPTCHA on a worker's card, with a made-up browser: what each side may do while the page is his, and
// each way it ends. The real browser is driven by `bun run e2e:page-captcha`.

/** What the page shows: a CAPTCHA until he presses it, none, or a browser that broke. */
let shows: "broken" | "captcha" | "none" = "captcha";
/** What happens while his look is on its way. */
let during: () => Promise<void> = () => Promise.resolve();
const PICTURE = { generation: "now", height: 78, picture: "aGk=", width: 304 };
const nothing = (): Promise<void> => Promise.resolve();
void mock.module("../platform/captcha", () => ({
  ...captcha,
  isCaptchaFocused: () => Promise.resolve(shows === "captcha"),
  lookAtCaptcha: async (_page: unknown, press?: { generation: string }) => {
    await during();
    if (shows === "broken") {
      throw new Error("Chrome closed");
    }
    if (press?.generation === "now") {
      shows = "none";
    }
    return shows === "captcha" ? PICTURE : undefined;
  },
  shapeForCaptcha: nothing,
  unshapeForCaptcha: nothing,
}));
const { closeLeftCaptchaCards, solvePageCaptcha, runPublicBrowserUse } =
  await import("./page-captcha");

const TREE = "[1-1] RootWebArea\n  [1-2] button: Search\n  [1-3] div: Check";
const page = {
  click: nothing,
  evaluate: () => Promise.resolve({ document: 1, isLoaded: true }),
  goto: nothing,
  keyPress: nothing,
  locator: () => ({ click: nothing }),
  pageId: "page-1",
  snapshot: () =>
    Promise.resolve({
      formattedTree: `${TREE}\n    [2-4] checkbox: I am human`,
      urlMap: {
        "1-1": "https://example.com/",
        "2-1": "https://www.google.com/recaptcha/api2/anchor",
      },
      xpathMap: {
        "1-1": "/",
        "1-2": "/html[1]/button[1]",
        "1-3": "/html[1]/div[1]",
        "2-1": "/html[1]/div[1]/iframe[1]",
        "2-4": "/html[1]/div[1]/iframe[1]/html[1]/div[1]",
      },
    }),
  title: () => Promise.resolve("Example"),
  url: () => "https://example.com/hours",
};
const launch = z
  .custom<NonNullable<Parameters<typeof runPublicBrowserUse>[1]>>()
  .parse(() =>
    Promise.resolve({
      browser: {
        context: {
          activePage: () => Promise.resolve(page),
          pages: () => Promise.resolve([page]),
        },
      },
      close: nothing,
      leaveDialogs: () => undefined,
      send: () => Promise.resolve({ sessionId: "s" }),
      takeDialogs: () => [],
    })
  );

const wordsOf = async (
  use: Parameters<typeof runPublicBrowserUse>[0]
): Promise<string> => {
  const answer = await runPublicBrowserUse(use, launch);
  return "text" in answer ? answer.text : "";
};
const started = async (): Promise<string> =>
  /session: (\S+)/u.exec(
    await wordsOf({ kind: "start", url: "https://example.com/" })
  )?.[1] ?? "";

const asked = async (
  browser: string,
  {
    assignment = "asg_made_up",
    minutes = 29,
    others = [] as { kind: "link"; url: string }[],
    site = "example.com",
  } = {}
): Promise<string> => {
  const { id } = await submitOwnerRequest(
    "planner",
    {
      ask: "Solve the CAPTCHA",
      context: "Life is reading its opening hours for you.",
      deadline: new Date(Date.now() + minutes * MIN).toISOString(),
      needs: [{ browser, kind: "captcha", site }, ...others],
      onSilence: null,
      options: [{ id: "skip", label: "Skip this site" }],
      question: "Solve it so Life can read the opening hours?",
      title: "example.com is showing a CAPTCHA",
    },
    undefined,
    undefined,
    assignment === "" ? {} : { assignment }
  );
  return id;
};
const lookAt = async (ref: string, press?: { generation: string }) =>
  await solvePageCaptcha({
    cardVersion: (await readOpenRequestForOwner(ref)).cardVersion,
    press: press && { ...press, x: 10, y: 10 },
    ref,
  });

beforeEach(() => {
  shows = "captcha";
  during = nothing;
  rmSync(OWNER_REQUESTS, { force: true });
});
afterEach(async () => {
  await closeBrowserSessions();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("no agent's click or key reaches a CAPTCHA, nor the click of what holds it; the rest of the page is its own", async () => {
  const id = await started();
  for (const ref of ["2-4", "1-3"]) {
    await expect(wordsOf({ id, kind: "click", ref })).rejects.toThrow(
      "owner's to solve"
    );
  }
  await expect(wordsOf({ id, key: "Space", kind: "press" })).rejects.toThrow(
    "owner's to solve"
  );
  expect(await wordsOf({ id, key: "Tab", kind: "press" })).toContain("Search");
  expect(await wordsOf({ id, kind: "click", ref: "1-2" })).toContain("Search");
});

test("a page with no CAPTCHA is not held for him", async () => {
  const id = await started();
  shows = "none";
  await expect(wordsOf({ id, kind: "captcha" })).rejects.toThrow("no CAPTCHA");
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
});

test("held, the browser takes no agent's use; solved, its card is done with no answer of his and the browser is the agent's again", async () => {
  const id = await started();
  expect(await wordsOf({ id, kind: "captcha" })).toContain(
    JSON.stringify({ browser: id, kind: "captcha", site: "example.com" })
  );
  const ref = await asked(id);
  for (const use of [
    { id, kind: "look" },
    { id, kind: "screenshot" },
    { id, kind: "captcha" },
    { id, kind: "goto", url: "https://example.com/" },
  ] as const) {
    await expect(wordsOf(use)).rejects.toThrow("owner has this browser");
  }
  expect(await lookAt(ref)).toMatchObject({
    captcha: PICTURE,
    outcome: "captchaNeeded",
  });
  expect(await lookAt(ref, { generation: "older" })).toMatchObject({
    outcome: "captchaNeeded",
  });
  const { cardVersion } = await readOpenRequestForOwner(ref);
  expect(await lookAt(ref, { generation: "now" })).toMatchObject({
    outcome: "solved",
  });
  const card = readSubmittedRequestById(ref);
  expect([card?.doneSeen?.state, card?.answer]).toEqual(["seen", undefined]);
  // The same call again, its first answer lost on the way.
  expect(await solvePageCaptcha({ cardVersion, ref })).toMatchObject({
    outcome: "solved",
  });
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
  // A second CAPTCHA of the same browser waits on its own card.
  shows = "captcha";
  await wordsOf({ id, kind: "captcha" });
  await expect(wordsOf({ id, kind: "look" })).rejects.toThrow(
    "owner has this browser"
  );
});

test("a browser that breaks or closes withdraws the card with why, never marks it solved", async () => {
  const broken = await started();
  await wordsOf({ id: broken, kind: "captcha" });
  const first = await asked(broken);
  shows = "broken";
  await expect(lookAt(first)).rejects.toThrow("timed out");
  const closed = "web_0123456789abcdef";
  const left = await asked(closed);
  await closeLeftCaptchaCards();
  for (const ref of [first, left]) {
    const card = readSubmittedRequestById(ref);
    expect([card?.withdrawn?.why, card?.doneSeen]).toEqual([
      "the browser that showed the CAPTCHA closed",
      undefined,
    ]);
  }
});

test("a look still on its way when another device solved it says solved, and leaves the agent its browser", async () => {
  const id = await started();
  await wordsOf({ id, kind: "captcha" });
  const ref = await asked(id);
  during = async () => {
    during = nothing;
    expect(await lookAt(ref)).toMatchObject({ why: "" });
    await recordDoneSeenIfOpen(ref, { state: "seen" }, new Date());
    await releaseCaptcha(id);
    shows = "broken";
  };
  expect(await lookAt(ref)).toMatchObject({ outcome: "solved" });
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
});

test("past its deadline a card is withdrawn and the browser is the agent's again", async () => {
  const id = await started();
  await wordsOf({ id, kind: "captcha" });
  const ref = await asked(id, { minutes: 0.01 });
  await Bun.sleep(700);
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
  expect(readSubmittedRequestById(ref)?.withdrawn?.why).toBe(
    "the CAPTCHA was not solved in time"
  );
});

test("a skipped one has no Undo: its browser went back", async () => {
  const card = readSubmittedRequestById(await asked("web_0123456789abcdef"));
  if (card === undefined) {
    throw new Error("The card is not stored.");
  }
  const answer = {
    at: card.at,
    id: card.id,
    kind: "answered" as const,
    options: ["skip"],
    schemaVersion: 3 as const,
    via: "connector" as const,
  };
  expect(undoOf({ ...card, answer, state: "answered" })).toBeNull();
  expect(
    undoOf({ ...card, answer, needs: undefined, state: "answered" })
  ).toEqual({ line: null });
});

test("only a worker asks one, 30 minutes at most, and its taps go to the site it names alone", async () => {
  const id = await started();
  await wordsOf({ id, kind: "captcha" });
  await expect(asked(id, { assignment: "" })).rejects.toThrow("a worker's");
  await expect(asked(id, { minutes: 40 })).rejects.toThrow("30 minutes ahead");
  await expect(
    asked(id, { others: [{ kind: "link", url: "https://example.com/" }] })
  ).rejects.toThrow("only one");
  const ref = await asked(id, { site: "bank.example" });
  await expect(lookAt(ref)).rejects.toThrow("another site");
  await expect(solvePageCaptcha({ cardVersion: "older", ref })).rejects.toThrow(
    "the card changed"
  );
});
