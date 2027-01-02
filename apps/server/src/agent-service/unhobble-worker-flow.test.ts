import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import {
  agentOf,
  assignmentOf,
  openTurn,
} from "../agent-service-reads/agent-service-read";
import { readWaitSchedule } from "../agent-service-reads/assignment-reads";
import { readEntrySounds } from "../agent-service-reads/entry-sounds";
import {
  eventChannelsOf,
  readOwnerDayCursor,
} from "../agent-service-reads/owner-day";
import { readSoundlessEntries } from "../agent-service-reads/soundless-entries";
import { clock, DAY, HOUR } from "../core/clock";
import { keepSound } from "../core/notification-sounds";
import { setSettings } from "../core/settings";
import { callFilterOf } from "../events/ended-calls";
import { OWNER_DAY_STARTED } from "../events/event-channels";
import { waitChannelsOf } from "../events/events";
import { filterRefusalOf } from "../events/wait-filters";
import { lookForMatterWaits } from "../host/matters/matter-waits";
import { appendMatterEvent } from "../memory/matters/matter-direct";
import { isEligibleForMatterReview } from "../memory/matters/matter-events";
import { readMatterById } from "../memory/matters/matter-index-reads";
import { LEDGER } from "../memory/store/memory-paths";
import * as zoneStore from "../memory/time/zone-store";
import * as push from "../phone-push/voice-server-push";
import {
  register,
  setAssignmentWakeConditions,
} from "./assignments/assignment-writes";
import { waitLinesOf } from "./assignments/packet-records";
import { askLife } from "./main-session/main-session";
import { receiveSpokenAndForwardedOwnerAsks } from "./main-session/spoken-and-told-ask-intake";
import { openEntry } from "./main-session/thread-entries";
import { activeTurnCredentialOf } from "./runtimes/session-tool-credentials";
import { saveSpokenAndForwardedOwnerAsksCursor } from "./store/agent-event-writes";
import { blankThreadEntries } from "./store/thread-entry-maintenance";
import { readUnsentThreadPushes } from "./store/thread-push-queue";
import type { TestAgentService } from "./test-support/test-agent-service";
import {
  advance,
  ahead,
  asgOf,
  callAgentToolOf,
  flush,
  setup,
} from "./test-support/test-agent-service";
import { pollChannels, readPeopleOnce } from "./wakes/agent-service-polls";
import { wakeDue } from "./wakes/wake-due";

afterEach(() => setSettings({ agentService: null }));

const tick = async (t: TestAgentService) => {
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  await wakeDue(t.agentService);
  await flush();
};

const endTurn = async (t: TestAgentService, agent: string) => {
  const session = t.agentService.db
    .query<{ session: string }, [string]>(
      "select session from agent where id = ?"
    )
    .get(agent)?.session;
  t.fake.exit(session ?? "");
  await flush();
};

const McpResponse = z.object({
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
    })
    .optional(),
});

const mcpText = (sse: string): string => {
  const line = sse.split("\n").find((l) => l.startsWith("data: "));
  if (line === undefined) return sse;
  const parsed = McpResponse.safeParse(JSON.parse(line.slice(6)));
  return parsed.success ? (parsed.data.result?.content?.[0]?.text ?? sse) : sse;
};

const mcpJson = (sse: string): Record<string, unknown> =>
  z.record(z.string(), z.unknown()).parse(JSON.parse(mcpText(sse)));

const setupWithHandedWorker = async (
  words = "Send me a silent daily morning brief"
) => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const t = setup();
  t.agentService.runtimes.claude = t.fake.runtime;
  saveSpokenAndForwardedOwnerAsksCursor(t.agentService.db, {
    line: existsSync(LEDGER)
      ? readFileSync(LEDGER, "utf8").split("\n").length - 1
      : 0,
    waiting: [],
  });
  const worker = register(t.agentService, {
    brief: "Morning brief",
    runtime: "claude",
  });
  advance(60_000);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
      requestedWorkSince: ahead(0),
    },
  });
  advance(60_000);
  const done = askLife(t.agentService, { key: words, words }, () => undefined);
  await flush();
  const main =
    t.agentService.db
      .query<{ id: string }, []>("select id from agent where role = 'main'")
      .get()?.id ?? "";
  const ref = t.fake.said.at(-1)?.ref ?? "";
  const fwd = await callAgentToolOf(t, main, "forward_owner_ask_to_agent", {
    agent: worker,
    kind: "other",
    said: words,
  });
  expect(fwd).toContain("arrives in this conversation");
  t.fake.hear(ref, { kind: "words", text: "On it." });
  t.fake.exit(ref);
  await done;
  await tick(t);
  const turnAsg = openTurn(t.agentService.db, worker)?.assignment_id;
  const askRow = t.agentService.db
    .query<{ ask: string; assignment_id: string }, [string]>(
      "select h.ask, h.assignment_id from handed_work h join assignment s on s.id = h.assignment_id where s.agent_id = ? order by h.rowid desc limit 1"
    )
    .get(worker);
  const asg = turnAsg ?? askRow?.assignment_id ?? asgOf(t.agentService, worker);
  return { asg, ask: askRow?.ask ?? "", main, t, worker };
};

describe("1. report_work_result: silent and recurring thread updates", () => {
  test("answer-sound: a result and an update each play the sound given with them, and an unknown one posts nothing", async () => {
    const { t, worker } = await setupWithHandedWorker();
    const { db } = t.agentService;
    const refused = await callAgentToolOf(t, worker, "report_work_result", {
      sound: "Kazoo",
      text: "The tickets are booked.",
    });
    expect(refused).toContain("Kazoo");
    expect(readUnsentThreadPushes(db)).toHaveLength(0);

    await callAgentToolOf(t, worker, "report_work_result", {
      sound: "Marimba",
      text: "The tickets are booked.",
    });
    await callAgentToolOf(t, worker, "report_work_result", {
      text: "Doors open at 19:00.",
      update: true,
    });
    await callAgentToolOf(t, worker, "report_work_result", {
      sound: "default",
      text: "The seats moved.",
      update: true,
    });
    const [booked, , moved] = readUnsentThreadPushes(db).map((p) => p.entryId);
    expect([...readEntrySounds(db)]).toStrictEqual([
      [booked ?? 0, await keepSound("Marimba", { canReadFiles: false })],
      [moved ?? 0, "default"],
    ]);
  });

  test("initial reply pushes once; update:true + silent:true posts recurring thread replies with a soundless push; deleted origin & unknown asks refused", async () => {
    const { t, worker } = await setupWithHandedWorker();

    // Initial setup reply (loud)
    const first = await callAgentToolOf(t, worker, "report_work_result", {
      text: "Daily brief is set up.",
    });
    expect(first).toContain("in the conversation");
    expect(readUnsentThreadPushes(t.agentService.db)).toHaveLength(1);

    // Duplicate without update:true still refused
    const dup = await callAgentToolOf(t, worker, "report_work_result", {
      text: "Oops duplicate.",
    });
    expect(dup).toContain("Not done");

    // Silent recurring update still notifies him, without a sound
    const brief1 = await callAgentToolOf(t, worker, "report_work_result", {
      silent: true,
      text: "Morning brief #1",
      update: true,
    });
    expect(brief1).toContain("a notification that makes no sound");
    expect(readUnsentThreadPushes(t.agentService.db)).toMatchObject([
      {},
      { isSoundless: true, kind: "thread.answered", unsolicited: true },
    ]);

    // A phone that finds the entry before its push is told the same.
    const [, briefPush] = readUnsentThreadPushes(t.agentService.db);
    expect([...readSoundlessEntries(t.agentService.db)]).toStrictEqual([
      briefPush?.entryId ?? 0,
    ]);

    // The relay refuses it once, then takes it: the same soundless push both times.
    let isAccepted = false;
    const pushes = spyOn(push, "notifyPhone").mockImplementation(() =>
      Promise.resolve(isAccepted)
    );
    const soundless = () =>
      pushes.mock.calls
        .map(([p]) => p)
        .filter((p) => "level" in p && p.level === "passive");
    await tick(t);
    expect(soundless()).toHaveLength(1);
    isAccepted = true;
    advance(2 * 60_000);
    await tick(t);
    expect(soundless()).toHaveLength(2);
    expect(soundless()[1]).toStrictEqual(soundless()[0]);
    expect(readUnsentThreadPushes(t.agentService.db)).toHaveLength(0);
    pushes.mockRestore();

    // Loud update queues a push
    const brief2 = await callAgentToolOf(t, worker, "report_work_result", {
      text: "Urgent update",
      update: true,
    });
    expect(brief2).toContain("in the conversation");
    expect(readUnsentThreadPushes(t.agentService.db)).toHaveLength(1);
    expect(
      readUnsentThreadPushes(t.agentService.db).at(-1)?.isSoundless
    ).toBeUndefined();

    // Unknown ask id on update:true is refused
    const badAsk = await callAgentToolOf(t, worker, "report_work_result", {
      asks: ["ask_nonexistent"],
      text: "Should fail",
      update: true,
    });
    expect(badAsk).toContain("Not done");

    // finish_assignment does not double-post
    await callAgentToolOf(t, worker, "finish_assignment", {
      outcome: "Stopped by test.",
    });
    const replies = t.agentService.db
      .query<{ answer: string }, []>(
        "select answer from thread_entry where follows is not null order by id"
      )
      .all()
      .map((r) => r.answer);
    expect(replies).toEqual([
      "Daily brief is set up.",
      "Morning brief #1",
      "Urgent update",
    ]);

    // Deleted origin entry refuses update:true
    const { t: t2, worker: w2 } = await setupWithHandedWorker("Second brief");
    await callAgentToolOf(t2, w2, "report_work_result", {
      silent: true,
      text: "Setup 2.",
    });
    const entryId = t2.agentService.db
      .query<{ id: number }, []>(
        "select id from thread_entry where words = 'Second brief'"
      )
      .get()?.id;
    expect(entryId).toBeDefined();
    if (entryId !== undefined) {
      blankThreadEntries(
        t2.agentService.db,
        [entryId],
        [],
        clock().toISOString()
      );
    }
    const afterDel = await callAgentToolOf(t2, w2, "report_work_result", {
      silent: true,
      text: "After delete",
      update: true,
    });
    expect(afterDel).toContain("Not done");
  });
});

describe("2. create_matter(attach) and drop_own_matter", () => {
  test("worker can attach to a Matter it opens, write notes in the same turn, and drop its own step-less Matter cleanly", async () => {
    const { asg, ask, t, worker } = await setupWithHandedWorker();

    const created = mcpJson(
      await callAgentToolOf(t, worker, "create_matter", {
        ask,
        attach: true,
        goal: "Deliver daily morning brief",
        name: "Morning brief",
      })
    );
    expect(created.state).toBe("opened");
    expect(created.attached).toBe(true);
    const createdId = typeof created.id === "string" ? created.id : "";

    // Assignment, turn, and live credential are all bound to the new Matter
    expect(assignmentOf(t.agentService.db, asg)?.matter_id).toBe(createdId);
    const turn = openTurn(t.agentService.db, worker);
    expect(turn?.matter_id).toBe(createdId);
    expect(
      turn
        ? activeTurnCredentialOf(t.agentService.db, turn.id)?.subjectId
        : null
    ).toBe(createdId);

    // Subsequent Matter tool call works in the exact same turn
    const noted = await callAgentToolOf(
      t,
      worker,
      "replace_matter_work_notes",
      {
        text: "User prefers concise bullets.",
      }
    );
    expect(noted).not.toContain("Not done");

    // Repeating attach with the same ask while already bound returns already_open (idempotent)
    const secondAttach = mcpJson(
      await callAgentToolOf(t, worker, "create_matter", {
        ask,
        attach: true,
        name: "Another",
      })
    );
    expect(secondAttach).toEqual({
      attached: true,
      id: createdId,
      state: "already_open",
    });

    // Worker can drop the Matter it opened itself, unbinding assignment, turn, and credential
    const dropped = mcpJson(
      await callAgentToolOf(t, worker, "drop_own_matter", {
        matter: createdId,
        reason: "Opened by mistake; direct task is cleaner",
      })
    );
    expect(dropped).toEqual({ id: createdId, state: "dropped" });
    const droppedMatter = readMatterById(createdId);
    expect(
      droppedMatter !== null &&
        droppedMatter !== undefined &&
        isEligibleForMatterReview(droppedMatter)
    ).toBe(false);
    expect(assignmentOf(t.agentService.db, asg)?.matter_id).toBeNull();
    expect(openTurn(t.agentService.db, worker)?.matter_id).toBeNull();
    expect(
      turn ? activeTurnCredentialOf(t.agentService.db, turn.id)?.subjectId : "x"
    ).toBeNull();

    // Wait still works in the same turn after unbinding
    const waited = await callAgentToolOf(
      t,
      worker,
      "set_assignment_wake_conditions",
      {
        events: [],
        reason: "Next morning",
        until: ahead(DAY),
      }
    );
    expect(waited).not.toContain("Not done");
  });

  test("drop_own_matter refuses owner-opened, owner-held, step-bearing, protected, and other-assignment Matters", async () => {
    const { ask, t, worker } = await setupWithHandedWorker();
    const nowIso = clock().toISOString();
    const laterIso = new Date(clock().getTime() + 1000).toISOString();

    // 1. Owner-opened Matter (origin: "ask")
    const ownerMatter = "matter_00000000aa01";
    appendMatterEvent({
      at: nowIso,
      by: "owner",
      goal: "Owner goal",
      kind: "opened",
      matterId: ownerMatter,
      origin: "ask",
      people: [],
      primary: { at: nowIso, ref: ask },
      projects: [],
      said: "Owner opened this",
    });
    expect(
      await callAgentToolOf(t, worker, "drop_own_matter", {
        matter: ownerMatter,
        reason: "try",
      })
    ).toContain("Not done");

    // 2. Agent-opened Matter held by owner (control: "owner")
    const heldMatter = "matter_00000000aa02";
    appendMatterEvent({
      at: nowIso,
      by: "owner",
      goal: "Held goal",
      kind: "opened",
      matterId: heldMatter,
      origin: "agent",
      people: [],
      primary: { at: nowIso, ref: ask },
      projects: [],
      said: "Held",
    });
    appendMatterEvent({
      at: laterIso,
      action: "take",
      by: "owner",
      kind: "control",
      matterId: heldMatter,
    });
    expect(
      await callAgentToolOf(t, worker, "drop_own_matter", {
        matter: heldMatter,
        reason: "try",
      })
    ).toContain("Not done");

    // 3. Agent-opened Matter with a step
    const steppedMatter = "matter_00000000aa03";
    appendMatterEvent({
      at: nowIso,
      by: "owner",
      goal: "Stepped goal",
      kind: "opened",
      matterId: steppedMatter,
      origin: "agent",
      people: [],
      primary: { at: nowIso, ref: ask },
      projects: [],
      said: "Stepped",
    });
    appendMatterEvent({
      at: laterIso,
      by: "code",
      kind: "step",
      matterId: steppedMatter,
      owes: "owner",
      refs: [{ at: nowIso, ref: ask }],
      text: "Do the thing",
    });
    expect(
      await callAgentToolOf(t, worker, "drop_own_matter", {
        matter: steppedMatter,
        reason: "try",
      })
    ).toContain("Not done");

    // 4. Protected Matter (followedFor: "money")
    const moneyMatter = "matter_00000000aa04";
    appendMatterEvent({
      at: nowIso,
      by: "owner",
      followedFor: "money",
      goal: "Pay invoice",
      kind: "opened",
      matterId: moneyMatter,
      origin: "agent",
      people: [],
      primary: { at: nowIso, ref: ask },
      projects: [],
      said: "Pay invoice",
    });
    expect(
      await callAgentToolOf(t, worker, "drop_own_matter", {
        matter: moneyMatter,
        reason: "try",
      })
    ).toContain("Not done");

    // 5. Matter opened from a different ask/assignment (even if bound to this worker!)
    const foreignMatter = "matter_00000000aa05";
    appendMatterEvent({
      at: nowIso,
      by: "owner",
      goal: "Foreign",
      kind: "opened",
      matterId: foreignMatter,
      origin: "agent",
      people: [],
      primary: { at: nowIso, ref: "ask_other_worker" },
      projects: [],
      said: "Foreign",
    });
    expect(
      await callAgentToolOf(t, worker, "drop_own_matter", {
        matter: foreignMatter,
        reason: "try",
      })
    ).toContain("Not done");

    // 6. Second assignment bound directly to an agent-opened Matter still cannot drop it
    const otherWorker = register(t.agentService, {
      brief: "Other worker",
      matter: foreignMatter,
      runtime: "claude",
    });
    await tick(t);
    expect(
      await callAgentToolOf(t, otherWorker, "drop_own_matter", {
        matter: foreignMatter,
        reason: "try from bound non-opener",
      })
    ).toContain("Not done");
  });
});

describe("3. Recurring wall-time schedule on set_assignment_wake_conditions", () => {
  test("computes next wall time, carries across turns, adapts to zone changes, validates errors, and clears on end_schedule/finish", async () => {
    let tz = "Europe/Paris";
    using _z = spyOn(zoneStore, "zoneNow").mockImplementation(() => tz);
    const { asg, t, worker } = await setupWithHandedWorker();

    // Invalid combinations refused
    expect(
      await callAgentToolOf(t, worker, "set_assignment_wake_conditions", {
        events: [],
        reason: "both",
        schedule: { at: "2026-12-26T07:00", every: { n: 1, unit: "day" } },
        until: ahead(HOUR),
      })
    ).toContain('"isError":true');

    expect(
      await callAgentToolOf(t, worker, "set_assignment_wake_conditions", {
        events: [],
        reason: "bad zone",
        schedule: { at: "2026-12-26T07:00", every: { n: 1, unit: "day" } },
        zone: "Mars/Olympus",
      })
    ).toContain('"isError":true');

    expect(
      await callAgentToolOf(t, worker, "set_assignment_wake_conditions", {
        end_schedule: true,
        events: [],
        reason: "no until",
      })
    ).toContain('"isError":true');

    expect(
      await callAgentToolOf(t, worker, "set_assignment_wake_conditions", {
        events: [],
        reason: "non-default waitId",
        schedule: { at: "2026-12-26T07:00", every: { n: 1, unit: "day" } },
        waitId: "secondary",
      })
    ).toContain('"isError":true');

    // Pick a future wall date based on test clock
    const tomorrow = new Date(clock().getTime() + DAY)
      .toISOString()
      .slice(0, 10);
    const setRes = await callAgentToolOf(
      t,
      worker,
      "set_assignment_wake_conditions",
      {
        events: [],
        reason: "Daily morning brief",
        schedule: { at: `${tomorrow}T07:00`, every: { n: 1, unit: "day" } },
      }
    );
    expect(setRes).not.toContain('"isError":true');
    const firstUntil = assignmentOf(t.agentService.db, asg)?.wait_until ?? "";
    expect(firstUntil).toContain("T06:00:00Z"); // Europe/Paris (UTC+1 in Nov)
    const saved = readWaitSchedule(t.agentService.db, asg);
    expect(saved?.schedule.at).toBe(`${tomorrow}T07:00`);

    // Secondary waitId without until does not inherit the primary wait's schedule
    expect(
      await callAgentToolOf(t, worker, "set_assignment_wake_conditions", {
        events: [],
        reason: "secondary without until",
        waitId: "secondary",
      })
    ).toContain('"isError":true');

    // Shown in waitLinesOf
    const agentRow = agentOf(t.agentService.db, worker);
    const asgRow = assignmentOf(t.agentService.db, asg);
    expect(
      agentRow !== null &&
        asgRow !== null &&
        waitLinesOf(agentRow, asgRow, false, saved)
          .join("\n")
          .includes("Schedule:")
    ).toBe(true);

    // Owner moves to Bangkok (UTC+7); advance to firstUntil and re-arm omitting until & schedule
    await endTurn(t, worker);
    tz = "Asia/Bangkok";
    advance(Date.parse(firstUntil) - clock().getTime());
    await tick(t);

    const rearmed = await callAgentToolOf(
      t,
      worker,
      "set_assignment_wake_conditions",
      {
        events: [],
        reason: "Next morning brief",
      }
    );
    expect(rearmed).not.toContain('"isError":true');
    // 07:00 Asia/Bangkok (UTC+7) = 00:00:00Z!
    expect(assignmentOf(t.agentService.db, asg)?.wait_until).toContain(
      "T00:00:00Z"
    );

    // end_schedule clears the standing schedule
    const ended = await callAgentToolOf(
      t,
      worker,
      "set_assignment_wake_conditions",
      {
        end_schedule: true,
        events: [],
        reason: "One last check",
        until: ahead(HOUR),
      }
    );
    expect(ended).not.toContain('"isError":true');
    expect(readWaitSchedule(t.agentService.db, asg)).toBeUndefined();

    // Setting a schedule again and finishing clears it in closeOpenAssignment
    const nextWeek = new Date(clock().getTime() + 7 * DAY)
      .toISOString()
      .slice(0, 10);
    await callAgentToolOf(t, worker, "set_assignment_wake_conditions", {
      events: [],
      reason: "Back on schedule",
      schedule: { at: `${nextWeek}T07:00`, every: { n: 1, unit: "day" } },
    });
    expect(readWaitSchedule(t.agentService.db, asg)).toBeDefined();
    await callAgentToolOf(t, worker, "finish_assignment", {
      outcome: "Done.",
    });
    expect(readWaitSchedule(t.agentService.db, asg)).toBeUndefined();
  });
});

describe("4. owner_day event channel", () => {
  test("validates filter, never leaks into pollCalls, advances on owner ask, and wakes immediately once per day", async () => {
    using _z = spyOn(zoneStore, "zoneNow").mockReturnValue("UTC");
    const { asg, t, worker } = await setupWithHandedWorker();

    // Never matches calls
    expect(callFilterOf({ channels: ["owner_day"] })).toBeNull();

    // Refuses meaning + owner_day
    const channels = eventChannelsOf(t.agentService.db);
    expect(
      filterRefusalOf(
        { channels: ["owner_day"], meaning: "woke up" },
        waitChannelsOf(undefined, channels),
        channels
      )
    ).toContain("owner_day");

    // Worker waits on owner_day
    const asgRow = assignmentOf(t.agentService.db, asg);
    expect(asgRow).not.toBeNull();
    if (!asgRow) return;
    const waitRes = await setAssignmentWakeConditions(t.agentService, asgRow, {
      events: [{ channels: ["owner_day"] }],
      reason: "Wait for owner to start the day",
      until: ahead(2 * DAY),
    });
    expect("wait" in waitRes).toBe(true);
    await endTurn(t, worker);

    // Advance to next morning (after >=3h rest and later date)
    advance(DAY);
    openEntry(t.agentService.db, { words: "Hey Life what's on today?" });
    const cursor = readOwnerDayCursor(t.agentService.db);
    expect(cursor?.began).toBeDefined();

    // pollChannels queues owner.day_started once
    await pollChannels(t.agentService, readPeopleOnce());
    const events = t.agentService.db
      .query<{ name: string; event_id: string }, [string, string]>(
        "select name, event_id from event where assignment_id = ? and name = ?"
      )
      .all(asg, OWNER_DAY_STARTED);
    expect(events).toHaveLength(1);

    // Repeat poll does not duplicate
    await pollChannels(t.agentService, readPeopleOnce());
    const eventsAfter = t.agentService.db
      .query<{ name: string }, [string, string]>(
        "select name from event where assignment_id = ? and name = ?"
      )
      .all(asg, OWNER_DAY_STARTED);
    expect(eventsAfter).toHaveLength(1);

    // Wakes immediately (isAtOnce, no 60s settle delay)
    const turnsBefore = t.turns(worker).length;
    await tick(t);
    expect(t.turns(worker)).toHaveLength(turnsBefore + 1);
  });

  test("lookForMatterWaits wakes a canonical Matter watch waiting on owner_day", async () => {
    using _z = spyOn(zoneStore, "zoneNow").mockReturnValue("UTC");
    const { ask, t, worker } = await setupWithHandedWorker();
    const created = mcpJson(
      await callAgentToolOf(t, worker, "create_matter", {
        ask,
        attach: true,
        goal: "Morning brief on owner_day",
        name: "Brief watch",
      })
    );
    const matterId = typeof created.id === "string" ? created.id : "";
    expect(matterId).not.toBe("");
    const waited = await callAgentToolOf(
      t,
      worker,
      "set_assignment_wake_conditions",
      {
        events: [{ channels: ["owner_day"] }],
        reason: "Wait for owner day on Matter",
        until: ahead(2 * DAY),
      }
    );
    expect(waited).not.toContain('"isError":true');
    await endTurn(t, worker);

    advance(DAY);
    openEntry(t.agentService.db, { words: "Morning!" });
    const { wakes } = await lookForMatterWaits(clock(), {
      channels: eventChannelsOf(t.agentService.db),
      sources: [],
    });
    expect(wakes.some((w) => w.matter === matterId)).toBe(true);
  });
});
