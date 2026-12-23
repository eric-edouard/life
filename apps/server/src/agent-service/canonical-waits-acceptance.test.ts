import { describe, expect, it, onTestFinished } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { assignmentOf } from "../agent-service-reads/agent-service-read";
import { canResumeWork } from "../agent-service-reads/requested-work";
import { clock, HOUR, iso, MIN } from "../core/clock";
import { writeJson } from "../core/files";
import type { EventChannel } from "../events/event-channels";
import { voiceChannelOf } from "../events/event-channels";
import type { ListenedSource } from "../events/events";
import {
  lookForMatterWaits,
  readMatterWakes,
} from "../host/matters/matter-waits";
import { readMatterById } from "../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../memory/matters/matter-writer";
import { MATTER_LOG, OUT } from "../memory/store/memory-paths";
import { encode } from "../memory/store/page-cursor";
import { activeWaitsOfMatter } from "../records/matter-event";
import {
  conversation,
  pageFixture,
  turnFixture,
} from "../test-data/store-fixtures";
import { apply, Page } from "../voice-server/voice-server-feed";
import { openStore } from "../voice-server/voice-store";
import { tick } from "./agent-service-cycle";
import {
  endAssignment,
  openAssignment,
  register,
  replaceMatterWorkNotes,
  setAssignmentWakeConditions,
} from "./assignments/assignment-writes";
import { enable as enableRequestsOnly } from "./test-support/requested-controls-fixture";
import {
  advance,
  ahead,
  callAgentToolOf,
  listAgentTools,
  on,
  seeding,
  setup,
} from "./test-support/test-agent-service";
import { routeMatterWakes } from "./wakes/arrival-route";
import { wakeDue } from "./wakes/wake-due";

const AT = "2026-12-12T10:00:00.000Z";
const HOURS_AHEAD = 4;
const GAP_MINUTES = 5;
const REG_MINUTES = 10;
const ISO_DAY_LEN = 10;
const ISO_TURN_ID = 501;
const NEXT_TURN_ID = 502;
const FOUR_HOURS: number = HOURS_AHEAD * HOUR;
const FIVE_MIN: number = GAP_MINUTES * MIN;
const TEN_MIN: number = REG_MINUTES * MIN;

const seedOpenMatter = (matterId: string): void => {
  appendMatterEvent({
    at: AT,
    body: "Initial working document",
    by: "code",
    goal: "Sink repaired",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: AT, ref: `msg:whatsapp|${matterId}` },
    projects: [],
    title: "Repair sink",
  });
};

const stubPlacesChannel = (at: string): EventChannel => ({
  about: "places visited",
  beat: HOUR,
  block: () => null,
  event: "stay.arrived",
  hasPeople: false,
  hasPoint: true,
  isBusy: false,
  name: "places",
  quantities: [],
  read: () =>
    Promise.resolve([
      {
        at,
        day: at.slice(0, ISO_DAY_LEN),
        eventId: "stay_hw_1",
        matchable: {
          at,
          channel: "places",
          isNamedOnly: true,
          text: "Hardware Store",
        },
        payload: { at, id: "stay_hw_1" },
      },
    ]),
});

const stubChatSource = (at: string, id: string): ListenedSource => ({
  incoming: () => ({ end: Date.parse(at), rows: [] }),
  kind: "chat",
  label: "WhatsApp",
  name: "whatsapp",
  read: () => [
    {
      at,
      chat: "chat-plumber",
      fromMe: false,
      id,
      sender: "plumber",
      source: "whatsapp" as const,
      text: "Confirmed for noon",
    },
  ],
  onMap: false,
  silentAfter: 1,
});

const sortedWaitIdsOf = (matterId: string): string[] => {
  const m = readMatterById(matterId);
  return (m ? activeWaitsOfMatter(m) : [])
    .map(([k]) => k)
    .toSorted((a, b) => a.localeCompare(b));
};

const setupMultiWait = async (
  s: ReturnType<typeof setup>,
  matterId: string,
  until: string
) => {
  seedOpenMatter(matterId);
  const worker = await s.waiting();
  const asg = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "owner",
  });
  const row = assignmentOf(s.agentService.db, asg);
  if (!row) {
    throw new Error("expected assignment");
  }
  const stale = replaceMatterWorkNotes(s.agentService, row, "stale", {
    expectedRevision: 0,
  });
  await setAssignmentWakeConditions(s.agentService, row, {
    events: [{ chat: "chat-plumber", from_me: false }],
    reason: "Plumber reply",
    until,
    waitId: "wait-reply",
  });
  await setAssignmentWakeConditions(s.agentService, row, {
    events: [{ channels: ["places"], text_matches: "Hardware Store" }],
    fallbackReason: "Only arrival or noon deadline confirms pickup",
    reason: "Hardware store pickup",
    until,
    waitId: "wait-place",
  });
  return { asg, row, stale };
};

const runMultiWaitScenario = async () => {
  const s = setup();
  const matterId = "matter_00000000ac30";
  const now = clock();
  const until = iso(now.getTime() + FOUR_HOURS);
  const placesAt = iso(now.getTime() + HOUR);
  s.agentService.channels = [stubPlacesChannel(placesAt)];
  const { asg, row, stale } = await setupMultiWait(s, matterId, until);
  const sqlWaitUntil = assignmentOf(s.agentService.db, asg)?.wait_until ?? null;
  const bothWaits = sortedWaitIdsOf(matterId);
  await setAssignmentWakeConditions(s.agentService, row, {
    cancel: true,
    events: [],
    reason: "Cancel reply wait",
    until,
    waitId: "wait-reply",
  });
  await endAssignment(s.agentService, row, "Compute released");
  const cursorFile = join(s.dir, "multi-waits.json");
  await rm(join(OUT, "matter-index.sqlite"), { force: true });
  await rm(cursorFile, { force: true });
  const survivingWaits = sortedWaitIdsOf(matterId);
  const { wakes } = await lookForMatterWaits(new Date(placesAt), {
    channels: [stubPlacesChannel(placesAt)],
    cursorFile,
    logFile: MATTER_LOG,
    sources: [],
  });
  await rm(MATTER_LOG, { force: true });
  return {
    bothWaits,
    isStaleError: "error" in stale,
    matterId,
    sqlWaitUntil,
    survivingWaits,
    wakes,
  };
};

const runReadToListenGapScenario = async () => {
  const s = setup();
  const matterId = "matter_00000000ac31";
  const t0 = clock();
  const t1 = iso(t0.getTime() + FIVE_MIN);
  const t2 = new Date(t0.getTime() + TEN_MIN);
  const cursorFile = join(s.dir, "gap-waits.json");
  writeJson(cursorFile, {
    cursor: encode({ whatsapp: t2.getTime() }),
    wakes: [],
    watchSources: {},
  });
  seedOpenMatter(matterId);
  appendMatterEvent({
    at: t2.toISOString(),
    by: "code",
    kind: "watch",
    matterId,
    waitId: "gap-step",
    watch: {
      effectiveAt: t0.toISOString(),
      ends: false,
      expects: "Plumber replies before watch registration",
      triggers: [{ chat: "chat-plumber" }],
      until: iso(t0.getTime() + FOUR_HOURS),
    },
  });
  const { wakes } = await lookForMatterWaits(t2, {
    channels: [],
    cursorFile,
    logFile: MATTER_LOG,
    sources: [stubChatSource(t1, "whatsapp:gap-reply-1")],
  });
  await rm(MATTER_LOG, { force: true });
  return { matterId, wakes };
};

const runSilentReleaseScenario = async () => {
  const s = setup();
  const matterId = "matter_00000000ac32";
  seedOpenMatter(matterId);
  const worker = register(s.agentService, {
    brief: "Test silent Matter worker",
    folder: s.dir,
    matter: matterId,
    runtime: "fake",
  });
  const asg = on(s.agentService, worker).id;
  await tick(s.agentService, false);
  await s.end(worker);
  await s.end(worker);
  const settled = assignmentOf(s.agentService.db, asg);
  await rm(MATTER_LOG, { force: true });
  return settled;
};

const runSubjectIsolationScenario = async () => {
  const s = setup();
  const worker = await s.waiting();
  const asgA = openAssignment(s.agentService, worker, {
    matter: "matter_00000000ac40",
    openedBy: "owner",
  });
  const asgB = openAssignment(s.agentService, worker, {
    matter: "matter_00000000ac41",
    openedBy: "owner",
  });
  const now = clock().toISOString();
  seeding(s.agentService.db).run(
    "insert into turn (id, agent_id, assignment_id, matter_id, session, cause, started_at, begun_at, ended_at) values (?, ?, ?, 'matter_00000000ac40', 'sess_shared', 'event', ?, ?, ?)",
    [ISO_TURN_ID, worker, asgA, now, now, now]
  );
  const rowA = assignmentOf(s.agentService.db, asgA);
  const rowB = assignmentOf(s.agentService.db, asgB);
  if (!(rowA && rowB)) {
    throw new Error("expected assignments");
  }
  return {
    sameMatter: canResumeWork(
      s.agentService.db,
      rowA,
      "sess_shared",
      NEXT_TURN_ID
    ),
    otherMatter: canResumeWork(
      s.agentService.db,
      rowB,
      "sess_shared",
      NEXT_TURN_ID
    ),
  };
};

describe("canonical multi-wait and read-to-listen gap", () => {
  it("supports two independent obligations on one Matter (chat + places with fallbackReason), cancels one, survives session disposal and crash/rebuild", async () => {
    const r = await runMultiWaitScenario();
    expect(r.isStaleError).toBe(true);
    expect(r.sqlWaitUntil).toBeNull();
    expect(r.bothWaits).toStrictEqual(["wait-place", "wait-reply"]);
    expect(r.survivingWaits).toStrictEqual(["wait-place"]);
    expect(r.wakes).toStrictEqual([
      expect.objectContaining({
        fallbackReason: "Only arrival or noon deadline confirms pickup",
        matter: r.matterId,
        waitId: "wait-place",
        why: "watch",
      }),
    ]);
  });

  it("catches an intervening reply during the read-to-listen gap after cursor advanced", async () => {
    const r = await runReadToListenGapScenario();
    expect(r.wakes).toStrictEqual([
      expect.objectContaining({
        matter: r.matterId,
        source: expect.objectContaining({
          sourceRef: "msg:whatsapp|whatsapp:gap-reply-1",
        }),
        waitId: "gap-step",
        why: "watch",
      }),
    ]);
  });
});

const END_STANDING_KEY = "end_standing";
const TEXT_MATCHES_KEY = "text_matches";
const OVER_PAGE_COUNT = 505;
const OVER_PAGE_MATCH_INDEX = 504;

const stubTextSource = (
  at: string,
  chat: string,
  text: string
): ListenedSource => ({
  incoming: (): { end: number; rows: [] } => ({
    end: Date.parse(at),
    rows: [],
  }),
  kind: "chat",
  label: "WhatsApp",
  name: "whatsapp",
  read: (): ReturnType<ListenedSource["read"]> => [
    {
      at,
      chat,
      fromMe: false,
      id: `whatsapp:${chat}-1`,
      sender: "contact",
      source: "whatsapp" as const,
      text,
    },
  ],
  onMap: false,
  silentAfter: 1,
});

const runStandingRenewals = async (
  s: ReturnType<typeof setup>,
  matterId: string
): Promise<{
  afterLift: ReturnType<typeof readMatterById>;
  afterRenew: ReturnType<typeof readMatterById>;
  badStep: Awaited<ReturnType<typeof setAssignmentWakeConditions>>;
}> => {
  const worker = register(s.agentService, {
    brief: "Standing and validation test",
    matter: matterId,
    runtime: "fake",
  });
  const row = on(s.agentService, worker);
  const until1 = iso(clock().getTime() + FOUR_HOURS);
  await setAssignmentWakeConditions(s.agentService, row, {
    events: [{ chat: "chat-standing", standing: true }],
    reason: "Watch standing chat",
    until: until1,
  });
  const badStep = await setAssignmentWakeConditions(s.agentService, row, {
    events: [{ chat: "chat-other" }],
    reason: "Bad step id",
    stepId: "not-a-valid-mev-id",
    until: until1,
  });
  await setAssignmentWakeConditions(s.agentService, row, {
    events: [{ chat: "chat-followup" }],
    reason: "Renewed wait keeps standing",
    until: iso(clock().getTime() + FOUR_HOURS + HOUR),
  });
  const afterRenew = readMatterById(matterId);
  await setAssignmentWakeConditions(s.agentService, row, {
    [END_STANDING_KEY]: true,
    events: [{ chat: "chat-final" }],
    reason: "Lifted standing",
    until: iso(clock().getTime() + FOUR_HOURS + HOUR + HOUR),
  });
  return { afterLift: readMatterById(matterId), afterRenew, badStep };
};

const runInvalidStepAndStandingScenario = async (): Promise<
  Awaited<ReturnType<typeof runStandingRenewals>>
> => {
  await rm(MATTER_LOG, { force: true });
  const s = setup();
  const matterId = "matter_00000000ac50";
  seedOpenMatter(matterId);
  const res = await runStandingRenewals(s, matterId);
  await rm(MATTER_LOG, { force: true });
  return res;
};

const seedEndingAndSiblingWaits = (
  matterId: string,
  at: string,
  until: string
): void => {
  appendMatterEvent({
    at,
    by: "code",
    kind: "watch",
    matterId,
    waitId: "wait-ending",
    watch: {
      ends: true,
      expects: "Invoice paid",
      triggers: [{ chat: "chat-pay", [TEXT_MATCHES_KEY]: "paid" }],
      until,
    },
  });
  appendMatterEvent({
    at,
    by: "code",
    kind: "watch",
    matterId,
    waitId: "wait-sibling",
    watch: {
      ends: false,
      expects: "Delivery slot",
      triggers: [{ chat: "chat-delivery" }],
      until,
    },
  });
};

const setupEndingSiblingMatter = (
  s: ReturnType<typeof setup>,
  matterId: string
): string => {
  const nowIso = clock().toISOString();
  appendMatterEvent({
    at: nowIso,
    body: "Initial working document",
    by: "code",
    goal: "Sink repaired",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: nowIso, ref: `msg:whatsapp|${matterId}` },
    projects: [],
  });
  register(s.agentService, {
    brief: "Cancel and sibling ending test",
    matter: matterId,
    runtime: "fake",
  });
  seedEndingAndSiblingWaits(
    matterId,
    nowIso,
    iso(clock().getTime() + FIVE_MIN)
  );
  return iso(clock().getTime() + MIN);
};

const cancelAndCheckWakes = async (
  s: ReturnType<typeof setup>,
  matterId: string,
  cursorFile: string,
  wakes: Awaited<ReturnType<typeof lookForMatterWaits>>["wakes"],
  paySource: ListenedSource
): Promise<{
  persistedAfterCancel: ReturnType<typeof readMatterWakes>;
  routedAfterCancel: ReturnType<typeof routeMatterWakes>;
}> => {
  appendMatterEvent({
    at: iso(clock().getTime() + FIVE_MIN),
    by: "code",
    kind: "watch",
    matterId,
    waitId: "wait-ending",
    watch: null,
  });
  const routedAfterCancel = routeMatterWakes(s.agentService, wakes, {
    matterFile: MATTER_LOG,
  });
  await lookForMatterWaits(new Date(iso(clock().getTime() + TEN_MIN)), {
    channels: [],
    cursorFile,
    logFile: MATTER_LOG,
    sources: [paySource],
  });
  return {
    persistedAfterCancel: readMatterWakes(cursorFile),
    routedAfterCancel,
  };
};

const runCancelledWakeAndEndingSiblingScenario = async (): Promise<{
  closed: string[];
  lifecycle: string | undefined;
  persistedAfterCancel: ReturnType<typeof readMatterWakes>;
  routedAfterCancel: ReturnType<typeof routeMatterWakes>;
  survivingWaits: string[];
  wakes: Awaited<ReturnType<typeof lookForMatterWaits>>["wakes"];
}> => {
  await rm(MATTER_LOG, { force: true });
  const s = setup();
  const matterId = "matter_00000000ac51";
  const cursorFile = join(s.dir, "cancel-sibling-waits.json");
  const payAt = setupEndingSiblingMatter(s, matterId);
  const paySource = stubTextSource(payAt, "chat-pay", "paid");
  const { closed, wakes } = await lookForMatterWaits(new Date(payAt), {
    channels: [],
    cursorFile,
    logFile: MATTER_LOG,
    sources: [paySource],
  });
  const siblingStillOpen = readMatterById(matterId);
  const result = {
    closed,
    lifecycle: siblingStillOpen?.lifecycle,
    survivingWaits: siblingStillOpen ? sortedWaitIdsOf(matterId) : [],
    ...(await cancelAndCheckWakes(s, matterId, cursorFile, wakes, paySource)),
    wakes,
  };
  await rm(MATTER_LOG, { force: true });
  return result;
};

const makeOverPageSource = (baseMs: number): ListenedSource => {
  const events = Array.from({ length: OVER_PAGE_COUNT }, (_, i) => ({
    at: iso(baseMs + i + 1),
    chat: i === OVER_PAGE_MATCH_INDEX ? "chat-target" : "chat-noise",
    fromMe: false,
    id: `whatsapp:msg-${i}`,
    sender: "contact",
    source: "whatsapp" as const,
    text: i === OVER_PAGE_MATCH_INDEX ? "Target reached" : "Noise",
  }));
  return {
    incoming: (from?: number) => ({
      end: OVER_PAGE_COUNT,
      rows:
        from === undefined
          ? []
          : events
              .slice(from)
              .map((e, idx) => ({ at: e.at, id: e.id, row: from + idx })),
    }),
    kind: "chat",
    label: "WhatsApp",
    name: "whatsapp",
    read: (since: Date) =>
      events.filter((e) => Date.parse(e.at) >= since.getTime()),
    onMap: false,
    silentAfter: 1,
  };
};

const seedOverPageWatch = (matterId: string, baseMs: number): void => {
  seedOpenMatter(matterId);
  appendMatterEvent({
    at: AT,
    by: "code",
    kind: "watch",
    matterId,
    waitId: "wait-505",
    watch: {
      effectiveAt: iso(baseMs),
      ends: false,
      expects: "Target reply #505",
      triggers: [{ chat: "chat-target" }],
      until: iso(baseMs + FOUR_HOURS),
    },
  });
};

const runMissingCursorOverPageScenario = async (): Promise<{
  matterId: string;
  wakes: Awaited<ReturnType<typeof lookForMatterWaits>>["wakes"];
}> => {
  await rm(MATTER_LOG, { force: true });
  const s = setup();
  const matterId = "matter_00000000ac52";
  const baseMs = clock().getTime();
  seedOverPageWatch(matterId, baseMs);
  const opts = {
    channels: [],
    cursorFile: join(s.dir, "over-page-waits.json"),
    logFile: MATTER_LOG,
    sources: [makeOverPageSource(baseMs)],
  };
  const poll1 = await lookForMatterWaits(new Date(baseMs + FIVE_MIN), opts);
  const poll2 = await lookForMatterWaits(new Date(baseMs + TEN_MIN), opts);
  await rm(MATTER_LOG, { force: true });
  return { matterId, wakes: [...poll1.wakes, ...poll2.wakes] };
};

describe("zero default Matter renewal and subject isolation", () => {
  it("releases compute without inventing a default SQL renewal timer when a Matter turn ends silently", async () => {
    const settled = await runSilentReleaseScenario();
    expect(settled?.closed_at).not.toBeNull();
    expect(settled?.wait_is_default).toBe(0);
  });

  it("enforces Matter subject isolation in canResumeWork even when initiative is enabled", async () => {
    const r = await runSubjectIsolationScenario();
    expect(r).toStrictEqual({ otherMatter: false, sameMatter: true });
  });

  it("refuses invalid stepId without cancelling and preserves standing filters across renewals", async () => {
    const r = await runInvalidStepAndStandingScenario();
    expect("error" in r.badStep).toBe(true);
    expect(r.afterRenew?.watch?.triggers).toStrictEqual([
      { chat: "chat-followup" },
      { chat: "chat-standing" },
    ]);
    expect(r.afterRenew?.watch?.standingTriggers).toStrictEqual([
      { chat: "chat-standing" },
    ]);
    expect(r.afterLift?.watch?.triggers).toStrictEqual([
      { chat: "chat-final" },
    ]);
    expect(r.afterLift?.watch?.standingTriggers).toBeUndefined();
  });

  it("keeps sibling obligations open on narrow ends match and rejects wakes after cancellation", async () => {
    const r = await runCancelledWakeAndEndingSiblingScenario();
    expect(r.closed).toStrictEqual([]);
    expect(r.lifecycle).toBe("open");
    expect(r.survivingWaits).toStrictEqual(["wait-ending", "wait-sibling"]);
    expect(r.wakes).toHaveLength(1);
    expect(r.routedAfterCancel.queued).toStrictEqual([]);
    expect(r.persistedAfterCancel.some((w) => w.waitId === "wait-ending")).toBe(
      false
    );
  });

  it("does not skip reply #505 on missing-cursor fallback replay", async () => {
    const r = await runMissingCursorOverPageScenario();
    expect(r.wakes).toStrictEqual([
      expect.objectContaining({
        matter: r.matterId,
        source: expect.objectContaining({
          sourceRef: "msg:whatsapp|whatsapp:msg-504",
        }),
        waitId: "wait-505",
      }),
    ]);
  });
});

describe("Matter transcript waits", () => {
  for (const earlier of [false, true]) {
    it(
      earlier
        ? "rechecks at the deadline when requests-only excludes the recording"
        : "wakes the worker with a turn ref when the conversation closes",
      async () => {
        const t = setup();
        const service = t.agentService;
        enableRequestsOnly();
        const matter = "matter_00000000ac48";
        seedOpenMatter(matter);
        onTestFinished(() => rm(MATTER_LOG, { force: true }));
        const after = ahead(0);
        const endAt = ahead(FIVE_MIN);
        const before = ahead(TEN_MIN);
        if (earlier) {
          advance(TEN_MIN);
        }
        const worker = register(service, {
          brief: "Check the repair",
          folder: t.dir,
          matter,
          runtime: "fake",
        });
        await wakeDue(service);
        expect(t.fake.said).toHaveLength(1);
        const channel = voiceChannelOf(t.dir);
        service.channels = [channel];
        const until = ahead(HOUR);
        const name = "set_assignment_wake_conditions";
        const listed = async () => {
          const tools = await listAgentTools(service, worker);
          return tools.find((tool) => tool.name === name)?.description;
        };
        expect(await listed()).toContain('channels: ["voice"]');
        const wait = {
          effectiveAt: after,
          events: [{ after, before, channels: ["voice"] }],
          fallbackReason: "Check the recording for repair terms",
          reason: "Repair conversation",
          until,
          waitId: "repair-talk",
        };
        service.channels = [{ ...channel, block: () => "the lifelog is off" }];
        expect(await listed()).toContain("Voice waits are off");
        expect(await callAgentToolOf(t, worker, name, wait)).toContain(
          "the lifelog is off"
        );
        expect(sortedWaitIdsOf(matter)).toEqual([]);
        service.channels = [channel];
        await callAgentToolOf(t, worker, name, wait);
        expect(sortedWaitIdsOf(matter)).toEqual([wait.waitId]);
        await t.end(worker);
        advance(TEN_MIN + MIN);
        const store = openStore(t.dir);
        onTestFinished(() => store.close());
        const record = (closed: boolean) =>
          apply(
            store,
            Page.parse(
              pageFixture({
                conversations: [
                  conversation("talk", { closed, startAt: after, endAt }),
                  conversation("other", {
                    closed: true,
                    startAt: before,
                    endAt: ahead(0),
                  }),
                ],
                turns: [
                  turnFixture(0, after, null, null, "talk"),
                  turnFixture(1, before, null, null, "other"),
                ],
              })
            )
          );
        const look = async () => {
          const { wakes } = await lookForMatterWaits(clock(), {
            channels: [channel],
            cursorFile: join(t.dir, "waits.json"),
            sources: [],
          });
          return wakes;
        };
        record(false);
        expect(await look()).toEqual([]);
        record(true);
        const wakes = await look();
        const ref = `job-1:0@${after}`;
        expect(wakes.map((w) => w.source)).toEqual([
          { at: endAt, channel: "voice", sourceRef: ref },
        ]);
        expect(await look()).toEqual([]);
        const routed = routeMatterWakes(service, wakes);
        expect(routed.queued).toHaveLength(earlier ? 0 : 1);
        if (earlier) {
          advance(HOUR);
          routeMatterWakes(service, await look());
        } else {
          advance(TEN_MIN);
        }
        await wakeDue(service);
        expect(t.fake.said).toHaveLength(2);
        expect(t.fake.said[1]?.message).toContain(
          earlier ? wait.fallbackReason : ref
        );
      }
    );
  }
});
