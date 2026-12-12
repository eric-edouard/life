import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DAY } from "../../core/clock";
import { TCC_DB } from "../../core/file-access";
import {
  readImessageAutomation,
  writeImessageAutomation,
} from "../../core/imessage-automation";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME } from "../../core/platform";
import {
  DECISION_ANSWERED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import type { AccessStatuses } from "../../memory/asks/access";
import { ACCESS_STATUSES, readAccessStatuses } from "../../memory/asks/access";
import type { InboxRequestForOwner } from "../../memory/owner-requests/owner-request-model";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { submittedRequestOf } from "../../memory/owner-requests/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { runCommander } from "../commands/cli-output";
import { buildImessageAutomationCommand } from "../commands/imessage-automation-command";
import { answerWithResult } from "../owner-requests/answer-result";
import { lookAtMac, lookForAccessDone } from "../owner-requests/done-seen";
import {
  automationCheckAnswerOf,
  automationReadOf,
  startMessagesAutomationCheck,
} from "./mac-access";

// An access card (his decision of 28 Nov 2026): one card of steps Life ticks itself from the Mac's statuses, read by
// Life.app's helper; his "I'm at my Mac" shows the next missing step there and leaves the card open until all are done.
// The helper is a made-up script printing the statuses a test sets.

const FAKE = join(LIFE_STATE_DIR, "fake-eventkit");
const ASKED = join(LIFE_STATE_DIR, "fake-eventkit-asked");
/** The fake helper's statuses: `status` prints them, `ask` notes what it was asked. */
const helperSays = (s: Record<string, string>) =>
  writeFileSync(
    FAKE,
    `#!/bin/sh\nif [ "$2" = status ]; then echo '${JSON.stringify(s)}'; else echo "$3" >> ${ASKED}; fi\n`
  );
const ALL_DONE = {
  accessibility: "done",
  automation: "done",
  calendars: "done",
  contacts: "done",
  photos: "done",
};
const STEPS = [
  { check: "photos", text: "Allow Life to see your photos" },
  { check: "contacts", text: "Allow Life to read your contacts" },
];
const OPTIONS = [
  { id: "mac", label: "I'm at my Mac", looks: true },
  { id: "drop", label: "Drop it" },
];
const ask = (over = {}) =>
  submitOwnerRequest("planner", {
    context: "A made-up project needs your photos.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    doneSeenBy: "access",
    needs: [{ kind: "access", steps: STEPS }],
    onSilence: null,
    options: OPTIONS,
    question: "Let Life see your photos and contacts?",
    title: "Give Life access on your Mac",
    ...over,
  });

/** Waits for the fake helper's note of a prompt, written in full (the shell makes the file before echo writes it): up to 20 s, a spawn on a loaded Mac being slow (the gate's tests have 30). */
const untilAsked = async (tries = 1000): Promise<void> => {
  if (tries > 0 && Bun.file(ASKED).size === 0) {
    await Bun.sleep(20);
    return untilAsked(tries - 1);
  }
};

let listed: ReturnType<typeof spyOn>;
beforeEach(async () => {
  rmSync(DECISIONS, { force: true });
  rmSync(ACCESS_STATUSES, { force: true });
  rmSync(ASKED, { force: true });
  mkdirSync(HOME, { recursive: true });
  helperSays({ ...ALL_DONE, photos: "missing" });
  chmodSync(FAKE, 0o755);
  process.env.LIFE_EVENTKIT = FAKE;
  listed = spyOn(
    await import("../../memory/owner-requests/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(async () =>
    agentQuestionsNow()
      .filter((d) => d.state === "open")
      .map(
        (d) =>
          ({
            about: [],
            cardVersion: "0000000000000000",
            deadline: d.deadline,
            group: "agent question",
            matter: null,
            pushId: "",
            ref: d.id,
          }) as unknown as InboxRequestForOwner
      )
  );
});
afterEach(() => {
  listed.mockRestore();
  delete process.env.LIFE_EVENTKIT;
});
afterAll(() => {
  rmSync(DECISIONS, { force: true });
  rmSync(ACCESS_STATUSES, { force: true });
});

test("his I'm at my Mac: the missing step's prompt is shown there, his answer voided, the card open, its steps ticked", async () => {
  const from = new Date(Date.now() - 1000);
  const { id } = await ask();
  const r = await answerWithResult(
    id,
    { cardVersion: "0000000000000000", options: ["mac"] },
    {
      answerKey: "tap-1",
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );
  expect(r).toMatchObject({
    changed: { state: "open" },
    doneSeen: { line: "Asked on your Mac", state: "not_found" },
  });
  // The prompt runs unawaited, as on the Mac: wait for the fake helper to note it.
  await untilAsked();
  expect(await Bun.file(ASKED).text()).toBe("--of=photos\n");
  // The statuses the look read are what the card shows: contacts ticked, photos still to do.
  const card = agentQuestionsNow().find((d) => d.id === id);
  expect(card?.state).toBe("open");
  const shown = card && submittedRequestOf(card, readAccessStatuses());
  expect(shown?.needs[0]).toMatchObject({
    line: "1. Allow Life to see your photos\n2. Allow Life to read your contacts (done)",
    steps: [
      { check: "photos", status: "missing" },
      { check: "contacts", status: "done" },
    ],
  });
  // He allows it on the Mac: the watcher's minute sees every step done, the card ends with no answer of his.
  // Not yet on: the watcher's minute writes nothing, the card stays asked.
  await lookForAccessDone();
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("open");
  helperSays(ALL_DONE);
  await lookForAccessDone();
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("seen");
  await Bun.sleep(5);
  const [told] = pollOwnerRequests(
    DECISION_ANSWERED,
    ownerRequestCursorOf(from),
    "planner"
  ).events;
  expect(told?.data).toMatchObject({
    doneSeen: { state: "seen" },
  });
  // Seen once: a later minute reads nothing, the card being closed.
  await lookForAccessDone();
  expect(
    agentQuestionsNow().filter(
      (d) => d.id === id && d.doneSeen?.state === "seen"
    )
  ).toHaveLength(1);
});

test("a refused step, or one only System Settings turns on, opens its pane; free space is the step's own amount", async () => {
  const shown: string[] = [];
  const need = (steps: object[]) => ({
    id: "dec_000000000001",
    needs: [{ kind: "access" as const, steps } as never],
  });
  const read = (s: AccessStatuses) => () => Promise.resolve(s);
  const show = (check: string, status: string) => {
    shown.push(`${check}:${status}`);
    return Promise.resolve();
  };
  await lookAtMac(
    need(STEPS),
    read({ statuses: { contacts: "done", photos: "refused" } }),
    show
  );
  await lookAtMac(
    need([{ check: "disk_free", freeGb: 20, text: "Free 20 GB" }]),
    read({ freeGb: 12, statuses: {} }),
    show
  );
  expect(shown).toEqual(["photos:refused", "disk_free:missing"]);
  expect(
    await lookAtMac(
      need([{ check: "disk_free", freeGb: 20, text: "Free 20 GB" }]),
      read({ freeGb: 25, statuses: {} }),
      show
    )
  ).toEqual({ state: "seen" });
});

test("an access card's rules: its need, doneSeenBy and one I'm at my Mac go together, and only with the Mac's helper", async () => {
  await expect(
    ask({
      doneSeenBy: "tap",
      options: [OPTIONS[1], { id: "x", label: "Later" }],
    })
  ).rejects.toThrow('`doneSeenBy: "access"` goes with one `access` need');
  await expect(
    ask({ options: [OPTIONS[1], { id: "x", label: "Later" }] })
  ).rejects.toThrow("one `looks` option");
  await expect(
    ask({
      needs: [
        { kind: "access", steps: [{ check: "disk_free", text: "Free space" }] },
      ],
    })
  ).rejects.toThrow('Read fetch("ask/access")');
  delete process.env.LIFE_EVENTKIT;
  await expect(ask()).rejects.toThrow(
    "Life can't check or ask anything on this Mac"
  );
});

// Regression (29 Nov 2026): the probe was the user's TCC.db, which macOS 27 no longer has, so every Full Disk Access
// source read "can't read" while the grant was on. The probe must be a file every Mac has.
test.if(process.platform === "darwin")(
  "Full Disk Access is probed on a file every Mac has",
  () => {
    expect(existsSync(TCC_DB)).toBe(true);
  }
);

test("Check Messages: Accessibility off is shown on his Mac and nothing runs; on, the live test runs with his own handles", async () => {
  const handled: (readonly string[])[] = [];
  const prove = (handles: readonly string[]) => {
    handled.push(handles);
    return Promise.resolve([]);
  };
  helperSays({ ...ALL_DONE, accessibility: "missing" });
  expect(await startMessagesAutomationCheck(undefined, prove)).toEqual({
    asked: "accessibility",
  });
  await untilAsked();
  expect(await Bun.file(ASKED).text()).toBe("--of=accessibility\n");
  expect(handled).toEqual([]);
  helperSays(ALL_DONE);
  const result = await startMessagesAutomationCheck(undefined, prove);
  expect("proof" in result && (await result.proof)).toEqual([]);
  expect(handled).toHaveLength(1);
});

test("his off on the Mac's tile: no act on and no check asked again after a macOS update, the test's rows still left out of memory", async () => {
  writeImessageAutomation({
    acts: ["reaction", "reply"],
    provenFor: "0.26.6 25B200",
    testRows: ["imessage:row-1"],
  });
  const printed = spyOn(console, "log").mockImplementation(() => undefined);
  expect(await runCommander(buildImessageAutomationCommand, ["off"])).toBe(0);
  const [said] = printed.mock.calls.map((c) => String(c[0]));
  printed.mockRestore();
  expect(readImessageAutomation()).toEqual({
    acts: [],
    provenFor: "",
    testRows: ["imessage:row-1"],
  });
  expect(JSON.parse(said ?? "")).toEqual({
    accessibility: "done",
    acts: [],
    automation: "done",
    isStale: false,
  });
});

test("imessage-automation-explicit-grant: Automation off is requested by the permissions helper before any live test", async () => {
  helperSays({ ...ALL_DONE, automation: "missing" });
  let proved = false;
  expect(
    await startMessagesAutomationCheck(undefined, () => {
      proved = true;
      return Promise.resolve([]);
    })
  ).toEqual({ asked: "automation" });
  await untilAsked();
  expect(await Bun.file(ASKED).text()).toBe("--of=automation\n");
  expect(proved).toBe(false);
});

test("imessage-automation's answers, as Life.app's AutomationCheck decodes them", () => {
  const proven = {
    acts: ["reaction", "reply"] as const,
    provenFor: "1.0 25A1",
    testRows: [],
  };
  expectWire(
    "life_imessage_automation",
    automationReadOf(
      { accessibility: "done", automation: "done" },
      { ...proven, acts: [...proven.acts] },
      "1.0 25A1"
    )
  );
  expectWire(
    "life_imessage_automation_asked",
    automationCheckAnswerOf({ asked: "automation" })
  );
  expectWire(
    "life_imessage_automation_checked",
    automationCheckAnswerOf({
      proof: [{ act: "reaction" }, { act: "reply", why: "made-up refusal" }],
    })
  );
});
