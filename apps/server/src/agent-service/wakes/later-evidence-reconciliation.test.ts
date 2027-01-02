import {
  afterEach,
  describe,
  expect,
  it,
  mock,
  onTestFinished,
  setSystemTime,
  spyOn,
} from "bun:test";
import { rmSync } from "node:fs";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import { queuedEvents } from "../../agent-service-reads/turn-event-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { pushIdOf } from "../../core/push-id";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { MESSAGE_RECEIVED } from "../../events/events";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import { readVisibleCards } from "../../host/messaging/chat-draft-visibility";
import * as chatMarks from "../../host/messaging/chat-marks";
import {
  pushNewRequestsForOwner,
  SEEN,
} from "../../host/owner-requests/owner-request-push";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import {
  deliveriesFileOf,
  recordMatterDelivered,
} from "../../memory/matters/matter-delivery";
import {
  isClosedMatterNow,
  isOpenMatter,
} from "../../memory/matters/matter-events";
import { indexFileOf } from "../../memory/matters/matter-index";
import * as matterIndexReads from "../../memory/matters/matter-index-reads";
import {
  readMatterById,
  readMatterByKey,
} from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import * as checks from "../../memory/needs-owner/owner-request-model";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import { screenChunk } from "../../memory/observer/matter-arrival";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import { fakeMessaging } from "../../test-data/messaging-fake";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readAgentTurnContext } from "../assignments/agent-packet";
import {
  endAssignment,
  openAssignment,
  register,
  setAssignmentWakeConditions,
  tellAssignment,
} from "../assignments/assignment-writes";
import { resumedRecordOf } from "../assignments/packet-records";
import { openEntry } from "../main-session/thread-entries";
import {
  submitAgentRequest,
  withdrawClosedMatterRequests,
  withdrawOpenRequests,
  withdrawOrphanedRequests,
} from "../owner-requests/owner-request-asks";
import { queue } from "../store/agent-event-writes";
import { stopAgent } from "../store/agent-session-writes";
import {
  advance,
  ahead,
  matterView,
  ownerRequestFields,
  seeding,
  setup,
  withMatters,
} from "../test-support/test-agent-service";
import { readPeopleOnce } from "./agent-service-polls";
import { pollMatterWakes } from "./arrival-route";
import { endAgentsOnOverMatters } from "./close-over-matter-assignments";
import { wakeDue } from "./wake-due";

// Synthetic D5/D7 end-to-end proofs: later evidence flowing through Attention (`screenChunk`),
// assignment wake (`pollMatterWakes`), worker packet (`readAgentTurnContext`), stale-request
// withdrawal (`endAgentsOnOverMatters`) and notification projection (`pushNewRequestsForOwner`).

const T0 = new Date("2026-12-24T10:00:00.000Z");
const GROUP_CHAT = "dinner-group@g.us";
const CHAIR_CHAT = "chair-chat@s.whatsapp.net";
const HAND_CHAT = "hand-chat@s.whatsapp.net";

const cleanFiles = (): void => {
  for (const f of [
    CORRECTIONS,
    MATTER_LOG,
    indexFileOf(MATTER_LOG),
    deliveriesFileOf(MATTER_LOG),
    OWNER_REQUESTS,
    SEEN,
  ]) {
    rmSync(f, { force: true });
  }
};

afterEach(() => {
  mock.restore();
  setSystemTime();
  cleanFiles();
});

const restoreSettings = () => {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  return before;
};

const requireAssignment = (
  db: ReturnType<typeof setup>["agentService"]["db"],
  id: string
): AssignmentRow => {
  const row = assignmentOf(db, id);
  if (row === null) {
    throw new Error(`missing assignment ${id}`);
  }
  return row;
};

const matterSeed = (
  id: string,
  ref: string,
  goal: string,
  title: string,
  extra: Partial<MatterSeed> = {}
): MatterSeed => ({
  at: T0.toISOString(),
  goal,
  id,
  matterKey: id,
  people: ["person:test-kai"],
  primary: { at: T0.toISOString(), ref },
  steps: [{ kind: "to_do", ref }],
  title,
  ...extra,
});

const cardDraft = (
  matterId: string,
  to: string,
  text: string
): Parameters<typeof submitAgentRequest>[2] => ({
  ...ownerRequestFields("send"),
  context: "Synthetic dinner coordination draft.",
  deadline: new Date(clock().getTime() + DAY).toISOString(),
  draft: { channel: "whatsapp", styleDigest: "none", text, to },
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "wait", label: "Wait" },
  ],
  question: `Send this to ${to}?`,
  subject: matterId,
  title: `Reply to ${to}`,
});

const screenItem = (
  at: string,
  chat: string,
  ref: string,
  quote: string,
  channel = "whatsapp",
  sender = "Kai"
) => ({
  at,
  channel,
  chat,
  people: ["person:test-kai"],
  ref,
  sender: "person:test-kai",
  text: `${at.slice(11, 16)} ${sender}: ${quote}`,
});

const screenWith = (
  item: ReturnType<typeof screenItem>,
  actions: Record<string, unknown>[]
) =>
  screenChunk([item], MATTER_LOG, (r) => r, {
    now: clock(),
    observerAsk: () => Promise.resolve({ actions }),
  });

const openPushFor = (id: string): checks.OpenRequestForOwner => ({
  about: [],
  asker: "agent_service",
  at: T0.toISOString(),
  cardVersion: "v1",
  clips: [],
  confirm: [],
  contactsCard: null,
  context: "Synthetic",
  deadline: new Date(clock().getTime() + DAY).toISOString(),
  draft: null,
  goal: null,
  group: "agent question",
  isWaitingOnOwner: true,
  kind: "agent question",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [],
  pushId: pushIdOf(id),
  question: "Synthetic question?",
  ref: id,
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: "Synthetic card",
});

describe("later evidence reconciliation across Attention, wake, withdrawal and push", () => {
  it("partial answer wakes both overlapping reply and substantive matters without cross-matter suppression or waking unrelated unleased work", async () => {
    cleanFiles();
    const before = restoreSettings();
    const s = setup();
    setSystemTime(T0);

    const whatsapp = fakeMessaging([
      { chat: GROUP_CHAT, isGroup: true, members: ["kai", "sam"] },
    ]);
    whatsapp.add(GROUP_CHAT, { at: T0.toISOString(), id: "whatsapp:m1" });
    spyOn(chatMarks, "messagingNow").mockImplementation((src) =>
      src === "whatsapp" ? whatsapp.reads : undefined
    );

    const [dinnerId, replyId, unleasedId] = [
      "matter_00000000d501",
      "matter_00000000d502",
      "matter_00000000d503",
    ];
    const seeded = seedMatterEvents([
      matterSeed(
        dinnerId,
        "msg:whatsapp|whatsapp:m1",
        "Dinner guests and high chair are arranged",
        "Dinner plans",
        {
          delivery: "offer",
          evidence: "strong",
          impact: "medium",
          matterKey: "dinner:group",
          origin: "ask",
          primary: {
            at: T0.toISOString(),
            channel: "whatsapp",
            quote: "How many guests for dinner?",
            ref: "msg:whatsapp|whatsapp:m1",
          },
        }
      ),
      matterSeed(
        replyId,
        "msg:whatsapp|whatsapp:m1",
        "Owner answered the dinner group",
        "Reply to dinner group",
        {
          delivery: "private",
          evidence: "strong",
          impact: "low",
          matterKey: `reply:${GROUP_CHAT}`,
          origin: "inferred",
          primary: {
            at: T0.toISOString(),
            by: "person:test-kai",
            channel: "whatsapp",
            quote: "How many guests for dinner?",
            ref: "msg:whatsapp|whatsapp:m1",
          },
        }
      ),
      matterSeed(
        unleasedId,
        "msg:whatsapp|whatsapp:m0",
        "Unleased task stays untouched",
        "Unrelated work",
        {
          delivery: "offer",
          evidence: "strong",
          impact: "medium",
          matterKey: "other:unleased",
          origin: "inferred",
        }
      ),
    ]);
    recordMatterDelivered(seeded, T0.toISOString());

    const worker = register(s.agentService, {
      brief: "Dinner worker",
      folder: s.dir,
      runtime: "fake",
    });
    const dinnerAsg = openAssignment(s.agentService, worker, {
      matter: dinnerId,
      openedBy: "owner",
    });
    const replyAsg = openAssignment(s.agentService, worker, {
      matter: replyId,
      openedBy: "agent_service",
    });

    advance(MIN);
    setSettings({
      agentService: {
        ...before.agentService,
        requestedWorkSince: clock().toISOString(),
      },
      messaging: { ...before.messaging, agentReplies: true },
    });
    advance(MIN);
    for (const [asgId, matterId] of [
      [dinnerAsg, dinnerId],
      [replyAsg, replyId],
    ] as const) {
      const nowIso = clock().toISOString();
      seeding(s.agentService.db).run(
        "insert into turn (agent_id, assignment_id, matter_id, cause, started_at, begun_at, heard_at, ended_at, outcome) values (?, ?, ?, 'answer', ?, ?, ?, ?, 'waited')",
        [worker, asgId, matterId, nowIso, nowIso, nowIso, nowIso]
      );
      await setAssignmentWakeConditions(
        s.agentService,
        requireAssignment(s.agentService.db, asgId),
        {
          events: [],
          reason: "Wait for dinner group updates",
          until: ahead(DAY),
        }
      );
    }

    advance(5 * MIN);
    const atM2 = clock().toISOString();
    const m2Quote = "Organizer confirmed 4 guests, still checking high chair";
    const m2Ref = {
      at: atM2,
      channel: "whatsapp",
      quote: m2Quote,
      ref: "msg:whatsapp|whatsapp:m2",
    };
    queue(s.agentService.db, MESSAGE_RECEIVED, [
      { assignment: dinnerAsg, eventId: "whatsapp:m2", payload: { at: atM2 } },
    ]);
    await screenWith(screenItem(atM2, GROUP_CHAT, m2Ref.ref, m2Quote), [
      {
        action: "revise",
        id: dinnerId,
        materialChange: "condition_changed",
        nextStep: { kind: "do", text: "Check if high chair is needed" },
        sources: [m2Ref],
      },
      {
        action: "revise",
        id: replyId,
        nextStep: { kind: "do", text: "Revise draft for high chair" },
        sources: [m2Ref],
      },
    ]);

    await pollMatterWakes(s.agentService, readPeopleOnce(), {
      units: [],
      wakes: [],
    });
    expect(
      queuedEvents(s.agentService.db, replyAsg).map((e) => [e.name, e.event_id])
    ).toEqual([[MATTER_WOKE, `${replyId}:news:whatsapp:m2`]]);
    expect(
      queuedEvents(s.agentService.db, dinnerAsg).map((e) => e.name)
    ).toEqual([MESSAGE_RECEIVED]);
    expect(
      activeAssignmentOfMatter(s.agentService.db, unleasedId)
    ).toBeUndefined();

    // Active non-reply requested matter with an explicit wait also wakes on later Attention evidence.
    advance(5 * MIN);
    const atM3 = clock().toISOString();
    const m3Quote = "High chair is available too, confirm arrival time";
    const m3Ref = {
      at: atM3,
      channel: "whatsapp",
      quote: m3Quote,
      ref: "msg:whatsapp|whatsapp:m3",
    };
    await screenWith(screenItem(atM3, GROUP_CHAT, m3Ref.ref, m3Quote), [
      {
        action: "revise",
        id: dinnerId,
        materialChange: "condition_changed",
        nextStep: { kind: "do", text: "Confirm arrival time" },
        sources: [m3Ref],
      },
    ]);
    await pollMatterWakes(s.agentService, readPeopleOnce(), {
      units: [],
      wakes: [],
    });
    expect(
      queuedEvents(s.agentService.db, dinnerAsg).map((e) => [
        e.name,
        e.event_id,
      ])
    ).toContainEqual([MATTER_WOKE, `${dinnerId}:news:whatsapp:m3`]);
  });

  it("cross-matter shared event wakes an unleased overlapping reply matter without duplicating work while leased or after closing", async () => {
    cleanFiles();
    const before = restoreSettings();
    const s = setup();
    setSystemTime(T0);

    const whatsapp = fakeMessaging([
      { chat: GROUP_CHAT, isGroup: true, members: ["kai", "sam"] },
    ]);
    whatsapp.add(GROUP_CHAT, { at: T0.toISOString(), id: "whatsapp:m1" });
    spyOn(chatMarks, "messagingNow").mockImplementation((src) =>
      src === "whatsapp" ? whatsapp.reads : undefined
    );

    const [dinnerId, replyId, closedMatterId] = [
      "matter_00000000d504",
      "matter_00000000d505",
      "matter_00000000d506",
    ];
    const seeded = seedMatterEvents([
      matterSeed(
        dinnerId,
        "msg:whatsapp|whatsapp:m1",
        "Dinner guests arranged",
        "Dinner plans",
        {
          delivery: "offer",
          evidence: "strong",
          impact: "medium",
          matterKey: "dinner:group:unleased",
          origin: "ask",
          primary: {
            at: T0.toISOString(),
            channel: "whatsapp",
            quote: "How many guests?",
            ref: "msg:whatsapp|whatsapp:m1",
          },
        }
      ),
      matterSeed(
        replyId,
        "msg:whatsapp|whatsapp:m1",
        "Owner answered the dinner group",
        "Reply to dinner group",
        {
          delivery: "private",
          evidence: "strong",
          impact: "low",
          matterKey: `reply:${GROUP_CHAT}`,
          origin: "inferred",
          primary: {
            at: T0.toISOString(),
            by: "person:test-kai",
            channel: "whatsapp",
            quote: "How many guests?",
            ref: "msg:whatsapp|whatsapp:m1",
          },
        }
      ),
      matterSeed(
        closedMatterId,
        "msg:whatsapp|whatsapp:m1",
        "Prior matter already heard m2",
        "Prior matter",
        {
          delivery: "offer",
          evidence: "strong",
          impact: "medium",
          matterKey: "dinner:prior-heard",
          origin: "ask",
          primary: {
            at: T0.toISOString(),
            channel: "whatsapp",
            quote: "Prior thread",
            ref: "msg:whatsapp|whatsapp:m1",
          },
        }
      ),
    ]);
    recordMatterDelivered(seeded, T0.toISOString());

    const worker = register(s.agentService, {
      brief: "Dinner worker",
      folder: s.dir,
      runtime: "fake",
    });
    const dinnerAsg = openAssignment(s.agentService, worker, {
      matter: dinnerId,
      openedBy: "owner",
    });
    const priorClosedAsg = openAssignment(s.agentService, worker, {
      matter: closedMatterId,
      openedBy: "owner",
    });

    advance(MIN);
    setSettings({
      agentService: {
        ...before.agentService,
        requestedWorkSince: clock().toISOString(),
      },
      messaging: { ...before.messaging, agentReplies: true },
    });
    advance(MIN);
    const nowIso = clock().toISOString();
    seeding(s.agentService.db).run(
      "insert into turn (agent_id, assignment_id, matter_id, cause, started_at, begun_at, heard_at, ended_at, outcome) values (?, ?, ?, 'answer', ?, ?, ?, ?, 'waited')",
      [worker, dinnerAsg, dinnerId, nowIso, nowIso, nowIso, nowIso]
    );
    await setAssignmentWakeConditions(
      s.agentService,
      requireAssignment(s.agentService.db, dinnerAsg),
      {
        events: [],
        reason: "Wait for dinner updates",
        until: ahead(DAY),
      }
    );

    advance(5 * MIN);
    const atM2 = clock().toISOString();
    const m2Quote = "We are 4 guests now";
    const m2Ref = {
      at: atM2,
      channel: "whatsapp",
      quote: m2Quote,
      ref: "msg:whatsapp|whatsapp:m2",
    };
    // Both leased dinnerAsg and an already-closed assignment on closedMatterId heard whatsapp:m2.
    queue(s.agentService.db, MESSAGE_RECEIVED, [
      { assignment: dinnerAsg, eventId: "whatsapp:m2", payload: { at: atM2 } },
      {
        assignment: priorClosedAsg,
        eventId: "whatsapp:m2",
        payload: { at: atM2 },
      },
    ]);
    await endAssignment(
      s.agentService,
      requireAssignment(s.agentService.db, priorClosedAsg),
      "done"
    );

    await screenWith(screenItem(atM2, GROUP_CHAT, m2Ref.ref, m2Quote), [
      {
        action: "revise",
        id: dinnerId,
        materialChange: "condition_changed",
        nextStep: { kind: "do", text: "Update reservation" },
        sources: [m2Ref],
      },
      {
        action: "revise",
        id: replyId,
        nextStep: { kind: "do", text: "Draft reply for 4 guests" },
        sources: [m2Ref],
      },
      {
        action: "revise",
        id: closedMatterId,
        materialChange: "condition_changed",
        nextStep: { kind: "do", text: "Already heard m2" },
        sources: [m2Ref],
      },
    ]);

    // Unleased replyId must NOT be suppressed by dinnerAsg's whatsapp:m2.
    await pollMatterWakes(s.agentService, readPeopleOnce(), {
      units: [],
      wakes: [],
    });
    const claimedReply = activeAssignmentOfMatter(s.agentService.db, replyId);
    expect(claimedReply).toBeDefined();
    expect(
      queuedEvents(s.agentService.db, claimedReply?.id ?? "").map((e) => [
        e.name,
        e.event_id,
      ])
    ).toEqual([[MATTER_WOKE, `${replyId}:news:whatsapp:m2`]]);
    expect(
      queuedEvents(s.agentService.db, dinnerAsg).map((e) => e.name)
    ).toEqual([MESSAGE_RECEIVED]);
    expect(
      activeAssignmentOfMatter(s.agentService.db, closedMatterId)
    ).toBeUndefined();

    // Re-polling while leased, and again after replyId's assignment closes with delivery mark wiped, never duplicates work.
    await pollMatterWakes(s.agentService, readPeopleOnce(), {
      units: [],
      wakes: [],
    });
    expect(
      queuedEvents(s.agentService.db, claimedReply?.id ?? "")
    ).toHaveLength(1);
    await endAssignment(
      s.agentService,
      requireAssignment(s.agentService.db, claimedReply?.id ?? ""),
      "done"
    );
    rmSync(deliveriesFileOf(MATTER_LOG), { force: true });
    await pollMatterWakes(s.agentService, readPeopleOnce(), {
      units: [],
      wakes: [],
    });
    const replyAssignments = s.agentService.db
      .query<{ id: string }, [string]>(
        "select id from assignment where matter_id = ?"
      )
      .all(replyId);
    expect(replyAssignments).toHaveLength(1);
  });

  it("full answer withdraws in-period stale cards (even after compute ended), clears phone pushes and blocks stale taps while preserving surviving, closing, hand-edited, revised and pre-period suspended work", async () => {
    cleanFiles();
    const before = restoreSettings();
    const s = setup();
    setSystemTime(T0);

    const chats: Record<string, string> = {
      "Chair chat": CHAIR_CHAT,
      "Closing chat": "closing@g.us",
      "Dinner group": GROUP_CHAT,
      "Finished chat": "finished@g.us",
      "Hand chat": HAND_CHAT,
      "Pre-finished chat": "prefinished@g.us",
      "Pre-period chat": "preperiod@g.us",
      "Revised chat": "revised@g.us",
      "Suspended chat": "suspended@g.us",
    };
    spyOn(draftAsk, "resolveDraft").mockImplementation((d) =>
      Promise.resolve({ ...d, chat: chats[d.to], files: undefined })
    );

    const preSpecs = [
      [
        "matter_00000000d516",
        "msg:whatsapp|p1",
        "Pre-period closed",
        "Pre-period chat",
        "Pre-period draft",
      ],
      [
        "matter_00000000d517",
        "msg:whatsapp|p2",
        "Pre-period suspended",
        "Suspended chat",
        "Suspended draft",
      ],
      [
        "matter_00000000d518",
        "msg:whatsapp|p3",
        "Pre-period finished",
        "Pre-finished chat",
        "Pre-finished draft",
      ],
    ] as const;
    const inPeriodSpecs = [
      [
        "matter_00000000d511",
        "msg:whatsapp|r1",
        "Guest count",
        "Dinner group",
        "4 guests coming",
      ],
      [
        "matter_00000000d512",
        "msg:whatsapp|f1",
        "Finished worker",
        "Finished chat",
        "Finished draft",
      ],
      [
        "matter_00000000d513",
        "msg:whatsapp|s1",
        "High chair",
        "Chair chat",
        "Need high chair?",
      ],
      [
        "matter_00000000d514",
        "msg:whatsapp|c1",
        "Unconfirmed closing",
        "Closing chat",
        "Following up",
      ],
      [
        "matter_00000000d515",
        "msg:whatsapp|h1",
        "Hand edited",
        "Hand chat",
        "Initial text",
      ],
      [
        "matter_00000000d519",
        "msg:whatsapp|v1",
        "Owner revised",
        "Revised chat",
        "Initial revised text",
      ],
    ] as const;
    const [prePeriodId, suspendedId, preFinishedId] = [
      preSpecs[0][0],
      preSpecs[1][0],
      preSpecs[2][0],
    ];
    const [
      resolvedId,
      finishedId,
      survivingId,
      closingId,
      handEditedId,
      revisedId,
    ] = [
      inPeriodSpecs[0][0],
      inPeriodSpecs[1][0],
      inPeriodSpecs[2][0],
      inPeriodSpecs[3][0],
      inPeriodSpecs[4][0],
      inPeriodSpecs[5][0],
    ];

    const allSpecs = [...preSpecs, ...inPeriodSpecs];
    seedMatterEvents(
      allSpecs.map(([id, ref, title]) => matterSeed(id, ref, title, title))
    );
    const views = allSpecs.map(([id, ref]) => matterView(id, [ref]));
    const worker = register(s.agentService, {
      brief: "Test worker",
      folder: s.dir,
      runtime: "fake",
    });

    const cards = new Map<string, { asgId: string; cardId: string }>();
    const openAndAsk = async (
      spec: readonly [string, string, string, string, string]
    ) => {
      const [id, _ref, _title, to, text] = spec;
      const asgId = openAssignment(s.agentService, worker, {
        matter: id,
        openedBy: "owner",
      });
      const asked = await withMatters(views, () =>
        submitAgentRequest(
          s.agentService,
          requireAssignment(s.agentService.db, asgId),
          cardDraft(id, to, text)
        )
      );
      recordDelivered(asked.id, { verdict: "deliver" });
      cards.set(id, { asgId, cardId: asked.id });
    };
    const cardOf = (id: string) => {
      const entry = cards.get(id);
      if (entry === undefined) {
        throw new Error(`missing card for ${id}`);
      }
      return entry;
    };

    // Pre-period work opened and asked before `requestedWorkSince`.
    for (const spec of preSpecs) {
      await openAndAsk(spec);
    }
    await endAssignment(
      s.agentService,
      requireAssignment(s.agentService.db, cardOf(preFinishedId).asgId),
      "done before requests-only"
    );
    advance(MIN);
    appendMatterEvent({
      at: clock().toISOString(),
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: prePeriodId,
      refs: [],
    });

    // Enable requests-only mode.
    advance(MIN);
    setSettings({
      agentService: {
        ...before.agentService,
        requestedWorkSince: clock().toISOString(),
      },
    });
    advance(MIN);

    // In-period requested work opened and asked at/after `requestedWorkSince`.
    for (const spec of inPeriodSpecs) {
      await openAndAsk(spec);
    }
    // Durable Matter card survives worker compute ending while its Matter is open.
    await endAssignment(
      s.agentService,
      requireAssignment(s.agentService.db, cardOf(finishedId).asgId),
      "done for now"
    );
    expect(
      agentQuestionsNow().find((d) => d.id === cardOf(finishedId).cardId)?.state
    ).toBe("open");

    await editDraftByHand(cardOf(handEditedId).cardId, {
      bubbles: [{ i: 0, text: "Owner exact words" }],
    });
    await askRevision(cardOf(revisedId).cardId, "Mention the parking spot");

    const pushSpy = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(
      true
    );
    let liveOpen = [
      resolvedId,
      finishedId,
      survivingId,
      closingId,
      prePeriodId,
      suspendedId,
      preFinishedId,
      revisedId,
    ].map((id) => openPushFor(cardOf(id).cardId));
    spyOn(checks, "readRequestsForOwner").mockImplementation(() =>
      Promise.resolve(liveOpen)
    );
    await pushNewRequestsForOwner();
    pushSpy.mockClear();

    advance(5 * MIN);
    const atDone = clock().toISOString();
    const doneQuote = "All confirmed: 4 guests booked and sorted";
    const doneRef = {
      at: atDone,
      channel: "whatsapp",
      quote: doneQuote,
      ref: "msg:whatsapp|done-all",
    };
    await screenWith(screenItem(atDone, GROUP_CHAT, doneRef.ref, doneQuote), [
      { action: "close", ending: "done", id: resolvedId, refs: [doneRef] },
      { action: "close", ending: "done", id: finishedId, refs: [doneRef] },
      { action: "close", ending: "done", id: handEditedId, refs: [doneRef] },
      { action: "close", ending: "done", id: revisedId, refs: [doneRef] },
      { action: "close", ending: "done", id: suspendedId, refs: [doneRef] },
      { action: "close", ending: "done", id: preFinishedId, refs: [doneRef] },
      { action: "closing", id: closingId, refs: [doneRef] },
    ]);

    await endAgentsOnOverMatters(s.agentService);
    const byId = new Map(agentQuestionsNow().map((d) => [d.id, d]));
    expect(byId.get(cardOf(resolvedId).cardId)?.state).toBe("withdrawn");
    expect(byId.get(cardOf(resolvedId).cardId)?.withdrawn?.why).toBe(
      "its matter is done"
    );
    expect(byId.get(cardOf(finishedId).cardId)?.state).toBe("withdrawn");
    expect(byId.get(cardOf(finishedId).cardId)?.withdrawn?.why).toBe(
      "its matter is done"
    );
    expect(byId.get(cardOf(survivingId).cardId)?.state).toBe("open");
    expect(byId.get(cardOf(closingId).cardId)?.state).toBe("open");
    expect(byId.get(cardOf(handEditedId).cardId)?.state).toBe("open");
    expect(byId.get(cardOf(revisedId).cardId)?.state).toBe("open");
    // Pre-period suspended open assignment, pre-period finished card, and pre-period closed card all stay intact.
    expect(
      assignmentOf(s.agentService.db, cardOf(suspendedId).asgId)?.closed_at
    ).toBeNull();
    expect(byId.get(cardOf(suspendedId).cardId)?.state).toBe("open");
    expect(byId.get(cardOf(preFinishedId).cardId)?.state).toBe("open");
    expect(byId.get(cardOf(prePeriodId).cardId)?.state).toBe("open");

    // `isDurableMatterCard` also preserves pre-period suspended cards, hand edits and owner revisions on orphan/stop reconciliation.
    expect(await withdrawOrphanedRequests(s.agentService.db)).toStrictEqual([]);
    await withdrawOpenRequests(
      s.agentService.db,
      { agent_id: worker },
      "he stopped its agent"
    );
    for (const keptId of [
      survivingId,
      closingId,
      handEditedId,
      revisedId,
      suspendedId,
      preFinishedId,
      prePeriodId,
    ]) {
      expect(
        agentQuestionsNow().find((d) => d.id === cardOf(keptId).cardId)?.state
      ).toBe("open");
    }

    const visibleChats = readVisibleCards(
      agentQuestionsNow(),
      clock(),
      NO_DELETIONS.refs
    ).cards;
    expect(visibleChats.has(`chat:whatsapp|${GROUP_CHAT}`)).toBe(false);
    expect(visibleChats.has("chat:whatsapp|finished@g.us")).toBe(false);
    expect(visibleChats.has(`chat:whatsapp|${CHAIR_CHAT}`)).toBe(true);

    let sends = 0;
    await expect(
      answerSubmittedRequest(cardOf(resolvedId).cardId, ["send"], undefined, {
        deliver: () => {
          sends += 1;
          return Promise.resolve(["$sent"]);
        },
        via: "connector",
      })
    ).rejects.toThrow("withdrawn");
    expect(sends).toBe(0);

    liveOpen = [
      survivingId,
      closingId,
      prePeriodId,
      suspendedId,
      preFinishedId,
      revisedId,
    ].map((id) => openPushFor(cardOf(id).cardId));
    await pushNewRequestsForOwner();
    expect(pushSpy.mock.calls).toEqual([
      [
        {
          kind: "requestsForOwner.removed",
          removed: [
            pushIdOf(cardOf(resolvedId).cardId),
            pushIdOf(cardOf(finishedId).cardId),
          ],
        },
      ],
    ]);
  });

  it("missing or unavailable matter reads never withdraw delivered cards in withdrawClosedMatterRequests, withdrawOpenRequests or withdrawOrphanedRequests", async () => {
    cleanFiles();
    const s = setup();
    setSystemTime(T0);

    spyOn(draftAsk, "resolveDraft").mockImplementation((d) =>
      Promise.resolve({ ...d, chat: `${d.to}@g.us`, files: undefined })
    );
    const closedId = "matter_00000000d541";
    const staleId = "matter_00000000d542";
    seedMatterEvents([
      matterSeed(closedId, "msg:whatsapp|m41", "Closed matter", "Closed"),
      matterSeed(staleId, "msg:whatsapp|m42", "Stale snapshot", "Stale"),
    ]);
    const views = [
      matterView(closedId, ["msg:whatsapp|m41"]),
      matterView(staleId, ["msg:whatsapp|m42"]),
    ];
    const worker = register(s.agentService, {
      brief: "Test worker",
      folder: s.dir,
      runtime: "fake",
    });
    const closedAsg = openAssignment(s.agentService, worker, {
      matter: closedId,
      openedBy: "owner",
    });
    const staleAsg = openAssignment(s.agentService, worker, {
      matter: staleId,
      openedBy: "owner",
    });
    const closedCard = await withMatters(views, () =>
      submitAgentRequest(
        s.agentService,
        requireAssignment(s.agentService.db, closedAsg),
        cardDraft(closedId, "closed-chat", "Closed draft")
      )
    );
    const staleCard = await withMatters(views, () =>
      submitAgentRequest(
        s.agentService,
        requireAssignment(s.agentService.db, staleAsg),
        cardDraft(staleId, "stale-chat", "Stale snapshot draft")
      )
    );
    recordDelivered(closedCard.id, { verdict: "deliver" });
    recordDelivered(staleCard.id, { verdict: "deliver" });
    advance(MIN);
    appendMatterEvent({
      at: clock().toISOString(),
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: closedId,
      refs: [],
    });

    // Unavailable log (`null`) fails safe and withdraws nothing, even when an earlier candidate was closed.
    const realRead = matterIndexReads.readMatterById;
    const readSpy = spyOn(
      matterIndexReads,
      "readMatterById"
    ).mockImplementation((id, ...rest) =>
      id === staleId ? null : realRead(id, ...rest)
    );
    expect(await withdrawClosedMatterRequests(s.agentService.db)).toEqual([]);
    expect(agentQuestionsNow().find((d) => d.id === closedCard.id)?.state).toBe(
      "open"
    );
    expect(agentQuestionsNow().find((d) => d.id === staleCard.id)?.state).toBe(
      "open"
    );

    // Stale snapshot (`undefined`) or unresolved merged record (`mergedInto`) is not affirmative closure across withdrawal paths.
    readSpy.mockImplementation((id, ...rest) =>
      id === staleId ? undefined : realRead(id, ...rest)
    );
    await endAssignment(
      s.agentService,
      requireAssignment(s.agentService.db, staleAsg),
      "finished while snapshot lagged"
    );
    expect(agentQuestionsNow().find((d) => d.id === staleCard.id)?.state).toBe(
      "open"
    );
    expect(await withdrawOrphanedRequests(s.agentService.db)).toEqual([]);
    expect(agentQuestionsNow().find((d) => d.id === staleCard.id)?.state).toBe(
      "open"
    );
    const closedSnap = realRead(closedId);
    if (!closedSnap) {
      throw new Error("expected closed matter");
    }
    readSpy.mockImplementation((id, ...rest) =>
      id === staleId
        ? { ...closedSnap, id: staleId, mergedInto: closedId }
        : realRead(id, ...rest)
    );
    expect(await withdrawOrphanedRequests(s.agentService.db)).toEqual([]);
    expect(await withdrawClosedMatterRequests(s.agentService.db)).toEqual([
      closedCard.id,
    ]);
    expect(agentQuestionsNow().find((d) => d.id === closedCard.id)?.state).toBe(
      "withdrawn"
    );
    expect(agentQuestionsNow().find((d) => d.id === staleCard.id)?.state).toBe(
      "open"
    );
  });

  it("fresh and resumed worker packets require explicit full power for hand edits, redraft steering and pending revision, redacting on reads and undefined power", async () => {
    cleanFiles();
    const s = setup();
    setSystemTime(T0);

    const chats: Record<string, string> = {
      "Dinner group": GROUP_CHAT,
      "Hand chat": HAND_CHAT,
    };
    spyOn(draftAsk, "resolveDraft").mockImplementation((d) =>
      Promise.resolve({ ...d, chat: chats[d.to], files: undefined })
    );
    const matterId = "matter_00000000d521";
    seedMatterEvents([
      matterSeed(
        matterId,
        "msg:whatsapp|s21",
        "Dinner reply sent",
        "Dinner reply"
      ),
    ]);
    const view = matterView(matterId, ["msg:whatsapp|s21"]);
    const worker = register(s.agentService, {
      brief: "Test worker",
      folder: s.dir,
      runtime: "fake",
    });
    const asgId = openAssignment(s.agentService, worker, {
      matter: matterId,
      openedBy: "owner",
    });
    const row = requireAssignment(s.agentService.db, asgId);
    const { id: revisedCardId } = await withMatters([view], () =>
      submitAgentRequest(
        s.agentService,
        row,
        cardDraft(matterId, "Dinner group", "4 guests coming")
      )
    );
    const { id: handCardId } = await withMatters([view], () =>
      submitAgentRequest(
        s.agentService,
        row,
        cardDraft(matterId, "Hand chat", "Initial agent wording")
      )
    );
    await askRevision(revisedCardId, "Add a high chair for the baby");
    await editDraftByHand(handCardId, {
      bubbles: [{ i: 0, text: "Owner private hand-edited words" }],
    });
    const entry = openEntry(s.agentService.db, {
      key: "steer-entry",
      words: "Keep it brief and friendly",
    });
    tellAssignment(s.agentService, asgId, "Keep it brief and friendly", {
      entry,
      kind: "redraft",
      ref: `tell:e:${entry}`,
    });

    const freshOf = (power?: "full" | "reads") =>
      withMatters([view], () =>
        readAgentTurnContext(
          s.agentService,
          row,
          true,
          undefined,
          [],
          true,
          power
        )
      );
    const resumedOf = (power?: "full" | "reads") =>
      withMatters([view], () =>
        resumedRecordOf(s.agentService, {
          isOwn: false,
          power,
          s: row,
          session: "resumed-session",
          turn: 99,
        })
      );

    for (const packet of [
      await freshOf("full"),
      (await resumedOf("full")) ?? "",
    ]) {
      expect(packet).toContain("4 guests coming");
      expect(packet).toContain("Add a high chair for the baby");
      expect(packet).toContain("Owner private hand-edited words");
      expect(packet).toContain("Keep it brief and friendly");
    }

    for (const power of ["reads", undefined] as const) {
      for (const packet of [
        await freshOf(power),
        (await resumedOf(power)) ?? "",
      ]) {
        expect(packet).toContain("4 guests coming");
        expect(packet).not.toContain("Add a high chair for the baby");
        expect(packet).not.toContain("Owner private hand-edited words");
        expect(packet).not.toContain("Keep it brief and friendly");
      }
    }
  });

  const checkReceipt = async (
    screenReceipt: (args: {
      receiptAction: Record<string, unknown>;
      receiptItem: ReturnType<typeof screenItem>;
      receiptRef: { at: string; channel: string; quote: string; ref: string };
      reopen: Record<string, unknown>;
    }) => Promise<unknown>
  ) => {
    cleanFiles();
    const s = setup();
    setSystemTime(T0);

    const matterId = "matter_00000000d531";
    const [opened] = seedMatterEvents([
      matterSeed(
        matterId,
        "msg:gmail|quote-1",
        "Book the synthetic ticket",
        "Synthetic ticket",
        {
          delivery: "offer",
          evidence: "strong",
          impact: "high",
          origin: "ask",
          primary: {
            at: T0.toISOString(),
            channel: "gmail",
            quote: "Ticket quote ready",
            ref: "msg:gmail|quote-1",
          },
        }
      ),
    ]);
    if (opened) {
      recordMatterDelivered([opened], T0.toISOString());
    }
    const view = matterView(matterId, ["msg:gmail|quote-1"]);
    const worker = register(s.agentService, {
      brief: "Purchase worker",
      folder: s.dir,
      runtime: "fake",
    });
    const asgId = openAssignment(s.agentService, worker, {
      matter: matterId,
      openedBy: "owner",
    });
    const { id: challengeId } = await withMatters([view], () =>
      submitAgentRequest(
        s.agentService,
        requireAssignment(s.agentService.db, asgId),
        {
          ...ownerRequestFields("approve"),
          context: "Approve ticket purchase.",
          deadline: new Date(clock().getTime() + HOUR).toISOString(),
          options: [
            { id: "approve", label: "Approve purchase" },
            { id: "cancel", label: "Cancel" },
          ],
          question: "Approve this purchase?",
          subject: matterId,
          title: "Approve purchase",
        }
      )
    );
    recordDelivered(challengeId, { verdict: "deliver" });

    advance(MIN);
    stopAgent(s.agentService.db, worker, clock().toISOString());
    queue(s.agentService.db, MESSAGE_RECEIVED, [
      {
        assignment: asgId,
        eventId: "gmail:queued-before-drop",
        payload: { at: clock().toISOString() },
      },
    ]);
    recordMatterControl(matterId, { kind: "dismiss" });

    await endAgentsOnOverMatters(s.agentService);
    await wakeDue(s.agentService);
    expect(s.fake.said).toHaveLength(0);
    const afterDrop = agentQuestionsNow().find((d) => d.id === challengeId);
    expect(afterDrop?.state).toBe("withdrawn");
    expect(afterDrop?.withdrawn?.why).toBe("its matter was dropped");

    advance(10 * MIN);
    const receiptAt = clock().toISOString();
    const receiptQuote = "Receipt: 240 EUR charged for ticket booking";
    const receiptRef = {
      at: receiptAt,
      channel: "gmail",
      quote: receiptQuote,
      ref: "msg:gmail|receipt-1",
    };
    const receiptItem = screenItem(
      receiptAt,
      "receipts@airline.example",
      receiptRef.ref,
      receiptQuote,
      "gmail",
      "Airline"
    );
    const receiptAction = {
      action: "open",
      delivery: "offer",
      evidence: "strong",
      followedFor: "money",
      goal: "Owner knows 240 EUR was charged after dropping the booking",
      impact: "high",
      matterKey: "receipt:airline-240-eur",
      nextStep: {
        kind: "do",
        text: "Share the unexpected 240 EUR receipt with owner",
      },
      people: ["person:test-kai"],
      primary: receiptRef.ref,
      sources: [receiptRef],
      steps: [{ kind: "to_do", ref: receiptRef.ref }],
      title: "Unexpected 240 EUR ticket receipt",
    };
    const reopen = {
      action: "reopen",
      id: matterId,
      materialChange: "condition_changed",
      refs: [receiptRef],
      watch: {
        expects: "Owner reviews the unexpected charge",
        triggers: [{ chat: "receipts@airline.example" }],
      },
    };
    await screenReceipt({ receiptAction, receiptItem, receiptRef, reopen });

    expect(isClosedMatterNow(readMatterById(matterId))).toBe(true);
    const receiptMatter = readMatterByKey("msg:gmail|receipt-1");
    expect(receiptMatter && isOpenMatter(receiptMatter)).toBe(true);
    expect(receiptMatter).toMatchObject({
      followedFor: "money",
      matterKey: "receipt:airline-240-eur",
    });
    await pollMatterWakes(s.agentService, readPeopleOnce(), {
      units: [],
      wakes: [],
    });
    await wakeDue(s.agentService);
    expect(s.fake.said).toHaveLength(0);
    return agentQuestionsNow().find((d) => d.id === challengeId)?.state;
  };
  it("stop + drop withdraws obsolete challenge and respects Stop when a later receipt arrives for a factual update", async () => {
    const state = await checkReceipt(({ receiptAction, receiptItem, reopen }) =>
      screenWith(receiptItem, [reopen, receiptAction])
    );
    expect(state).toBe("withdrawn");
  });
  it("a corrected receipt after a malformed reopen leaves the stopped booking closed", async () => {
    let calls = 0;
    let retryPayload: unknown;
    const state = await checkReceipt(
      async ({ receiptAction, receiptItem, receiptRef, reopen }) => {
        await screenChunk([receiptItem], MATTER_LOG, (r) => r, {
          now: clock(),
          observerAsk: (payload) => {
            calls++;
            if (calls === 1) {
              // A live evaluation supplied both refs and sources on a reopen.
              return Promise.resolve({
                actions: [{ ...reopen, sources: [receiptRef] }],
              });
            }
            retryPayload = payload;
            return Promise.resolve({
              actions: [{ ...receiptAction, part: "p1" }],
            });
          },
        });
      }
    );
    const refused: unknown =
      typeof retryPayload === "object" &&
      retryPayload !== null &&
      "refused" in retryPayload &&
      Array.isArray(retryPayload.refused)
        ? retryPayload.refused[0]
        : undefined;
    expect(calls).toBe(2);
    expect(refused).toMatchObject({
      part: "p1",
      reason: "invalid_schema",
    });
    expect(
      typeof refused === "object" && refused !== null && "form" in refused
        ? refused.form
        : undefined
    ).toContain("sources");
    expect(state).toBe("withdrawn");
  });
});
