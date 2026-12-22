import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { readSettings, setSettings } from "../../core/settings";
import { BRIDGES } from "../../sources/matrix/matrix-homeserver";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { inputs } from "../../test-data/owner-requests-test-inputs";
import { desktopSurfaceOf } from "../asks/computer-handoff";
import { answerRequestForOwner } from "../needs-owner/answer-owner-request";
import { requestsForOwnerOf } from "../needs-owner/owner-request-model";
import {
  fixesNow,
  fixesOf,
  forgetSignIn,
  recordSignIns,
  signInsOf,
  withPins,
} from "./fix-owner-requests";

const budget = (spent: number, projected: number) => ({
  isPassed: spent >= 50,
  monthly: 50,
  projected,
  spent,
});

test("WhatsApp sign-in restores incoming messages and sending", () => {
  for (const state of ["never-linked", "signed-out"] as const) {
    const [card] = fixesOf(
      [{ label: "WhatsApp", name: "whatsapp", state }],
      undefined,
      "2026-11"
    );
    expect(card).toMatchObject({
      title:
        state === "signed-out" ? "Sign WhatsApp back in" : "Connect WhatsApp",
      ref:
        state === "signed-out"
          ? "fix:signed-out/whatsapp"
          : "fix:not-linked/whatsapp",
      options: ["later"],
    });
  }
});

test("the fix list: a bridge to sign in (signed out, or never linked) opens on the phone, and the month's amount only while its pace would pass it and it is not passed yet", () => {
  const signIns = [
    { label: "LINE", name: "line", state: "signed-out" as const },
    { label: "Telegram", name: "telegram", state: "never-linked" as const },
  ];
  expect(fixesOf(signIns, undefined, "2026-11")).toMatchObject([
    {
      context: "LINE signed Life out. Sign back in to receive new messages.",
      options: ["later"],
      question: "Sign LINE back in?",
      ref: "fix:signed-out/line",
      title: "Sign LINE back in",
    },
    {
      options: ["later"],
      question: "Connect Telegram?",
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

test("a messaging sign-in fix card leaves sign-in to the phone and rejects unknown options", async () => {
  const fixes = fixesOf(
    [{ label: "LINE", name: "line", state: "signed-out" }],
    undefined,
    "2026-11"
  );
  const [card] = requestsForOwnerOf({ ...inputs([]), fixes });
  expect(card?.options.map((o) => [o.id, o.label, o.role])).toEqual([
    ["later", "Later", "later"],
  ]);
  if (!card) {
    throw new Error("no sign-in card");
  }
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["sign-in"] },
      "connector"
    )
  ).rejects.toThrow("Not done");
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
  expect(fix?.question).toBe("Open LINE on your phone and enter this PIN.");
  expect(fix?.context).not.toContain("2 minutes");
  expect(fix?.ref).toBe("fix:signed-out/line");
  // The PIN alone, with its copy button: one tap copies the digits, never the sentence.
  expect(fix?.needs).toEqual([
    { copy: true, kind: "text", label: "PIN", text: "482913" },
  ]);
  const [notLinked] = fixesOf(
    [{ label: "Instagram", name: "instagram", state: "never-linked" }],
    undefined,
    "2026-12"
  );
  expect(notLinked?.context).toBe(
    "Life can read your Instagram messages and draft replies. You decide what to send."
  );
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

test("turning off WhatsApp immediately hides an existing sign-in request", () => {
  const { sources } = readSettings();
  const stored = join(BRIDGES, "sign-ins.json");
  mkdirSync(BRIDGES, { recursive: true });
  writeFileSync(
    stored,
    JSON.stringify([
      { label: "WhatsApp", name: "whatsapp", state: "signed-out" },
    ])
  );
  const shown = () =>
    fixesNow(undefined, "2026-12-04").some(
      (f) => f.ref === "fix:signed-out/whatsapp"
    );
  try {
    setSettings({ sources: ["whatsapp"] });
    expect(shown()).toBe(true);
    setSettings({ sources: sources.filter((s) => s !== "whatsapp") });
    expect(shown()).toBe(false);
  } finally {
    setSettings({ sources });
    rmSync(stored, { force: true });
  }
});

test("the last good sign-in survives a restart: a failed first read keeps the stored one, and every process reads only that", async () => {
  // Regression (case sign-in-lost-on-restart): the sign-ins lived in one process's memory, so a restart's failed first read hid a needed card.
  const config = join(BRIDGES, "line", "config.yaml");
  const kept = existsSync(config) ? readFileSync(config, "utf-8") : undefined;
  const stored = join(BRIDGES, "sign-ins.json");
  mkdirSync(join(BRIDGES, "line"), { recursive: true });
  // A bridge that doesn't answer: nothing listens on port 9.
  writeFileSync(
    config,
    "appservice:\n  port: 9\nprovisioning:\n  shared_secret: s3cret\n"
  );
  writeFileSync(
    stored,
    JSON.stringify([{ label: "LINE", name: "line", state: "signed-out" }])
  );
  try {
    await recordSignIns();
    expect(fixesNow(undefined, "2026-12-04").map((f) => f.ref)).toEqual([
      "fix:signed-out/line",
    ]);
    // He linked it: its card leaves at once, before the watcher's next read.
    forgetSignIn("line");
    expect(fixesNow(undefined, "2026-12-04")).toEqual([]);
  } finally {
    rmSync(stored, { force: true });
    if (kept === undefined) {
      rmSync(config, { force: true });
    } else {
      writeFileSync(config, kept);
    }
  }
});

// 5-8 Dec 2026: the voice server took every card's push and sent none (no phone token), and nothing told him.
test("his phone getting no pushes is a fix ask, first, gone once one reaches it", () => {
  const failing = { reason: "no_token", since: "2026-12-05T16:31:28.000Z" };
  const [first] = fixesOf(
    [{ label: "WhatsApp", name: "whatsapp", state: "signed-out" }],
    undefined,
    "2026-12",
    failing
  );
  expect(first).toMatchObject({
    ref: "fix:phone-push/2026-12-05T16:31:28.000Z",
    title: "Notifications don't reach your phone",
  });
  expect(first?.context).toContain("Since 2026-12-05");
  expect(fixesOf([], undefined, "2026-12")).toEqual([]);
});

test("imessage-automation-test-only-on-tap: Show on my computer only places steps; Check Messages again (run-check) alone starts the live test and refuses other fix refs", async () => {
  const fixes = fixesOf([], undefined, "2026-12", undefined, "0.26.6 25B200");
  expect(fixes).toMatchObject([
    {
      options: ["show-on-computer", "later"],
      ref: "fix:messages-automation/0.26.6 25B200",
      title: "Let Life react and reply in Messages again?",
    },
  ]);
  const [card] = requestsForOwnerOf({ ...inputs([]), fixes });
  expect(card?.options.map((o) => [o.id, o.label])).toEqual([
    ["show-on-computer", "Show on my computer"],
    ["later", "Later"],
  ]);
  if (!card) {
    throw new Error("no card");
  }
  let checks = 0;
  let shown = 0;
  const checkMessagesAutomation = () => {
    checks += 1;
    return Promise.resolve({
      at: "2026-12-05T16:31:28.000Z",
      kind: "messages-check" as const,
    });
  };
  const showMessagesAutomationOnComputer = () => {
    shown += 1;
    return Promise.resolve({
      at: "2026-12-05T16:31:28.000Z",
      kind: "done-seen" as const,
      line: "Access is ready. Tap Check Messages again to test.",
      state: "not_found" as const,
    });
  };
  expect(checks).toBe(0);
  // Missing-permissions card: Show on my computer only routes to showMessagesAutomationOnComputer (never starts the live test),
  // and only from his phone.
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["show-on-computer"] },
      "session"
    )
  ).rejects.toThrow("Not done: only his own app shows steps on his computer.");
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["show-on-computer"] },
      "connector"
    )
  ).rejects.toThrow("Not done: only his own app shows steps on his computer.");
  const shownResult = await answerRequestForOwner(
    card,
    { cardVersion: card.cardVersion, options: ["show-on-computer"] },
    "connector",
    { checkMessagesAutomation, showMessagesAutomationOnComputer }
  );
  expect(shownResult.done).toEqual([
    {
      at: "2026-12-05T16:31:28.000Z",
      kind: "done-seen",
      line: "Access is ready. Tap Check Messages again to test.",
      state: "not_found",
    },
  ]);
  expect(shown).toBe(1);
  expect(checks).toBe(0);

  // Sending `run-check` on a Messages card that does not currently offer `run-check` is refused with zero live checks.
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["run-check"] },
      "connector",
      { checkMessagesAutomation, showMessagesAutomationOnComputer }
    )
  ).rejects.toThrow("Not done");
  expect(checks).toBe(0);

  // Sending `run-check` on another fix ref (even if a caller forges the option on the card) is refused with zero live checks.
  const [signInCard] = requestsForOwnerOf({
    ...inputs([]),
    fixes: fixesOf(
      [{ label: "Messenger", name: "messenger", state: "signed-out" }],
      undefined,
      "2026-12"
    ),
  });
  if (!signInCard) {
    throw new Error("no sign-in card");
  }
  await expect(
    answerRequestForOwner(
      signInCard,
      { cardVersion: signInCard.cardVersion, options: ["run-check"] },
      "connector",
      { checkMessagesAutomation, showMessagesAutomationOnComputer }
    )
  ).rejects.toThrow("Not done");
  await expect(
    answerRequestForOwner(
      {
        ...signInCard,
        options: [
          ...signInCard.options,
          {
            id: "run-check",
            label: "Check Messages again",
            looks: true,
            takes: null,
          },
        ],
      },
      { cardVersion: signInCard.cardVersion, options: ["run-check"] },
      "connector",
      { checkMessagesAutomation, showMessagesAutomationOnComputer }
    )
  ).rejects.toThrow("this card does not run a live check.");
  expect(checks).toBe(0);

  // When Accessibility + Automation are both granted, the Messages fix switches to "Check Messages again" (role run-check),
  // running the live check ONLY on his tap from his phone.
  const readyFixes = fixesOf(
    [],
    undefined,
    "2026-12",
    undefined,
    "0.26.6 25B200",
    true
  );
  expect(readyFixes).toMatchObject([
    {
      options: ["run-check", "later"],
      ref: "fix:messages-automation/0.26.6 25B200",
    },
  ]);
  const [readyCard] = requestsForOwnerOf({ ...inputs([]), fixes: readyFixes });
  expect(readyCard?.options.map((o) => [o.id, o.label, o.role])).toEqual([
    ["run-check", "Check Messages again", "run-check"],
    ["later", "Later", "later"],
  ]);
  expect(checks).toBe(0);
  if (!readyCard) {
    throw new Error("no ready card");
  }
  await expect(
    answerRequestForOwner(
      readyCard,
      { cardVersion: readyCard.cardVersion, options: ["run-check"] },
      "session"
    )
  ).rejects.toThrow("Not done: only his own app checks his computer.");
  await expect(
    answerRequestForOwner(
      readyCard,
      { cardVersion: readyCard.cardVersion, options: ["run-check"] },
      "connector"
    )
  ).rejects.toThrow("Not done: only his own app checks his computer.");
  const readyResult = await answerRequestForOwner(
    readyCard,
    { cardVersion: readyCard.cardVersion, options: ["run-check"] },
    "connector",
    { checkMessagesAutomation }
  );
  expect(readyResult.done).toEqual([
    { at: "2026-12-05T16:31:28.000Z", kind: "messages-check" },
  ]);
  expect(checks).toBe(1);
  // Proven on this build, or never proven: no fix.
  expect(fixesOf([], undefined, "2026-12")).toEqual([]);
});

test("fix-wire-fixture: fix cards emit desktopSurface from desktopSurfaceOf on show-on-computer cards and match the phone wire fixture", () => {
  expect(desktopSurfaceOf(false)).toBe("menu-bar");
  expect(desktopSurfaceOf(true)).toBe("tray");
  const fixes = [
    ...fixesOf(
      [
        { label: "Messenger", name: "messenger", state: "signed-out" },
        { label: "Instagram", name: "instagram", state: "never-linked" },
        {
          label: "WhatsApp",
          name: "whatsapp",
          pin: "K7TQ 92HD",
          state: "signed-out",
        },
      ],
      undefined,
      "2026-12",
      undefined,
      "0.26.6 25B200",
      false
    ),
    ...fixesOf([], undefined, "2026-12", undefined, "0.26.6 25B201", true),
  ];
  const cards = requestsForOwnerOf({ ...inputs([]), fixes });
  const messenger = cards.find((c) => c.ref === "fix:signed-out/messenger");
  const whatsapp = cards.find((c) => c.ref === "fix:signed-out/whatsapp");
  expect(messenger?.desktopSurface).toBeUndefined();
  expect(messenger?.doneSeenBy).toBeUndefined();
  expect(messenger?.options.map((o) => o.role)).toEqual(["later"]);
  const permission = cards.find(
    (c) =>
      c.ref.startsWith("fix:messages-automation/") &&
      c.options.some((o) => o.role === "show-on-computer")
  );
  expect(permission?.desktopSurface).toBe(desktopSurfaceOf());
  expect(permission?.doneSeenBy).toBe("access");
  expect(whatsapp?.desktopSurface).toBeUndefined();
  expectWire(
    "read_pending_owner_requests_fix",
    { requestsForOwner: cards },
    true
  );
});
