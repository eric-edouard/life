import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY, HOUR } from "../../core/clock";
import {
  automationBuildNow,
  IMESSAGE_AUTOMATION,
  writeImessageAutomation,
} from "../../core/imessage-automation";
import { LIFE_STATE_DIR, TEST_SHARES_COPY } from "../../core/paths";
import { HOME } from "../../core/platform";
import { readSettings, setSettings } from "../../core/settings";
import { ACCESS_STATUSES } from "../../memory/asks/access";
import {
  COMPUTER_HANDOFFS,
  readComputerHandoff,
  readComputerHandoffs,
} from "../../memory/asks/computer-handoff";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { STALE_OWNER_REQUEST } from "../../memory/owner-requests/owner-request-version";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { BRIDGES } from "../../sources/matrix/matrix-homeserver";
import { LOCAL_PORT } from "../connector/connector-http";
import { keyRefusal, localKey } from "../connector/local-key";
import { forgetSignIn } from "../health/networks-to-sign-in";
import { createStatusReads } from "../http/status-reads";
import { readPendingOwnerRequests } from "../open-requests/open-requests";
import {
  acknowledgeComputerHandoffs,
  putComputerHandoff,
  readComputerHandoffsReply,
} from "../platform/computer-handoffs";
import {
  checkMessagesAutomation,
  readAccessNow,
  startMessagesAutomationCheck,
} from "../platform/mac-access";
import { openComputerHandoffAction } from "../setup/open-computer-handoff";
import { answerWithResult } from "./answer-result";
import { lookAtMac, lookForAccessDone } from "./done-seen";

// End-to-end consumer proof for Vertical 1 S6 PR 1:
// 1. `done-seen.ts` and phone `checkMessagesAutomation` never open permission prompts or System Settings by themselves.
// 2. "Show on my computer" on permission cards places a step in Life's menu bar (`GET /status/handoffs`),
//    the menu bar acknowledges it (`POST /status/handoffs/ack`), and the phone gets `computerHandoff: { state: "shown" }`
//    both in `answerWithResult` and in `readPendingOwnerRequests`.
// 3. The action opens ONLY when the user explicitly clicks it in Life's menu bar (`openComputerHandoffAction`).
// 4. Stale `cardVersion` is refused before placing any handoff.

const FAKE_HELPER = join(LIFE_STATE_DIR, "fake-s6-eventkit");
const ASKED_LOG = join(LIFE_STATE_DIR, "fake-s6-eventkit-asked");
const SIGN_INS = join(BRIDGES, "sign-ins.json");

const HandoffsReplySchema = z.object({
  handoffs: z.array(
    z.object({
      acknowledgedAt: z.string().nullable(),
      action: z.object({ kind: z.string() }),
      id: z.string(),
      title: z.string(),
    })
  ),
  version: z.string(),
});

const setHelperStatuses = (statuses: Record<string, string>) => {
  mkdirSync(LIFE_STATE_DIR, { recursive: true });
  writeFileSync(
    FAKE_HELPER,
    `#!/bin/sh\nif [ "$2" = status ]; then echo '${JSON.stringify(statuses)}'; else echo "$3" >> ${ASKED_LOG}; fi\n`
  );
  chmodSync(FAKE_HELPER, 0o755);
};

const ALL_DONE = {
  accessibility: "done",
  automation: "done",
  calendars: "done",
  contacts: "done",
  microphone: "done",
  photos: "done",
  screen_recording: "done",
};

const callAnswer = (
  ref: string,
  options: string[],
  cardVersion: string,
  answerKey: string
) =>
  answerWithResult(
    ref,
    { cardVersion, options },
    {
      answerKey,
      isHisPhone: true,
      reader: { clientId: "phone", kind: "app" as const },
      report: () => undefined,
    }
  );

const readCards = async () => {
  const res = await readPendingOwnerRequests(50, { his: true });
  if ("unchanged" in res) {
    throw new Error("expected full read");
  }
  return res.requestsForOwner;
};

// Only an app he uses asks to be signed in again (`wantsSignIn`).
const { sources } = readSettings();

beforeEach(() => {
  setSettings({ sources: [...new Set([...sources, "messenger" as const])] });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(ACCESS_STATUSES, { force: true });
  rmSync(COMPUTER_HANDOFFS, { force: true });
  rmSync(`${COMPUTER_HANDOFFS}.lock`, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(IMESSAGE_AUTOMATION, { force: true });
  rmSync(ASKED_LOG, { force: true });
  rmSync(SIGN_INS, { force: true });
  mkdirSync(HOME, { recursive: true });
  setHelperStatuses({
    ...ALL_DONE,
    accessibility: "missing",
    photos: "missing",
  });
  process.env.LIFE_EVENTKIT = FAKE_HELPER;
});

afterEach(() => {
  delete process.env.LIFE_EVENTKIT;
});

afterAll(() => {
  setSettings({ sources });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(ACCESS_STATUSES, { force: true });
  rmSync(COMPUTER_HANDOFFS, { force: true });
  rmSync(`${COMPUTER_HANDOFFS}.lock`, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(IMESSAGE_AUTOMATION, { force: true });
  rmSync(ASKED_LOG, { force: true });
  rmSync(SIGN_INS, { force: true });
});

test("S6 PR 1 end-to-end: Show on my computer only puts permission steps in Life's menu bar with live acknowledgement and never auto-opens prompts", async () => {
  // Seed a signed-out Messenger fix card and an access card.
  mkdirSync(BRIDGES, { recursive: true });
  writeFileSync(
    SIGN_INS,
    JSON.stringify([
      { label: "Messenger", name: "messenger", state: "signed-out" },
    ])
  );
  const accessCard = await submitOwnerRequest("planner", {
    context: "Need photo access on this computer.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    doneSeenBy: "access",
    needs: [
      {
        kind: "access",
        steps: [
          { check: "photos", text: "Allow Life to see your photos" },
          { check: "contacts", text: "Allow Life to read your contacts" },
        ],
      },
    ],
    onSilence: null,
    options: [
      { id: "show", label: "Show on my computer", looks: true },
      { id: "drop", label: "Drop it" },
    ],
    question: "Allow Life to see your photos?",
    title: "Give Life photo access",
  });

  const beforeCards = await readCards();
  const messengerCard = beforeCards.find(
    (c) => c.ref === "fix:signed-out/messenger"
  );
  const openAccessCard = beforeCards.find((c) => c.ref === accessCard.id);
  if (!(messengerCard && openAccessCard)) {
    throw new Error("expected fix and access cards");
  }

  // Only the fix ends it: no Later on broken setup.
  expect(messengerCard.options).toEqual([]);
  expect(messengerCard.context).not.toContain("computer");
  expect(messengerCard.desktopSurface).toBeUndefined();
  expect(openAccessCard.options[0]).toMatchObject({
    id: "show",
    role: "show-on-computer",
  });

  // Stale cardVersion is refused before writing any menu-bar handoff.
  await expect(
    callAnswer(
      messengerCard.ref,
      ["show-on-computer"],
      "0000000000000000",
      "stale-tap"
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readComputerHandoff(messengerCard.ref)).toBeUndefined();

  // Simulate Life.app's menu bar connected to the local gateway long-poll (`/status/handoffs`).
  const key = localKey();
  const auth = { authorization: `Bearer ${key}` };
  const jsonAuth = { ...auth, "content-type": "application/json" };
  const statusApp = createStatusReads(keyRefusal(), LOCAL_PORT);

  const initialRes = await statusApp.request(
    new Request(`http://127.0.0.1:${LOCAL_PORT}/status/handoffs`, {
      headers: auth,
    })
  );
  const initial = HandoffsReplySchema.parse(await initialRes.json());
  expect(initial.handoffs).toEqual([]);

  // Start menu bar long-poll waiting for the next handoff, and auto-ack as soon as it wakes.
  const menuBarLoop = async (afterVersion: string) => {
    const res = await statusApp.request(
      new Request(
        `http://127.0.0.1:${LOCAL_PORT}/status/handoffs?after=${afterVersion}&wait=5000`,
        { headers: auth }
      )
    );
    const reply = HandoffsReplySchema.parse(await res.json());
    const unacked = reply.handoffs
      .filter((h) => h.acknowledgedAt === null)
      .map((h) => h.id);
    if (unacked.length > 0) {
      await statusApp.request(
        new Request(`http://127.0.0.1:${LOCAL_PORT}/status/handoffs/ack`, {
          body: JSON.stringify({ ids: unacked }),
          headers: jsonAuth,
          method: "POST",
        })
      );
    }
    return reply;
  };

  // A stale client cannot send this request to a desktop, even with the current version.
  await expect(
    callAnswer(
      messengerCard.ref,
      ["show-on-computer"],
      messengerCard.cardVersion,
      "tap-messenger"
    )
  ).rejects.toThrow("Not done");
  expect(readComputerHandoffs()).toEqual([]);

  // 2. Tap "Show on my computer" on access card -> never spawns life-eventkit ask; menu bar acknowledges.
  const currentRes = await statusApp.request(
    new Request(`http://127.0.0.1:${LOCAL_PORT}/status/handoffs`, {
      headers: auth,
    })
  );
  const current = HandoffsReplySchema.parse(await currentRes.json());
  const secondWatch = menuBarLoop(current.version);
  const accessResult = await callAnswer(
    openAccessCard.ref,
    ["show"],
    openAccessCard.cardVersion,
    "tap-access"
  );
  const received = await secondWatch;
  expect(received.handoffs.map((h) => h.id)).toEqual([openAccessCard.ref]);
  expect(
    (await readCards()).find((c) => c.ref === openAccessCard.ref)
      ?.computerHandoff?.state
  ).toBe("shown");
  expect(existsSync(ASKED_LOG)).toBe(false);
  expect(accessResult).toMatchObject({
    changed: { state: "open" },
    computerHandoff: {
      id: openAccessCard.ref,
      state: "shown",
      title: "Give Life photo access",
    },
    doneSeen: {
      line: "Shown in Life's menu bar on your computer",
      state: "not_found",
    },
  });

  // 3. Phone checkMessagesAutomation with Accessibility off also puts a menu-bar step and opens no prompt.
  const msgResult = await checkMessagesAutomation(
    "fix:messages-automation/test"
  );
  expect(existsSync(ASKED_LOG)).toBe(false);
  expect(msgResult).toMatchObject({
    computerHandoff: {
      id: "fix:messages-automation/test",
    },
    kind: "done-seen",
    state: "not_found",
  });

  // 4. Only an explicit click in Life's menu bar runs the underlying access prompt action.
  const opened: string[] = [];
  await openComputerHandoffAction(openAccessCard.ref, {
    openAccess: (check, status) => {
      opened.push(`${check}:${status}`);
      return Promise.resolve();
    },
  });
  expect(opened).toEqual(["photos:missing"]);

  // 5. Once access is granted, lookForAccessDone clears the menu-bar handoff automatically.
  setHelperStatuses(ALL_DONE);
  await lookForAccessDone();
  expect(readComputerHandoff(openAccessCard.ref)).toBeUndefined();
});

test("S6 live step progression and refused handling: access card advances step 1 -> step 2, refused opens System Settings pane, and watcher rewrites live steps", async () => {
  const created = await submitOwnerRequest("planner", {
    context: "Need Contacts and Calendars on this computer.",
    deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
    doneSeenBy: "access",
    needs: [
      {
        kind: "access",
        steps: [
          { check: "contacts", text: "Allow Contacts" },
          { check: "calendars", text: "Allow Calendars" },
        ],
      },
    ],
    onSilence: null,
    options: [
      { id: "show", label: "Show on my computer", looks: true },
      { id: "drop", label: "Drop" },
    ],
    question: "Grant Contacts and Calendars?",
    title: "Grant Contacts and Calendars",
  });

  // Start with both missing: lookAtMac places step 1 (contacts:missing).
  setHelperStatuses({
    ...ALL_DONE,
    calendars: "missing",
    contacts: "missing",
  });
  await lookAtMac({
    id: created.id,
    needs: [
      {
        kind: "access",
        steps: [
          { check: "contacts", text: "Allow Contacts" },
          { check: "calendars", text: "Allow Calendars" },
        ],
      },
    ],
    title: "Grant Contacts and Calendars",
  });
  acknowledgeComputerHandoffs([created.id]);
  expect(readComputerHandoff(created.id)?.action).toEqual({
    check: "contacts",
    kind: "access",
    status: "missing",
  });

  // Step 1 becomes refused: clicking the handoff must read fresh status and pass `refused` (opens pane, never re-prompts).
  setHelperStatuses({
    ...ALL_DONE,
    calendars: "missing",
    contacts: "refused",
  });
  const opened: string[] = [];
  await openComputerHandoffAction(created.id, {
    openAccess: (check, status) => {
      opened.push(`${check}:${status}`);
      return Promise.resolve();
    },
  });
  expect(opened).toEqual(["contacts:refused"]);
  expect(readComputerHandoff(created.id)?.action).toEqual({
    check: "contacts",
    kind: "access",
    status: "refused",
  });

  // Step 1 is granted -> watcher rewrites the handoff's steps in place (preserving ack) and advances action to calendars.
  setHelperStatuses({
    ...ALL_DONE,
    calendars: "missing",
    contacts: "done",
  });
  await lookForAccessDone();
  const afterWatcher = readComputerHandoff(created.id);
  expect(afterWatcher?.acknowledgedAt).not.toBeNull();
  expect(afterWatcher?.action).toEqual({
    check: "calendars",
    kind: "access",
    status: "missing",
  });
  expect(afterWatcher?.steps).toEqual([
    { check: "contacts", status: "done", text: "Allow Contacts" },
    { check: "calendars", status: "missing", text: "Allow Calendars" },
  ]);

  // Clicking now opens step 2 (calendars:missing), never replaying contacts.
  await openComputerHandoffAction(created.id, {
    openAccess: (check, status) => {
      opened.push(`${check}:${status}`);
      return Promise.resolve();
    },
  });
  expect(opened).toEqual(["contacts:refused", "calendars:missing"]);
});

test("S6 Messages progression: Accessibility -> Automation -> live proof on click, refused never re-prompts, watcher rewrites steps", async () => {
  const build = automationBuildNow();
  const ref = `fix:messages-automation/${build}`;
  writeImessageAutomation({
    acts: ["reaction"],
    provenFor: "0.1.0 old-build",
    testRows: [],
  });

  // Start with both Accessibility and Automation missing.
  setHelperStatuses({
    ...ALL_DONE,
    accessibility: "missing",
    automation: "missing",
  });
  await checkMessagesAutomation(ref);
  acknowledgeComputerHandoffs([ref]);
  expect(readComputerHandoff(ref)?.steps).toEqual([
    { check: "accessibility", status: "missing", text: "Accessibility" },
    {
      check: "automation",
      status: "missing",
      text: "Automation for Messages",
    },
  ]);

  // Accessibility granted, Automation refused: watcher rewrites steps and click opens Automation (refused -> pane, not prompt).
  setHelperStatuses({
    ...ALL_DONE,
    accessibility: "done",
    automation: "refused",
  });
  await lookForAccessDone();
  expect(readComputerHandoff(ref)?.steps).toEqual([
    { check: "accessibility", status: "done", text: "Accessibility" },
    {
      check: "automation",
      status: "refused",
      text: "Automation for Messages",
    },
  ]);

  const seen: string[] = [];
  let proved = 0;
  await openComputerHandoffAction(ref, {
    checkMessages: async (read = readAccessNow) => {
      const { statuses } = await read();
      for (const check of ["accessibility", "automation"] as const) {
        const status = statuses[check] ?? "missing";
        if (status !== "done") {
          seen.push(`${check}:${status}`);
          return { asked: check };
        }
      }
      proved += 1;
      return { proof: Promise.resolve([]) };
    },
  });
  expect(seen).toEqual(["automation:refused"]);
  expect(proved).toBe(0);
  expect(readComputerHandoff(ref)).toBeDefined();

  // Both granted: clicking runs live proof and clears the handoff.
  setHelperStatuses(ALL_DONE);
  await openComputerHandoffAction(ref, {
    checkMessages: (read) =>
      startMessagesAutomationCheck(read, () => {
        proved += 1;
        return Promise.resolve([]);
      }),
  });
  expect(proved).toBe(1);
  expect(readComputerHandoff(ref)).toBeUndefined();
});

test("S6 stale handoffs: watcher clears lapsed, withdrawn, deferred, resolved sign-in, and changed-build Messages handoffs", async () => {
  const now = clock();
  // 1. Withdrawn access card.
  const withdrawn = await submitOwnerRequest("planner", {
    context: "Need Photos.",
    deadline: new Date(now.getTime() + 2 * DAY).toISOString(),
    doneSeenBy: "access",
    needs: [{ kind: "access", steps: [{ check: "photos", text: "Photos" }] }],
    onSilence: null,
    options: [
      { id: "show", label: "Show on my computer", looks: true },
      { id: "drop", label: "Drop" },
    ],
    question: "Allow Photos?",
    title: "Allow Photos",
  });
  putComputerHandoff({
    action: { check: "photos", kind: "access", status: "missing" },
    id: withdrawn.id,
    title: "Allow Photos",
  });
  await submitOwnerRequest("planner", {
    why: "no longer needed",
    withdraw: withdrawn.id,
  });

  // 2. Lapsed access card (deadline 2h ahead, watcher runs 3h ahead).
  const lapsed = await submitOwnerRequest("planner", {
    context: "Need Contacts.",
    deadline: new Date(now.getTime() + 2 * HOUR).toISOString(),
    doneSeenBy: "access",
    needs: [
      { kind: "access", steps: [{ check: "contacts", text: "Contacts" }] },
    ],
    onSilence: null,
    options: [
      { id: "show", label: "Show on my computer", looks: true },
      { id: "drop", label: "Drop" },
    ],
    question: "Allow Contacts?",
    title: "Allow Contacts",
  });
  putComputerHandoff({
    action: { check: "contacts", kind: "access", status: "missing" },
    id: lapsed.id,
    title: "Allow Contacts",
  });

  // 3. Deferred access card.
  const deferred = await submitOwnerRequest("planner", {
    context: "Need Calendars.",
    deadline: new Date(now.getTime() + 2 * DAY).toISOString(),
    doneSeenBy: "access",
    needs: [
      { kind: "access", steps: [{ check: "calendars", text: "Calendars" }] },
    ],
    onSilence: null,
    options: [
      { id: "show", label: "Show on my computer", looks: true },
      { id: "drop", label: "Drop" },
    ],
    question: "Allow Calendars?",
    title: "Allow Calendars",
  });
  putComputerHandoff({
    action: { check: "calendars", kind: "access", status: "missing" },
    id: deferred.id,
    title: "Allow Calendars",
  });
  await recordCorrection({
    kind: "deferred",
    ref: deferred.id,
    until: new Date(now.getTime() + 4 * HOUR).toISOString(),
  });

  // 4. Linking a bridge clears its open card.
  mkdirSync(BRIDGES, { recursive: true });
  writeFileSync(
    SIGN_INS,
    JSON.stringify([
      { label: "Messenger", name: "messenger", state: "signed-out" },
    ])
  );
  expect(
    (await readCards()).some((c) => c.ref === "fix:signed-out/messenger")
  ).toBe(true);
  forgetSignIn("messenger");
  expect(
    (await readCards()).some((c) => c.ref === "fix:signed-out/messenger")
  ).toBe(false);

  // 5. Messages automation handoff with an outdated build ref.
  writeImessageAutomation({
    acts: ["reaction"],
    provenFor: "0.1.0 old-build",
    testRows: [],
  });
  putComputerHandoff({
    action: { kind: "messages-automation" },
    id: "fix:messages-automation/stale-build-000",
    title: "Let Life react and reply in Messages again",
  });

  // Run watcher past the lapsed card's 2h deadline (still inside the deferred card's 4h hold).
  await lookForAccessDone(undefined, new Date(now.getTime() + 3 * HOUR));

  expect(readComputerHandoff(withdrawn.id)).toBeUndefined();
  expect(readComputerHandoff(lapsed.id)).toBeUndefined();
  expect(readComputerHandoff(deferred.id)).toBeUndefined();
  expect(readComputerHandoff("fix:signed-out/messenger")).toBeUndefined();
  expect(
    readComputerHandoff("fix:messages-automation/stale-build-000")
  ).toBeUndefined();
});

test("unrecognized desktop steps cannot hide an unrelated permission during acknowledgement", () => {
  const valid = putComputerHandoff({
    action: { kind: "access", check: "photos", status: "missing" },
    id: "photos",
    title: "Allow photos",
  });
  writeFileSync(
    COMPUTER_HANDOFFS,
    JSON.stringify([
      { ...valid, id: "obsolete", action: { kind: "retired" } },
      valid,
    ])
  );
  expect(readComputerHandoffs()).toEqual([valid]);
  const now = clock();
  acknowledgeComputerHandoffs([valid.id], now);
  expect(readComputerHandoffs()).toEqual([
    { ...valid, acknowledgedAt: now.toISOString() },
  ]);
});

test("S6 long-poll clamp, abort, in-process wake, and cross-process wake + file-locked concurrent writes (no lost updates)", async () => {
  // 1. Negative waitMs clamps to 0 and returns immediately.
  const first = await readComputerHandoffsReply();
  const t0 = performance.now();
  const immediate = await readComputerHandoffsReply(first.version, -500);
  expect(immediate.version).toBe(first.version);
  expect(performance.now() - t0).toBeLessThan(200);

  // 2. AbortSignal cancels an active long-poll immediately (even with huge waitMs > MAX_LONG_POLL_MS).
  const ac = new AbortController();
  const t1 = performance.now();
  const abortedPromise = readComputerHandoffsReply(
    first.version,
    999_999,
    ac.signal
  );
  setTimeout(() => ac.abort(), 40);
  await abortedPromise;
  expect(performance.now() - t1).toBeLessThan(1000);

  // 3. Cross-process write wakes long poll promptly, and concurrent multi-process writes lose no entries.
  const writerCode = `
    const { putComputerHandoff } = await import(${JSON.stringify(join(process.cwd(), "apps/server/src/host/platform/computer-handoffs.ts"))});
    const id = process.argv[1];
    const count = Number(process.argv[2] ?? "1");
    for (let i = 0; i < count; i += 1) {
      putComputerHandoff({
        action: { kind: "none" },
        id: count === 1 ? id : id + "-" + i,
        title: "Cross-process " + id + "-" + i,
      });
    }
  `;
  const childEnv = {
    ...process.env,
    LIFE_STATE_DIR,
    [TEST_SHARES_COPY]: "1",
  };
  const watchStart = performance.now();
  const watching = readComputerHandoffsReply(first.version, 10_000);
  const crossProc = Bun.spawn(
    [process.execPath, "-e", writerCode, "xproc-1", "1"],
    {
      env: childEnv,
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  const [woken, exitCode] = await Promise.all([watching, crossProc.exited]);
  expect(exitCode).toBe(0);
  expect(performance.now() - watchStart).toBeLessThan(4000);
  expect(woken.handoffs.map((h) => h.id)).toContain("xproc-1");

  // 4. Lost-update race test: two child processes + parent concurrently writing distinct handoffs under the file lock.
  const childA = Bun.spawn(
    [process.execPath, "-e", writerCode, "race-a", "8"],
    {
      env: childEnv,
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  const childB = Bun.spawn(
    [process.execPath, "-e", writerCode, "race-b", "8"],
    {
      env: childEnv,
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  for (let i = 0; i < 8; i += 1) {
    putComputerHandoff({
      action: { kind: "none" },
      id: `race-p-${i}`,
      title: `Parent ${i}`,
    });
  }
  const [codeA, codeB] = await Promise.all([childA.exited, childB.exited]);
  expect([codeA, codeB]).toEqual([0, 0]);
  const ids = new Set(readComputerHandoffs().map((h) => h.id));
  for (let i = 0; i < 8; i += 1) {
    expect(ids.has(`race-a-${i}`)).toBe(true);
    expect(ids.has(`race-b-${i}`)).toBe(true);
    expect(ids.has(`race-p-${i}`)).toBe(true);
  }
});
