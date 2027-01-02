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
  OWNER_REQUEST_ANSWERED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import type { AccessStatuses } from "../../memory/asks/access";
import { ACCESS_STATUSES, readAccessStatuses } from "../../memory/asks/access";
import {
  COMPUTER_HANDOFFS,
  readComputerHandoff,
} from "../../memory/asks/computer-handoff";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  agentQuestionCheckOf,
  submittedRequestOf,
} from "../../memory/needs-owner/submitted-request-summary";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { storedCardVersionNow } from "../../test-data/card-version";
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
  screen_recording: "done",
};
type AccessStep = Extract<
  NonNullable<SubmittedRequestForOwner["needs"]>[number],
  { kind: "access" }
>["steps"][number];

const STEPS: AccessStep[] = [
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
    return await untilAsked(tries - 1);
  }
};

let listed: { mockRestore: () => void } | undefined;
beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(ACCESS_STATUSES, { force: true });
  rmSync(COMPUTER_HANDOFFS, { force: true });
  rmSync(ASKED, { force: true });
  mkdirSync(HOME, { recursive: true });
  helperSays({ ...ALL_DONE, photos: "missing" });
  chmodSync(FAKE, 0o755);
  process.env.LIFE_EVENTKIT = FAKE;
  listed = spyOn(
    await import("../../memory/needs-owner/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(() =>
    Promise.resolve(
      agentQuestionsNow()
        .filter((d) => d.state === "open")
        .map((d): OpenRequestForOwner => ({
          ...agentQuestionCheckOf(d, readAccessStatuses()),
          cardVersion: storedCardVersionNow(d.id),
          confirm: [],
          isWaitingOnOwner: true,
          lifeLinks: [],
          matter: null,
          pushId: "",
        }))
    )
  );
});
afterEach(() => {
  listed?.mockRestore();
  delete process.env.LIFE_EVENTKIT;
});
afterAll(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(ACCESS_STATUSES, { force: true });
  rmSync(COMPUTER_HANDOFFS, { force: true });
});

test("his Show on my computer: puts the missing step in Life's menu bar without opening prompts, voids his answer, ticks steps, and clears when seen", async () => {
  const from = new Date(Date.now() - 1000);
  const { id } = await ask();
  const r = await answerWithResult(
    id,
    { cardVersion: storedCardVersionNow(id), options: ["mac"] },
    {
      answerKey: "tap-1",
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );
  expect(r).toMatchObject({
    changed: { state: "open" },
    computerHandoff: {
      acknowledgedAt: null,
      id,
      state: "pending",
      title: "Give Life access on your Mac",
    },
    doneSeen: { line: "Waiting for your computer…", state: "not_found" },
  });
  // S6 invariant: done-seen never opens permission prompts or System Settings by itself.
  expect(existsSync(ASKED)).toBe(false);
  expect(readComputerHandoff(id)).toMatchObject({
    action: { check: "photos", kind: "access", status: "missing" },
    detail: "Allow Life to see your photos",
    id,
  });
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
  // He allows it on the computer: the watcher's minute sees every step done, the card ends and clears the menu-bar handoff.
  await lookForAccessDone();
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("open");
  expect(readComputerHandoff(id)).toBeDefined();
  helperSays(ALL_DONE);
  await lookForAccessDone();
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("seen");
  expect(readComputerHandoff(id)).toBeUndefined();
  await Bun.sleep(5);
  const [told] = pollOwnerRequests(
    OWNER_REQUEST_ANSWERED,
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

test("a refused step or disk_free step is placed in Life's menu bar without opening System Settings; free space is the step's own amount", async () => {
  const placed: { check: string; status: string }[] = [];
  const need = (steps: AccessStep[]) => ({
    id: "dec_000000000001",
    needs: [{ kind: "access" as const, steps }],
  });
  const read = (s: AccessStatuses) => () => Promise.resolve(s);
  const place: typeof import("./computer-handoffs").placeComputerHandoff = (
    input
  ) => {
    if (input.action.kind === "access") {
      placed.push({ check: input.action.check, status: input.action.status });
    }
    return Promise.resolve({
      acknowledgedAt: null,
      action: { kind: "none" as const },
      id: input.id,
      requestedAt: "2026-12-18T10:00:00.000Z",
      title: input.title,
    });
  };
  await lookAtMac(
    need(STEPS),
    read({ statuses: { contacts: "done", photos: "refused" } }),
    place
  );
  await lookAtMac(
    need([{ check: "disk_free", freeGb: 20, text: "Free 20 GB" }]),
    read({ freeGb: 12, statuses: {} }),
    place
  );
  expect(placed).toEqual([
    { check: "photos", status: "refused" },
    { check: "disk_free", status: "missing" },
  ]);
  expect(
    await lookAtMac(
      need([{ check: "disk_free", freeGb: 20, text: "Free 20 GB" }]),
      read({ freeGb: 25, statuses: {} }),
      place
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

test("showMessagesAutomationOnComputer only places missing steps and returns ready notice when live access is complete without sending a test message", async () => {
  const { showMessagesAutomationOnComputer } = await import("./mac-access");
  const ref = "fix:messages-automation/stale-card";
  helperSays({ ...ALL_DONE, accessibility: "missing" });
  const missing = await showMessagesAutomationOnComputer(ref);
  expect(missing).toMatchObject({
    computerHandoff: {
      id: ref,
      nextStep: "Allow Life under Accessibility, then check Messages again",
      state: "pending",
    },
    kind: "done-seen",
    state: "not_found",
  });
  expect(readComputerHandoff(ref)).toBeDefined();

  helperSays(ALL_DONE);
  const ready = await showMessagesAutomationOnComputer(ref);
  expect(ready).toMatchObject({
    kind: "done-seen",
    line: "Access is ready. Tap Check Messages again to test.",
    state: "not_found",
  });
  expect(ready.computerHandoff).toBeUndefined();
  expect(readComputerHandoff(ref)).toBeUndefined();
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
  const read = automationReadOf(
    { accessibility: "done", automation: "done" },
    { ...proven, acts: [...proven.acts] },
    "1.0 25A1"
  );
  expect(read.isStale).toBe(false);
  expectWire("life_imessage_automation", read);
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
