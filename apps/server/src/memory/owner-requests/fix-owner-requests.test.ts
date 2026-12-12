import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BRIDGES } from "../../sources/matrix/matrix-homeserver";
import { inputs } from "../../test-data/owner-requests-test-inputs";
import { answerRequestForOwner } from "./answer-owner-request";
import {
  fixesNow,
  fixesOf,
  forgetSignIn,
  recordSignIns,
  signInsOf,
  withPins,
} from "./fix-owner-requests";
import { requestsForOwnerOf } from "./owner-request-model";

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
  const [card] = requestsForOwnerOf({ ...inputs([]), fixes });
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
  // The PIN alone, with its copy button: one tap copies the digits, never the sentence.
  expect(fix?.needs).toEqual([
    { copy: true, kind: "text", label: "PIN", text: "482913" },
  ]);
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

test("the last good sign-in survives a restart: a failed first read keeps the stored one, and every process reads only that", async () => {
  // Regression (case sign-in-lost-on-restart): the sign-ins lived in one process's memory, so a restart's failed first read hid a needed card.
  const config = join(BRIDGES, "line", "config.yaml");
  const kept = existsSync(config) ? readFileSync(config, "utf8") : undefined;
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

test("imessage-automation-test-only-on-tap: a proof of another build asks the Messages fix with At my Mac, which runs the check only on his answer", async () => {
  const fixes = fixesOf([], undefined, "2026-12", undefined, "0.26.6 25B200");
  expect(fixes).toMatchObject([
    {
      options: ["mac", "later"],
      ref: "fix:messages-automation/0.26.6 25B200",
      title: "Let Life react and reply in Messages again?",
    },
  ]);
  const [card] = requestsForOwnerOf({ ...inputs([]), fixes });
  expect(card?.options.map((o) => [o.id, o.label])).toEqual([
    ["mac", "At my Mac"],
    ["later", "Later"],
  ]);
  if (!card) {
    throw new Error("no card");
  }
  // Asked, nothing runs; his "At my Mac" runs it, and only from his own app's answer.
  let checks = 0;
  const checkMessagesAutomation = () => {
    checks += 1;
    return Promise.resolve({
      at: "2026-12-05T16:31:28.000Z",
      kind: "messages-check" as const,
    });
  };
  expect(checks).toBe(0);
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["mac"] },
      "session"
    )
  ).rejects.toThrow("Not done: only his own app checks his Mac.");
  // His token from a model (claude.ai, ChatGPT), not his phone: host gives no check, so it is refused too.
  await expect(
    answerRequestForOwner(
      card,
      { cardVersion: card.cardVersion, options: ["mac"] },
      "connector"
    )
  ).rejects.toThrow("Not done: only his own app checks his Mac.");
  const r = await answerRequestForOwner(
    card,
    { cardVersion: card.cardVersion, options: ["mac"] },
    "connector",
    {
      checkMessagesAutomation,
    }
  );
  // A line the phone decodes (`AnswerResult.Line`), never a sentence: fix-at-mac-answer-decodes holds the whole answer.
  expect(r.done).toEqual([
    { at: "2026-12-05T16:31:28.000Z", kind: "messages-check" },
  ]);
  expect(checks).toBe(1);
  // Proven on this build, or never proven: no fix.
  expect(fixesOf([], undefined, "2026-12")).toEqual([]);
});
