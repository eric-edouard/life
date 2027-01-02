import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PUSH_ID } from "@life/push-relay/push";
import { z } from "zod";

import {
  agentOf,
  assignmentOf,
  readCursor,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import * as clockMod from "../../core/clock";
import { DAY, HOUR, MIN, SECOND } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import {
  OWNER_REQUEST_ANSWERED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { runCommander } from "../../host/commands/cli-output";
import { buildInstructionsCommand } from "../../host/commands/instructions-command";
import { APPLY_OWNER_INSTRUCTION } from "../../host/http/tools/instruction-tools";
import { SUBMIT_REQUEST_FOR_OWNER } from "../../host/http/tools/owner-request-tools";
import * as openRequests from "../../host/open-requests/open-requests";
import type { StandingSendContext } from "../../host/owner-requests/send-on-his-ask";
import { sendCardOnStandingGrant } from "../../host/owner-requests/send-on-his-ask";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { STANDING_SEND } from "../../memory/owner-requests/owner-request-delivery";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import * as readPeopleMod from "../../memory/people/read-people";
import { readInstructionsView } from "../../memory/reads/instructions-view";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import * as voicePush from "../../phone-push/voice-server-push";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { seedMatterEvents } from "../../test-data/test-matters";
import {
  activeTurnOf,
  closeTurnToolAccess,
  trackActiveTurn,
  unwatchTurn,
} from "../agent-turns/active-turns";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import { openEntry } from "../main-session/thread-entries";
import { startThreadPushRetries } from "../main-session/thread-pushes";
import { pollAnswers } from "../owner-requests/answer-poll";
import {
  issueTurnCredential,
  revokeTurnCredential,
} from "../runtimes/session-tool-credentials";
import {
  openAgentServiceStore,
  saveCursor,
  writing,
} from "../store/agent-service-writes";
import { claimTurn, recordTurnInputEvents } from "../store/turn-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { agentToolCallerOf } from "./agent-tool-caller";

// Synthetic tests for milestone D04: standing scheduled send permission (`send-on-schedule`, `via: "standing"`).
// Made-up people, chats, matters and ids only. Nothing leaves the Mac.

const BASE_TIME = new Date("2026-12-31T17:00:00.000Z");
const MATTER_ID = "matter_00000000aa01";
const OTHER_MATTER_ID = "matter_00000000aa02";
const KIT = "person:kit_moreau";
const CHAT_KEY = "1550001@s.whatsapp.net";
const OTHER_CHAT_KEY = "1550002@s.whatsapp.net";
const CHAT_NAME = "Kit Moreau";

const SendNowResult = z
  .object({
    answered: z.boolean().optional(),
    grant: z.string().optional(),
    id: z.string().optional(),
    send: z.object({ state: z.string().optional() }).loose().optional(),
    why: z.string().optional(),
  })
  .loose();

const RpcErrorResult = z.object({
  result: z.object({ isError: z.boolean().optional() }).loose(),
});

const dir = mkdtempSync(join(tmpdir(), "life-standing-send-"));
const agentService = {
  db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

const baseDraft = {
  channel: "whatsapp",
  text: "Weekly summary: all milestones on track.",
  to: CHAT_NAME,
};

const resolvedDraft = (overrides: Record<string, unknown> = {}) => ({
  ...baseDraft,
  chat: CHAT_KEY,
  to: CHAT_NAME,
  ...overrides,
});

const peopleOf =
  (who: string | null = KIT, isGuess = false) =>
  () =>
    Promise.resolve({ isGuess: () => isGuess, resolve: () => who });

const call = {
  reader: { clientId: "test", kind: "app" as const },
  report: () => undefined,
};

let nowTime = new Date(BASE_TIME);
const setNow = (d: Date) => {
  nowTime = new Date(d);
};
const clockSpy = spyOn(clockMod, "clock").mockImplementation(
  () => new Date(nowTime)
);
const clock = () => clockMod.clock();
const sends = spyOn(draftSend, "sendDraft");
const pushes = spyOn(voicePush, "notifyPhone");
const resolveStandingSpy = spyOn(draftAsk, "resolveStandingChatTarget");
const readOpenOrig = openRequests.readOpenRequestForOwner;
const openSpy = spyOn(
  openRequests,
  "readOpenRequestForOwner"
).mockImplementation(async (ref) => await readOpenOrig(ref));

const requireAssignment = (id: string) => {
  const row = assignmentOf(agentService.db, id);
  if (!row) {
    throw new Error(`expected assignment ${id}`);
  }
  return row;
};

const noticesOn = (ref: string | undefined) =>
  agentService.db
    .query<{ answer: string }, [string]>(
      "select answer from thread_entry where refs ->> 0 = ?"
    )
    .all(ref ?? "")
    .map((x) => x.answer);

const seedMatter = (id = MATTER_ID, title = "Friday summary") =>
  seedMatterEvents([
    {
      at: "2026-12-01T09:00:00.000Z",
      goal: `${title} sent every Friday`,
      id,
      impact: "medium",
      matterKey: `key-${id}`,
      primary: { at: "2026-12-01T08:00:00.000Z", ref: "msg:whatsapp|m1" },
      steps: [{ kind: "to_do", ref: "obs_000000000001" }],
      title,
    },
  ]);

const grantStanding = (
  opts: {
    about?: string;
    channel?: string;
    chat?: string;
    name?: string;
    until?: string;
  } = {}
) =>
  appendOwnerInstruction(
    {
      about: opts.about ?? `matter:${MATTER_ID}`,
      effect: "send-on-schedule",
      into: {
        channel: opts.channel ?? "whatsapp",
        chat: opts.chat ?? CHAT_KEY,
      },
      said: "Every Friday at 5, send the summary to Kit without asking me",
      scope: opts.about ?? `matter:${MATTER_ID}`,
      text: "Send weekly summary to Kit on schedule without asking",
      until: opts.until ?? new Date(clock().getTime() + 30 * DAY).toISOString(),
    },
    {
      resolvedInto: {
        channel: opts.channel ?? "whatsapp",
        chat: opts.chat ?? CHAT_KEY,
        name: opts.name ?? CHAT_NAME,
      },
    }
  );

const askWorkerCard = (
  opts: {
    draftOverrides?: Record<string, unknown>;
    matter?: string;
    reviewFiles?: {
      id: string;
      mime: "image/png";
      name: string;
      sha256: string;
      size: number;
    }[];
    sendAt?: string;
  } = {}
) =>
  submitOwnerRequest(
    AGENT_SERVICE_ID,
    {
      agent: "agt_000000000001",
      ask: "Send weekly summary to Kit",
      context: "Weekly scheduled summary ready.",
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      draft: baseDraft,
      onSilence: opts.reviewFiles ? null : "wait",
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "wait", label: "Don't send" },
      ],
      push: "now",
      question: "Send weekly summary to Kit?",
      ...(opts.sendAt === undefined ? {} : { sendAt: opts.sendAt }),
      subject: opts.matter ?? MATTER_ID,
      title: "Weekly summary for Kit",
      ...(opts.reviewFiles
        ? {
            reviewFiles: opts.reviewFiles.map((f) => ({
              file: f.id,
              name: f.name,
            })),
          }
        : {}),
    },
    undefined,
    () => Promise.resolve(resolvedDraft(opts.draftOverrides)),
    {
      prefer: opts.matter ?? MATTER_ID,
      isStandingSend: () => true,
      ...(opts.reviewFiles
        ? { resolveReviewFiles: () => Promise.resolve(opts.reviewFiles ?? []) }
        : {}),
    }
  );

const cleanCtx = (
  overrides: Partial<StandingSendContext> = {}
): StandingSendContext => ({
  matterId: MATTER_ID,
  turnProblemNow: () => undefined,
  turnStartedAt: new Date(clock().getTime() - 5 * SECOND).toISOString(),
  ...overrides,
});

const resetDb = () => {
  writing(agentService.db, () => {
    for (const table of [
      "turn_input",
      "turn",
      "event",
      "assignment",
      "agent",
      "thread_entry",
      "cursor",
    ]) {
      agentService.db.run(`delete from ${table}`);
    }
  });
};

beforeEach(() => {
  setNow(BASE_TIME);
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  resetDb();
  seedMatter();
  sends.mockClear();
  sends.mockImplementation(() => Promise.resolve(["$ev1"]));
  pushes.mockClear();
  pushes.mockResolvedValue(true);
  resolveStandingSpy.mockClear();
  resolveStandingSpy.mockResolvedValue({
    channel: "whatsapp",
    chat: CHAT_KEY,
    name: CHAT_NAME,
  });
});

afterAll(() => {
  clockSpy.mockRestore();
  openSpy.mockRestore();
  sends.mockRestore();
  pushes.mockRestore();
  resolveStandingSpy.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(dir, { force: true, recursive: true });
});

describe("standing scheduled send (2a–2f)", () => {
  test("allowed case: sends via standing, records grant ins_id, silent card in thread, quiet opaque push", async () => {
    const grant = grantStanding();
    const asked = await askWorkerCard();
    const res = await sendCardOnStandingGrant(
      asked,
      cleanCtx(),
      call,
      peopleOf()
    );
    expect(res.answered).toBe(true);
    expect(sends).toHaveBeenCalledTimes(1);
    expect(sends.mock.calls[0]?.[2]).toMatchObject({ isChatChecked: true });
    const stored = readAll().get(asked.id);
    if (!stored?.answer) throw new Error("Missing standing answer");
    expect(stored.answer).toMatchObject({
      grant: grant.id,
      options: ["send"],
      via: "standing",
    });
    expect(stored.delivered?.verdict).toBe("hold");
    const poll = pollOwnerRequests(
      OWNER_REQUEST_ANSWERED,
      ownerRequestCursorOf(BASE_TIME),
      AGENT_SERVICE_ID,
      undefined,
      new Date(BASE_TIME.getTime() + MIN)
    );
    const event = poll.events.find((e) => e.data.id === asked.id);
    expect(event?.data.answer).toEqual({
      at: stored.answer.at,
      options: ["send"],
      via: "standing",
    });
  });

  test("2a refused alone: missing grant, wrong matter, wrong channel, wrong chat", async () => {
    // Missing grant
    const c1 = await askWorkerCard();
    const r1 = await sendCardOnStandingGrant(c1, cleanCtx(), call, peopleOf());
    expect(r1.answered).toBe(false);
    expect(sends).not.toHaveBeenCalled();

    // Wrong matter
    rmSync(OWNER_REQUESTS, { force: true });
    grantStanding({ about: `matter:${OTHER_MATTER_ID}` });
    const c2 = await askWorkerCard();
    const r2 = await sendCardOnStandingGrant(c2, cleanCtx(), call, peopleOf());
    expect(r2.answered).toBe(false);

    // Wrong channel
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(INSTRUCTIONS, { force: true });
    grantStanding({ channel: "imessage" });
    const c3 = await askWorkerCard();
    const r3 = await sendCardOnStandingGrant(c3, cleanCtx(), call, peopleOf());
    expect(r3.answered).toBe(false);

    // Wrong chat
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(INSTRUCTIONS, { force: true });
    grantStanding({ chat: OTHER_CHAT_KEY });
    const c4 = await askWorkerCard();
    const r4 = await sendCardOnStandingGrant(c4, cleanCtx(), call, peopleOf());
    expect(r4.answered).toBe(false);
    expect(sends).not.toHaveBeenCalled();
  });

  test("2b refused alone: non-deadline cause, stranger message 10s before deadline in turn_input, sibling steered in, and read-only power", async () => {
    grantStanding();
    const workerId = register(agentService, {
      brief: "Weekly summary worker",
      folder: dir,
      runtime: "fake",
    });
    const assignmentId = "asg_worker000001";
    writing(agentService.db, () => {
      agentService.db.run(
        "insert into assignment (id, agent_id, opened_at, opened_by, matter_id, wait_until) values (?, ?, ?, 'owner', ?, ?)",
        [
          assignmentId,
          workerId,
          "2026-12-01T09:00:00.000Z",
          MATTER_ID,
          BASE_TIME.toISOString(),
        ]
      );
    });
    const agent = agentOf(agentService.db, workerId);
    const assignment = requireAssignment(assignmentId);
    expect(agent).not.toBeNull();

    const runWorkerSendNow = async (opts: {
      cause: string;
      closeToolAccess?: boolean;
      onTurn?: (turnId: number) => void;
      power: "full" | "reads";
      skipCredential?: boolean;
      steeredSibling?: boolean;
      strangerEventInTurnInput?: boolean;
      turnInputEvents?: { name: string; payload: string; skipRow?: boolean }[];
    }) => {
      const turnId = writing(agentService.db, () => {
        const id = claimTurn(agentService.db, {
          agentId: workerId,
          assignmentId,
          cause: opts.cause,
          model: "test-model",
          move: null,
          session: null,
          startedAt: new Date(clock().getTime() - 2 * SECOND).toISOString(),
        });
        const events = [
          ...(opts.strangerEventInTurnInput === true
            ? [{ name: "message.received", payload: "{}" }]
            : []),
          ...(opts.turnInputEvents ?? []),
        ];
        if (events.length > 0) {
          const evAt = new Date(clock().getTime() - 10 * SECOND).toISOString();
          const toRecord = [];
          for (const [idx, ev] of events.entries()) {
            const eventId = `ev_input_${id}_${idx}`;
            if (ev.skipRow === true) {
              agentService.db.run(
                "insert into turn_input (turn_id, source, ref, handed_at, applied_at) values (?, 'event', ?, ?, ?)",
                [id, `${ev.name}:${eventId}`, evAt, evAt]
              );
              continue;
            }
            const rowid = Number(
              agentService.db.run(
                "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, ?, ?)",
                [assignmentId, eventId, ev.name, ev.payload, evAt]
              ).lastInsertRowid
            );
            toRecord.push({
              assignmentId,
              eventId,
              name: ev.name,
              payload: ev.payload,
              receivedAt: evAt,
              rowid,
            });
          }
          if (toRecord.length > 0) {
            recordTurnInputEvents(agentService.db, id, toRecord, evAt, evAt);
          }
        }
        return id;
      });
      trackActiveTurn(agentService.db, turnId, {
        ...(opts.steeredSibling === true
          ? {
              steeredFacts: new Set([
                "asg_other deadline 2026-12-31T17:00:00Z",
              ]),
            }
          : {}),
      });
      if (opts.skipCredential !== true) {
        issueTurnCredential(agentService.db, {
          agentId: workerId,
          assignmentId,
          power: opts.power,
          turnId,
        });
      }
      if (opts.closeToolAccess === true) {
        closeTurnToolAccess(agentService.db, turnId);
      }
      opts.onTurn?.(turnId);
      const turn = turnOf(agentService.db, turnId) ?? undefined;
      const caller = agentToolCallerOf(
        agentService,
        agent,
        assignment,
        turn,
        {
          can: {
            actsOnHisTurnOnly: false,
            isHisRead: false,
            requiresSaid: false,
            word: "agent",
            writesQuietLine: true,
          },
          reader: { clientId: "agent", kind: "app" },
          report: () => undefined,
          server: { mode: "registered-agent-tools" },
        },
        opts.power
      );
      const card = {
        ask: "Send the weekly summary to Kit",
        context: "Weekly summary.",
        deadline: new Date(clock().getTime() + DAY).toISOString(),
        draft: baseDraft,
        onSilence: "wait",
        options: [
          { id: "send", label: "Send", outgoing: true as const },
          { id: "wait", label: "Don't send" },
        ],
        push: "now" as const,
        question: "Send weekly summary to Kit?",
        recommended: "send",
        sendNow: true as const,
        title: "Weekly summary",
      };
      try {
        const result = await SUBMIT_REQUEST_FOR_OWNER.run(card, caller);
        return SendNowResult.parse(result);
      } finally {
        writing(agentService.db, () => {
          agentService.db.run("update turn set ended_at = ? where id = ?", [
            clock().toISOString(),
            turnId,
          ]);
        });
        activeTurnOf(agentService.db, turnId)?.steeredFacts?.clear();
        unwatchTurn(agentService.db, turnId);
      }
    };

    const resolveDraftSpy = spyOn(draftAsk, "resolveDraft").mockResolvedValue(
      resolvedDraft()
    );
    const readPeopleOrig = readPeopleMod.readPeople;
    const readPeopleSpy = spyOn(readPeopleMod, "readPeople").mockImplementation(
      async () => {
        const real = await readPeopleOrig();
        return {
          ...real,
          isGuess: () => false,
          resolve: () => KIT,
        };
      }
    );
    try {
      // 1. Reader / read-only turn refused outright
      await expect(
        runWorkerSendNow({ cause: "deadline", power: "reads" })
      ).rejects.toThrow("may use sendNow");

      // 1b. Stranger-started assignment (opened_by = 'agent_service', stranger matter -> readAssignmentPower = 'reads') refused
      rmSync(OWNER_REQUESTS, { force: true });
      const strangerMatterId = "matter_00000000bb99";
      seedMatterEvents([
        {
          at: "2026-12-01T09:00:00.000Z",
          goal: "Stranger inquiry",
          id: strangerMatterId,
          impact: "low",
          matterKey: "key-stranger",
          origin: "inferred",
          people: [],
          primary: { at: "2026-12-01T08:00:00.000Z", ref: "msg:whatsapp|s99" },
          steps: [{ kind: "news", ref: "msg:whatsapp|s99" }],
          title: "Stranger inquiry",
        },
      ]);
      grantStanding({ about: `matter:${strangerMatterId}` });
      const strangerWorkerId = register(agentService, {
        brief: "Stranger-started worker",
        folder: dir,
        runtime: "fake",
      });
      const strangerAsgId = "asg_stranger0001";
      writing(agentService.db, () => {
        agentService.db.run(
          "insert into assignment (id, agent_id, opened_at, opened_by, matter_id, wait_until) values (?, ?, ?, 'agent_service', ?, ?)",
          [
            strangerAsgId,
            strangerWorkerId,
            "2026-12-01T09:00:00.000Z",
            strangerMatterId,
            BASE_TIME.toISOString(),
          ]
        );
      });
      const strangerTurnId = writing(agentService.db, () =>
        claimTurn(agentService.db, {
          agentId: strangerWorkerId,
          assignmentId: strangerAsgId,
          cause: "deadline",
          model: "test-model",
          move: null,
          session: null,
          startedAt: new Date(clock().getTime() - 2 * SECOND).toISOString(),
        })
      );
      issueTurnCredential(agentService.db, {
        agentId: strangerWorkerId,
        assignmentId: strangerAsgId,
        power: "full",
        turnId: strangerTurnId,
      });
      const strangerCaller = agentToolCallerOf(
        agentService,
        agentOf(agentService.db, strangerWorkerId),
        requireAssignment(strangerAsgId),
        turnOf(agentService.db, strangerTurnId) ?? undefined,
        {
          can: {
            actsOnHisTurnOnly: false,
            isHisRead: false,
            requiresSaid: false,
            word: "agent",
            writesQuietLine: true,
          },
          reader: { clientId: "agent", kind: "app" },
          report: () => undefined,
          server: { mode: "registered-agent-tools" },
        },
        "full"
      );
      const strangerRes = SendNowResult.parse(
        await SUBMIT_REQUEST_FOR_OWNER.run(
          {
            ask: "Send the weekly summary to Kit",
            context: "Weekly summary.",
            deadline: new Date(clock().getTime() + DAY).toISOString(),
            draft: baseDraft,
            onSilence: "wait",
            options: [
              { id: "send", label: "Send", outgoing: true as const },
              { id: "wait", label: "Don't send" },
            ],
            push: "now" as const,
            question: "Send weekly summary to Kit?",
            recommended: "send",
            sendNow: true as const,
            title: "Weekly summary",
          },
          strangerCaller
        )
      );
      expect(strangerRes.answered).toBe(false);
      expect(strangerRes.why).toContain("full power");
      writing(agentService.db, () => {
        agentService.db.run("update turn set ended_at = ? where id = ?", [
          clock().toISOString(),
          strangerTurnId,
        ]);
      });
      revokeTurnCredential(agentService.db, strangerTurnId);

      // 4b. Revoked turn credential (`activeTurnCredentialOf === undefined`) fails closed -> refused
      rmSync(OWNER_REQUESTS, { force: true });
      const withoutCred = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
        skipCredential: true,
      });
      expect(withoutCred.answered).toBe(false);
      expect(withoutCred.why).toContain("full power");

      // 4c. Closed tool access (`isToolAccessClosed === true`) fails closed -> refused
      rmSync(OWNER_REQUESTS, { force: true });
      const withClosedTools = await runWorkerSendNow({
        cause: "deadline",
        closeToolAccess: true,
        power: "full",
      });
      expect(withClosedTools.answered).toBe(false);
      expect(withClosedTools.why).toContain("tool access is closed");

      // 4d. Credential revoked or tool access closed mid-send right before `beforeHandOff` stops send
      for (const [label, stopMidSend] of [
        [
          "credential revoked before handoff",
          (id: number) => revokeTurnCredential(agentService.db, id),
        ],
        [
          "tool access closed before handoff",
          (id: number) => closeTurnToolAccess(agentService.db, id),
        ],
      ] as const) {
        rmSync(OWNER_REQUESTS, { force: true });
        let currentTurnId = -1;
        let handed = false;
        sends.mockImplementationOnce(async (_draft, _txn, steps) => {
          stopMidSend(currentTurnId);
          await steps.beforeHandOff?.();
          handed = true;
          return ["$ev_should_not_send"];
        });
        const midStop = await runWorkerSendNow({
          cause: "deadline",
          onTurn: (id) => {
            currentTurnId = id;
          },
          power: "full",
        });
        expect(handed, label).toBe(false);
        expect(midStop.send?.state, label).toBe("not_sent");
        expect(
          readAll().get(midStop.id ?? "")?.sendStarted,
          label
        ).toBeUndefined();
      }
      sends.mockClear();

      // 2. Non-deadline cause ("event") stays open
      rmSync(OWNER_REQUESTS, { force: true });
      const byEvent = await runWorkerSendNow({
        cause: "event",
        power: "full",
      });
      expect(byEvent.answered).toBe(false);
      expect(byEvent.why).toContain("deadline");
      // Not one he let go by itself: his level and his quiet decide its push, as for any card of a worker's.
      expect(readAll().get(byEvent.id ?? "")?.delivered).toBeUndefined();

      // 3. Stranger's message 10s before deadline riding along in turn_input -> refused
      rmSync(OWNER_REQUESTS, { force: true });
      const withStranger = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
        strangerEventInTurnInput: true,
      });
      expect(withStranger.answered).toBe(false);
      expect(withStranger.why).toContain("another event");

      // 3b. Non-deadline matter.woke (`news`, `watch`), mixed deadline + message, invalid JSON, and orphaned turn_input -> refused (fail-closed)
      for (const [label, turnInputEvents] of [
        [
          "matter.woke news",
          [{ name: "matter.woke", payload: JSON.stringify({ why: "news" }) }],
        ],
        [
          "matter.woke watch",
          [{ name: "matter.woke", payload: JSON.stringify({ why: "watch" }) }],
        ],
        [
          "matter.woke until + message.received",
          [
            {
              name: "matter.woke",
              payload: JSON.stringify({
                until: BASE_TIME.toISOString(),
                why: "until",
              }),
            },
            { name: "message.received", payload: "{}" },
          ],
        ],
        [
          "matter.woke invalid JSON",
          [{ name: "matter.woke", payload: "not-json" }],
        ],
        [
          "orphaned turn_input event row",
          [
            {
              name: "matter.woke",
              payload: JSON.stringify({ why: "until" }),
              skipRow: true,
            },
          ],
        ],
      ] as const) {
        rmSync(OWNER_REQUESTS, { force: true });
        const held = await runWorkerSendNow({
          cause: "deadline",
          power: "full",
          turnInputEvents: [...turnInputEvents],
        });
        expect(held.answered, label).toBe(false);
        expect(held.why, label).toContain("another event");
      }

      // 4. Sibling wake steered in (`steeredFacts`) -> refused
      rmSync(OWNER_REQUESTS, { force: true });
      const withSibling = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
        steeredSibling: true,
      });
      expect(withSibling.answered).toBe(false);
      expect(withSibling.why).toContain("steered");

      expect(sends).not.toHaveBeenCalled();

      // 4e. Canonical Matter deadline wake (`matter.woke` with `why: "until"` in turn_input) -> allowed!
      rmSync(OWNER_REQUESTS, { force: true });
      setNow(new Date(clock().getTime() + SECOND));
      const matterDeadline = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
        turnInputEvents: [
          {
            name: "matter.woke",
            payload: JSON.stringify({
              until: BASE_TIME.toISOString(),
              why: "until",
            }),
          },
        ],
      });
      expect(matterDeadline.answered).toBe(true);
      expect(sends).toHaveBeenCalledTimes(1);
      sends.mockClear();
      pushes.mockClear();

      // 5. Clean deadline wake at full power -> sends AND queues quiet opaque push!
      rmSync(OWNER_REQUESTS, { force: true });
      await pollAnswers(agentService);
      const before = readCursor(agentService.db, OWNER_REQUEST_ANSWERED);
      setNow(new Date(clock().getTime() + SECOND));
      const clean = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
      });
      expect(clean.answered).toBe(true);
      expect(sends).toHaveBeenCalledTimes(1);
      // Held from its own append: no look of the gate can push it while it goes.
      expect(readAll().get(clean.id ?? "")?.delivered?.rules).toStrictEqual([
        STANDING_SEND,
      ]);
      // Told by the poll, from the stored outcome: a restart between the send and this tick loses nothing.
      expect(pushes).not.toHaveBeenCalled();
      setNow(new Date(clock().getTime() + SECOND));
      await pollAnswers(agentService);
      expect(noticesOn(clean.id)).toEqual([
        `Sent to ${CHAT_NAME} on schedule.`,
      ]);
      // The same outcome read again (its cursor kept for a worker still to come) tells nothing twice.
      writing(agentService.db, () => {
        saveCursor(agentService.db, OWNER_REQUEST_ANSWERED, before);
      });
      await pollAnswers(agentService);
      expect(noticesOn(clean.id)).toHaveLength(1);
      startThreadPushRetries(agentService.db);
      await Bun.sleep(20);
      expect(pushes).toHaveBeenCalledTimes(1);
      const [pushPayload] = pushes.mock.calls[0] ?? [];
      expect(pushPayload).toMatchObject({
        kind: "thread.answered",
        level: "passive",
      });
      const parsedPush = z
        .object({
          kind: z.literal("thread.answered"),
          level: z.literal("passive"),
          pushId: z.string().regex(PUSH_ID),
        })
        .strict()
        .parse(pushPayload);
      expect(parsedPush.pushId).toMatch(PUSH_ID);
      expect(JSON.stringify(pushPayload)).not.toContain(CHAT_NAME);
      expect(JSON.stringify(pushPayload)).not.toContain("Weekly summary");

      // 5a. On a permission's own chat and wake, what it does not cover is an ordinary card too: no hold
      const uncoveredCard = async (
        card: Promise<z.infer<typeof SendNowResult>>
      ) => {
        const refused = await card;
        expect(refused.answered).toBe(false);
        expect(readAll().get(refused.id ?? "")?.delivered).toBeUndefined();
      };
      rmSync(OWNER_REQUESTS, { force: true });
      resolveDraftSpy.mockResolvedValueOnce(
        resolvedDraft({ mentions: [{ name: "Kit", sender: "1550001" }] })
      );
      await uncoveredCard(
        runWorkerSendNow({ cause: "deadline", power: "full" })
      );
      rmSync(OWNER_REQUESTS, { force: true });
      const alwaysAsk = readFileSync(INSTRUCTIONS, "utf-8");
      appendOwnerInstruction({
        about: "all",
        effect: "ask-before-send",
        said: "Always ask me before sending",
        scope: "all",
        text: "Always ask before sending",
      });
      await uncoveredCard(
        runWorkerSendNow({ cause: "deadline", power: "full" })
      );
      writeFileSync(INSTRUCTIONS, alwaysAsk);

      // 5b. The same clean wake with no permission for that chat: an ordinary card, no hold
      rmSync(OWNER_REQUESTS, { force: true });
      const permissions = readFileSync(INSTRUCTIONS, "utf-8");
      rmSync(INSTRUCTIONS, { force: true });
      const uncovered = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
      });
      expect(uncovered.answered).toBe(false);
      expect(uncovered.why).toContain("no live send-on-schedule permission");
      expect(readAll().get(uncovered.id ?? "")?.delivered).toBeUndefined();
      writeFileSync(INSTRUCTIONS, permissions);

      // 6. One the network never confirmed is never told as sent
      rmSync(OWNER_REQUESTS, { force: true });
      sends.mockImplementationOnce(async (_draft, _txn, steps) => {
        await steps.beforeHandOff?.();
        throw new Error("may have gone: no answer");
      });
      setNow(new Date(clock().getTime() + MIN));
      const unsure = await runWorkerSendNow({
        cause: "deadline",
        power: "full",
      });
      expect(unsure.send?.state).toBe("may_have_gone");
      setNow(new Date(clock().getTime() + SECOND));
      await pollAnswers(agentService);
      expect(noticesOn(unsure.id)).toEqual([
        `Your scheduled message to ${CHAT_NAME} may have gone. Check the chat.`,
      ]);
    } finally {
      readPeopleSpy.mockRestore();
      resolveDraftSpy.mockRestore();
    }
  });

  test("2c refused alone: second send in the same wake, across a restart (from stored lines)", async () => {
    grantStanding();
    const ctx = cleanCtx();
    const first = await askWorkerCard();
    const r1 = await sendCardOnStandingGrant(first, ctx, call, peopleOf());
    expect(r1.answered).toBe(true);
    expect(sends).toHaveBeenCalledTimes(1);

    const second = await askWorkerCard();
    const r2 = await sendCardOnStandingGrant(second, ctx, call, peopleOf());
    expect(r2.answered).toBe(false);
    expect("why" in r2 && r2.why).toContain("already sent");
    expect(sends).toHaveBeenCalledTimes(1);
  });

  test("2d refused alone: file, mail cc, edit, reaction, forward, mention", async () => {
    grantStanding();
    const cases: [string, Record<string, unknown>][] = [
      [
        "file",
        {
          files: [
            {
              mime: "application/pdf",
              name: "report.pdf",
              path: "/tmp/report.pdf",
              sha256: "a".repeat(64),
              size: 123,
            },
          ],
        },
      ],
      ["mail cc", { cc: "sam@example.com", subject: "Weekly" }],
      ["edit", { replacesMessage: "msg_orig_1" }],
      ["reaction", { onMessage: "msg_1", reaction: "👍" }],
      [
        "forward",
        {
          forwards: {
            digest: "b".repeat(64),
            message: "msg:whatsapp|m1",
          },
        },
      ],
      ["mention", { mentions: [{ name: "Kit", sender: "1550001" }] }],
    ];
    for (const [label, draftOverrides] of cases) {
      rmSync(OWNER_REQUESTS, { force: true });
      const card = await askWorkerCard({ draftOverrides });
      const res = await sendCardOnStandingGrant(
        card,
        cleanCtx(),
        call,
        peopleOf()
      );
      expect(res.answered, label).toBe(false);
    }
    expect(sends).not.toHaveBeenCalled();
  });

  test("a card with its own `sendAt` waits for his Send, never sent early", async () => {
    grantStanding();
    const card = await askWorkerCard({
      sendAt: new Date(BASE_TIME.getTime() + 2 * HOUR).toISOString(),
    });
    const res = await sendCardOnStandingGrant(
      card,
      cleanCtx(),
      call,
      peopleOf()
    );
    expect(res.answered).toBe(false);
    expect(sends).not.toHaveBeenCalled();
    expect(readAll().get(card.id)?.schedule).toBeUndefined();
  });

  test("2e refused alone: earlier ask-before-send on person, channel, and everything beats later matter grant", async () => {
    const scopes = [KIT, "channel:whatsapp", "all"];
    for (const scope of scopes) {
      rmSync(INSTRUCTIONS, { force: true });
      rmSync(OWNER_REQUESTS, { force: true });
      setNow(new Date(BASE_TIME.getTime() - 2 * HOUR));
      appendOwnerInstruction({
        about: scope,
        effect: "ask-before-send",
        said: `Always ask before sending on ${scope}`,
        scope,
        text: `Always ask before sending on ${scope}`,
      });
      setNow(BASE_TIME);
      grantStanding();
      const card = await askWorkerCard();
      const res = await sendCardOnStandingGrant(
        card,
        cleanCtx(),
        call,
        peopleOf()
      );
      expect(res.answered, scope).toBe(false);
      expect("why" in res && res.why).toContain("Always ask before sending");
    }
    expect(sends).not.toHaveBeenCalled();
  });

  test("2f refused alone: guessed recipient, unknown recipient, and reviewFiles", async () => {
    grantStanding();
    const c1 = await askWorkerCard();
    const guessed = await sendCardOnStandingGrant(
      c1,
      cleanCtx(),
      call,
      peopleOf(KIT, true)
    );
    expect(guessed.answered).toBe(false);

    rmSync(OWNER_REQUESTS, { force: true });
    const c2 = await askWorkerCard();
    const unknown = await sendCardOnStandingGrant(
      c2,
      cleanCtx(),
      call,
      peopleOf(null)
    );
    expect(unknown.answered).toBe(false);

    rmSync(OWNER_REQUESTS, { force: true });
    const c3 = await askWorkerCard({
      reviewFiles: [
        {
          id: `file_${"c".repeat(64)}`,
          mime: "image/png",
          name: "proof.png",
          sha256: "c".repeat(64),
          size: 64,
        },
      ],
    });
    const proof = await sendCardOnStandingGrant(
      c3,
      cleanCtx(),
      call,
      peopleOf()
    );
    expect(proof.answered).toBe(false);
    expect(sends).not.toHaveBeenCalled();
  });

  test("expiry and Undo mid-turn stop send before send-started via heldNow", async () => {
    const soon = new Date(BASE_TIME.getTime() + 10 * SECOND).toISOString();
    grantStanding({ until: soon });
    const c1 = await askWorkerCard();
    openSpy.mockImplementationOnce(async (ref) => {
      const open = await readOpenOrig(ref);
      setNow(new Date(BASE_TIME.getTime() + 20 * SECOND));
      return open;
    });
    const r1 = SendNowResult.parse(
      await sendCardOnStandingGrant(c1, cleanCtx(), call, peopleOf())
    );
    expect(sends).not.toHaveBeenCalled();
    expect(r1.send?.state).toBe("not_sent");
    expect(readAll().get(c1.id)?.answer).toBeUndefined();

    setNow(BASE_TIME);
    rmSync(INSTRUCTIONS, { force: true });
    rmSync(OWNER_REQUESTS, { force: true });
    const grant = grantStanding();
    const c2 = await askWorkerCard();
    openSpy.mockImplementationOnce(async (ref) => {
      const open = await readOpenOrig(ref);
      appendOwnerInstruction({
        about: `matter:${MATTER_ID}`,
        effect: "send-on-schedule",
        replaces: grant.id,
        said: "Stop sending without asking",
        scope: `matter:${MATTER_ID}`,
        text: grant.text,
        until: "now",
      });
      return open;
    });
    const r2 = SendNowResult.parse(
      await sendCardOnStandingGrant(c2, cleanCtx(), call, peopleOf())
    );
    expect(sends).not.toHaveBeenCalled();
    expect(r2.send?.state).toBe("not_sent");
    expect(readAll().get(c2.id)?.answer).toBeUndefined();
  });
});

describe("setting and reading send-on-schedule & authorization boundaries", () => {
  test("worker cannot set, widen, or renew send-on-schedule", async () => {
    const grant = grantStanding();
    const workerCaller = {
      acted: () => undefined,
      agentNameOf: () => "Worker",
      askedVia: { via: "session" as const, why: "worker" },
      askLifeRefOf: () => undefined,
      byOf: () => ({ from: "agent" as const, said: "do it" }),
      can: {
        actsOnHisTurnOnly: false,
        isHisRead: false,
        requiresSaid: false,
        word: "agent" as const,
        writesQuietLine: true,
      },
      hisWords: (s: string | undefined) => s ?? "do it",
      hisWordsEntryOf: () => undefined,
      isMainSession: () => false,
      isSpoken: () => false,
      needsTapConfirm: false,
      ownsFaceIdRequest: () => false,
      reader: { clientId: "agent", kind: "app" as const },
      report: () => undefined,
      server: { mode: "registered-agent-tools" as const },
      submitFaceIdRequest: () => Promise.resolve({ id: "dec_000000000001" }),
      submitRequestForOwner: () => Promise.resolve({ id: "dec_000000000001" }),
    };

    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          about: `matter:${MATTER_ID}`,
          effect: "send-on-schedule",
          into: { channel: "whatsapp", chat: CHAT_KEY },
          said: "send weekly",
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly",
          until: new Date(BASE_TIME.getTime() + 30 * DAY).toISOString(),
        },
        workerCaller
      )
    ).rejects.toThrow("only the main session or the owner's own app");

    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          replaces: grant.id,
          said: "renew for a year",
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly",
          until: new Date(BASE_TIME.getTime() + 300 * DAY).toISOString(),
        },
        workerCaller
      )
    ).rejects.toThrow("only the main session or the owner's own app");
  });

  test("main session sets send-on-schedule from this turn's typed/spoken words, refuses tapped or earlier words, and reads plainly in Settings view", async () => {
    const mainId = register(agentService, {
      brief: "Main",
      folder: dir,
      runtime: "fake",
    });
    const mainTurnId = writing(agentService.db, () => {
      agentService.db.run("update agent set role = 'main' where id = ?", [
        mainId,
      ]);
      agentService.db.run(
        "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_main', ?, ?, 'owner', ?)",
        [mainId, BASE_TIME.toISOString(), BASE_TIME.toISOString()]
      );
      return claimTurn(agentService.db, {
        agentId: mainId,
        assignmentId: "asg_main",
        cause: "ask",
        model: "test-model",
        move: null,
        session: null,
        startedAt: BASE_TIME.toISOString(),
      });
    });
    const mainTurn = turnOf(agentService.db, mainTurnId) ?? undefined;
    const makeMainCaller = () =>
      agentToolCallerOf(
        agentService,
        agentOf(agentService.db, mainId),
        requireAssignment("asg_main"),
        mainTurn,
        {
          can: {
            actsOnHisTurnOnly: true,
            isHisRead: false,
            requiresSaid: true,
            word: "his",
            writesQuietLine: true,
          },
          reader: { clientId: "main", kind: "app" },
          report: () => undefined,
          server: { mode: "registered-agent-tools" },
        }
      );

    // 1. Tapped words refused
    turnsIn(agentService.db).set(mainTurnId, {
      acts: [],
      entry: 1,
      followUps: new Map(),
      isTap: true,
      say: () => undefined,
      words: [
        {
          ask: "ask:tapped",
          isSpoken: false,
          isTap: true,
          screen: "null",
          text: "Yes, send it weekly",
        },
      ],
    });
    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          about: `matter:${MATTER_ID}`,
          effect: "send-on-schedule",
          into: { channel: "whatsapp", chat: CHAT_KEY },
          said: "Yes, send it weekly",
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly summary to Kit",
          until: new Date(BASE_TIME.getTime() + 30 * DAY).toISOString(),
        },
        makeMainCaller()
      )
    ).rejects.toThrow("tapped");

    // 2. Earlier ask (not in this turn's words) refused
    turnsIn(agentService.db).set(mainTurnId, {
      acts: [],
      entry: 2,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: "ask:earlier",
          isSpoken: false,
          screen: "null",
          text: "What is on my calendar?",
        },
      ],
    });
    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          about: `matter:${MATTER_ID}`,
          effect: "send-on-schedule",
          into: { channel: "whatsapp", chat: CHAT_KEY },
          said: "Send weekly summary without asking",
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly summary to Kit",
          until: new Date(BASE_TIME.getTime() + 30 * DAY).toISOString(),
        },
        makeMainCaller()
      )
    ).rejects.toThrow("words of this ask alone");

    // 2b. Words someone near him may have said, for the whole request, allow nothing
    const standingWords =
      "Every Friday at 5, send the summary to Kit without asking me";
    const askedAs = (isPartlyUnconfirmed: boolean) => {
      const entry = openEntry(agentService.db, {
        ...(isPartlyUnconfirmed ? { isPartlyUnconfirmed } : {}),
        key: `standing-${isPartlyUnconfirmed}`,
        words: standingWords,
      });
      turnsIn(agentService.db).set(mainTurnId, {
        acts: [],
        entry,
        followUps: new Map(),
        isTap: false,
        say: () => undefined,
        words: [
          {
            ask: `entry:${entry}`,
            isSpoken: isPartlyUnconfirmed,
            screen: "null",
            text: standingWords,
          },
        ],
      });
    };
    askedAs(true);
    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          about: `matter:${MATTER_ID}`,
          effect: "send-on-schedule",
          into: { channel: "whatsapp", chat: CHAT_KEY },
          said: standingWords,
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly summary to Kit",
          until: new Date(BASE_TIME.getTime() + 30 * DAY).toISOString(),
        },
        makeMainCaller()
      )
    ).rejects.toThrow("can't be sure");

    // 3. Valid typed words of this turn -> allowed, resolves chat name, visible in readInstructionsView
    askedAs(false);
    const until = new Date(BASE_TIME.getTime() + 60 * DAY).toISOString();
    const res = z
      .object({ line: z.object({ effect: z.unknown() }).loose() })
      .loose()
      .parse(
        await APPLY_OWNER_INSTRUCTION.run(
          {
            about: `matter:${MATTER_ID}`,
            effect: "send-on-schedule",
            into: { channel: "whatsapp", chat: CHAT_KEY },
            said: "Every Friday at 5, send the summary to Kit without asking me",
            scope: `matter:${MATTER_ID}`,
            text: "Send weekly summary to Kit without asking",
            until,
          },
          makeMainCaller()
        )
      );
    expect(resolveStandingSpy).toHaveBeenCalledTimes(1);
    expect(res.line.effect).toEqual({
      about: `matter:${MATTER_ID}`,
      into: { channel: "whatsapp", chat: CHAT_KEY, name: CHAT_NAME },
      kind: "send-on-schedule",
    });

    const view = await readInstructionsView({}, BASE_TIME);
    const matterGroup = view.groups.find((g) => g.kind === "matter");
    expect(matterGroup?.lines[0]).toMatchObject({
      about: `matter:${MATTER_ID}`,
      effect: "send-on-schedule",
      into: { channel: "whatsapp", chat: CHAT_KEY, name: CHAT_NAME },
      label: "Send on schedule without asking",
      name: "Friday summary",
      until,
    });

    // 4. Expiry > 365 days or missing/never refused
    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          about: `matter:${MATTER_ID}`,
          effect: "send-on-schedule",
          into: { channel: "whatsapp", chat: CHAT_KEY },
          said: "Every Friday at 5, send the summary to Kit without asking me",
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly summary to Kit without asking",
          until: new Date(BASE_TIME.getTime() + 366 * DAY).toISOString(),
        },
        makeMainCaller()
      )
    ).rejects.toThrow("at most 365 days");

    await expect(
      APPLY_OWNER_INSTRUCTION.run(
        {
          about: `matter:${MATTER_ID}`,
          effect: "send-on-schedule",
          into: { channel: "whatsapp", chat: CHAT_KEY },
          said: "Every Friday at 5, send the summary to Kit without asking me",
          scope: `matter:${MATTER_ID}`,
          text: "Send weekly summary to Kit without asking",
          until: "never",
        },
        makeMainCaller()
      )
    ).rejects.toThrow("requires an `until`");

    turnsIn(agentService.db).delete(mainTurnId);
  });

  test("paired agent, CLI, and non-send standing acts are refused", async () => {
    const pairedToken = await token({ agent: "paired-assistant" });
    const pairedRes = await rpc(pairedToken, "tools/call", {
      arguments: {
        about: `matter:${MATTER_ID}`,
        effect: "send-on-schedule",
        into: { channel: "whatsapp", chat: CHAT_KEY },
        said: "send weekly",
        scope: `matter:${MATTER_ID}`,
        text: "Send weekly",
        until: new Date(BASE_TIME.getTime() + 30 * DAY).toISOString(),
      },
      name: "apply_owner_instruction",
    });
    expect(RpcErrorResult.parse(pairedRes.json).result.isError).toBe(true);

    const errSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const code = await runCommander(buildInstructionsCommand, [
        "add",
        "--effect",
        "send-on-schedule",
        "--about",
        `matter:${MATTER_ID}`,
        "--scope",
        `matter:${MATTER_ID}`,
        "--text",
        "Send weekly",
        "--said",
        "Send weekly",
        "--until",
        new Date(BASE_TIME.getTime() + 30 * DAY).toISOString(),
      ]);
      expect(code).not.toBe(0);
    } finally {
      errSpy.mockRestore();
    }

    const grant = grantStanding();
    const endCard = await submitOwnerRequest(
      AGENT_SERVICE_ID,
      {
        agent: "agt_000000000001",
        context: "Drop this matter.",
        deadline: new Date(BASE_TIME.getTime() + DAY).toISOString(),
        onSilence: "wait",
        options: [
          { ends: "matter" as const, icon: "drop", id: "done", label: "Drop" },
          { id: "wait", label: "Keep open" },
        ],
        push: "now",
        question: "Drop this matter?",
        subject: MATTER_ID,
        title: "Drop matter",
      },
      undefined,
      undefined,
      { prefer: MATTER_ID }
    );
    await expect(
      answerSubmittedRequest(endCard.id, ["done"], undefined, {
        end: () => Promise.resolve([]),
        grant: grant.id,
        via: "standing",
      })
    ).rejects.toThrow("standing scheduled send");

    const draftCard = await askWorkerCard();
    await expect(
      answerSubmittedRequest(draftCard.id, ["send"], undefined, {
        via: "standing",
      })
    ).rejects.toThrow("standing scheduled send");
  });
});
