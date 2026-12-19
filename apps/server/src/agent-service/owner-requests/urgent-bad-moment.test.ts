import { describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY, HOUR, iso, MIN, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { readPendingOwnerRequests } from "../../host/owner-requests/inbox";
import { readLifeConversation } from "../../host/owner-requests/life-thread";
import {
  pushNewRequestsForOwner,
  pushNewRequestsIfChanged,
  SEEN,
} from "../../host/owner-requests/owner-request-push";
import { appendOwnerInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import {
  deliveredAtOf,
  deliveryOf,
  isVisibleToOwner,
} from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { checkPendingOwnerRequests, GateReadings, gateVerdictOf } from "./gate";

const turnReads: typeof import("../../agent-service-reads/agent-service-turn-reads") =
  await import("../../agent-service-reads/agent-service-turn-reads");
const requestAssignments: typeof import("../../agent-service-reads/owner-request-assignment-reads") =
  await import("../../agent-service-reads/owner-request-assignment-reads");
const ownerState: typeof import("../../host/owner-requests/owner-state") =
  await import("../../host/owner-requests/owner-state");
const run: typeof import("../../memory/runs/run") =
  await import("../../memory/runs/run");
const memoryLock: typeof import("../../memory/store/memory-lock") =
  await import("../../memory/store/memory-lock");
const voiceServerPush: typeof import("../../sources/voice-server/voice-server-push") =
  await import("../../sources/voice-server/voice-server-push");

// Regression suite for #3072 (D06): actionable urgent cards held under `bad moment` are immediately visible
// and answerable in inbox and Life thread without pushing or marking SEEN, preserving the surviving later push
// once the bad moment ends and leaving shared owner-state and quiet/batch/deadline policies unchanged.

const BASE: Date = new Date("2026-12-10T10:00:00.000Z");
const BAD_WINDOW_MIN = 15;
const BAD_UNTIL: number = BASE.getTime() + BAD_WINDOW_MIN * MIN;
const DEFAULT_DEADLINE_HOURS = 6;
const LONG_DEADLINE_DAYS = 2;
const NEAR_DEADLINE_HOURS = 2;
const PAGE_LIMIT = 20;

const URGENT_READINGS: GateReadings = GateReadings.parse({
  canActNow: true,
  evidence: "strong",
  goodMoment: true,
  importance: "high",
  sensitive: false,
  urgency: "high",
});

const cleanState = async (): Promise<void> => {
  await Promise.all([
    rm(OWNER_REQUESTS, { force: true }),
    rm(INSTRUCTIONS, { force: true }),
    rm(SEEN, { force: true }),
  ]);
};

const submitUrgentCard = (
  deadlineMs: number = BASE.getTime() + DEFAULT_DEADLINE_HOURS * HOUR
): Promise<{ id: string }> =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_000000000001",
      ask: "Confirm the urgent wire",
      context: "Urgent bank wire requested today.",
      deadline: iso(deadlineMs),
      options: [
        { id: "yes", label: "Approve" },
        { id: "drop", label: "Drop" },
      ],
      question: "Approve the urgent wire?",
      recommended: "yes",
      title: "Urgent wire approval",
    },
    clock()
  );

const requireCard = (id: string): SubmittedRequestForOwner => {
  const card = agentQuestionsNow(clock()).find((d) => d.id === id);
  if (card === undefined) {
    throw new Error(`missing card ${id}`);
  }
  return card;
};

const requireFull = <T extends object>(
  res: T | { unchanged: true; version: string }
): T => {
  if ("unchanged" in res) {
    throw new Error("expected full response, got unchanged");
  }
  return res;
};

const seenCountNow = (): number =>
  Object.keys(readJson<{ seen: Record<string, string> }>(SEEN)?.seen ?? {})
    .length;

const openStoreDir = async (): Promise<{
  dir: string;
  store: AgentService;
}> => {
  const dir = await mkdtemp(join(tmpdir(), "life-urgent-gate-"));
  return {
    dir,
    store: { db: openAgentServiceStore(join(dir, "d.sqlite")), runtimes: {} },
  };
};

interface GateHarness {
  pushed: unknown[];
  setBadUntil: (next: number | undefined) => void;
  setReadings: (next: GateReadings) => void;
  spies: ReturnType<typeof spyOn>[];
  store: AgentService;
}

const wireGateHarness = (
  store: AgentService,
  spies: ReturnType<typeof spyOn>[]
): GateHarness => {
  let badUntil: number | undefined = BAD_UNTIL;
  let readings: GateReadings = URGENT_READINGS;
  const pushed: unknown[] = [];
  const realBegin = run.begin;
  spies.push(
    spyOn(ownerState, "ownerMomentNow").mockImplementation(() =>
      Promise.resolve({
        ...(badUntil === undefined ? {} : { badUntil }),
        line: badUntil === undefined ? "available" : "in a Focus mode",
      })
    ),
    spyOn(run, "begin").mockImplementation(async (...args) => {
      const real = await realBegin(...args);
      return { ...real, ask: () => Promise.resolve(readings) };
    }),
    spyOn(voiceServerPush, "notifyPhone").mockImplementation((p) => {
      pushed.push(p);
      return Promise.resolve(true);
    })
  );
  return {
    pushed,
    setBadUntil: (next: number | undefined): void => {
      badUntil = next;
    },
    setReadings: (next: GateReadings): void => {
      readings = next;
    },
    spies,
    store,
  };
};

const resetGateEnv = async (
  dir: string,
  store: AgentService,
  spies: ReturnType<typeof spyOn>[]
): Promise<void> => {
  store.db.close();
  for (const spy of spies.toReversed()) {
    spy.mockRestore();
  }
  setSystemTime();
  await rm(dir, { force: true, recursive: true });
  await cleanState();
};

const withGateEnv = async (
  body: (h: GateHarness) => Promise<void>
): Promise<void> => {
  await cleanState();
  setSystemTime(BASE);
  writeJson(SEEN, { open: [], seen: {} });
  const { dir, store } = await openStoreDir();
  const spies: ReturnType<typeof spyOn>[] = [
    spyOn(turnReads, "lastTurnsOf").mockReturnValue(new Map()),
    spyOn(requestAssignments, "requestAssignmentsOf").mockReturnValue(
      new Map()
    ),
  ];
  try {
    await body(wireGateHarness(store, spies));
  } finally {
    await resetGateEnv(dir, store, spies);
  }
};

const runBothPushWatchers = async (
  spies: ReturnType<typeof spyOn>[]
): Promise<void> => {
  await pushNewRequestsForOwner(clock());
  const lockSpy = spyOn(memoryLock, "isLocked").mockReturnValue(true);
  spies.push(lockSpy);
  await pushNewRequestsIfChanged();
  lockSpy.mockReturnValue(false);
};

const submitAndGate = async (
  store: AgentService,
  deadlineMs?: number
): Promise<string> => {
  const { id } = await submitUrgentCard(deadlineMs);
  setSystemTime(new Date(clock().getTime() + SECOND));
  await checkPendingOwnerRequests(store, clock());
  return id;
};

const readVisibilitySnapshot = async (
  id: string
): Promise<{ inInbox: boolean; inThread: boolean }> => {
  const inbox = requireFull(
    await readPendingOwnerRequests(PAGE_LIMIT, { his: true })
  );
  const thread = requireFull(await readLifeConversation());
  return {
    inInbox: inbox.requestsForOwner.some((c) => c.ref === id),
    inThread: thread.items.some((i) => i.kind === "ask" && i.ref === id),
  };
};

describe("urgent-actionable-card-visible-during-bad-moment: visibility", () => {
  it("shows actionable urgent card immediately in inbox and thread without pushing or marking SEEN", async () => {
    await withGateEnv(async ({ pushed, spies, store }) => {
      const id = await submitAndGate(store);
      const card = requireCard(id);
      expect(card.state).toBe("open");
      expect(deliveryOf(card, clock())).toStrictEqual({
        state: "held",
        until: iso(BAD_UNTIL),
        visibleInInbox: true,
      });
      expect(isVisibleToOwner(card, clock())).toBe(true);
      expect(deliveredAtOf(card, clock())).toBe(card.delivered?.at ?? "");
      expect(await readVisibilitySnapshot(id)).toStrictEqual({
        inInbox: true,
        inThread: true,
      });
      await runBothPushWatchers(spies);
      expect(pushed).toStrictEqual([]);
      expect(seenCountNow()).toBe(0);
    });
  });

  it("delivers and sends the surviving later push once the bad moment ends", async () => {
    await withGateEnv(async ({ pushed, setBadUntil, spies, store }) => {
      const id = await submitAndGate(store);
      await runBothPushWatchers(spies);
      setBadUntil(undefined);
      setSystemTime(new Date(BAD_UNTIL + SECOND));
      await checkPendingOwnerRequests(store, clock());
      expect(deliveryOf(requireCard(id), clock())).toStrictEqual({
        state: "delivered",
      });
      await pushNewRequestsForOwner(clock());
      expect(pushed).toHaveLength(1);
      expect(pushed[0]).toMatchObject({ kind: "requestForOwner.new" });
    });
  });
});

describe("urgent-actionable-card-visible-during-bad-moment: hold expiry pending window", () => {
  it("stays visible in inbox and Life thread after badUntil expires before gate reruns without pushing", async () => {
    await withGateEnv(async ({ pushed, setBadUntil, spies, store }) => {
      const id = await submitAndGate(store);
      const heldAt = requireCard(id).delivered?.at ?? "";
      setBadUntil(undefined);
      setSystemTime(new Date(BAD_UNTIL + MIN));
      const pendingCard = requireCard(id);
      await runBothPushWatchers(spies);
      expect({
        deliveredAt: deliveredAtOf(pendingCard, clock()),
        delivery: deliveryOf(pendingCard, clock()),
        pushedCount: pushed.length,
        seenCount: seenCountNow(),
        visibility: await readVisibilitySnapshot(id),
        visible: isVisibleToOwner(pendingCard, clock()),
      }).toStrictEqual({
        deliveredAt: heldAt,
        delivery: { state: "pending", visibleInInbox: true },
        pushedCount: 0,
        seenCount: 0,
        visibility: { inInbox: true, inThread: true },
        visible: true,
      });
    });
  });
});

describe("urgent-actionable-card-visible-during-bad-moment: answer and retry", () => {
  it("answering during the bad moment suppresses the later push", async () => {
    await withGateEnv(async ({ pushed, setBadUntil, store }) => {
      const id = await submitAndGate(store);
      await answerSubmittedRequest(id, ["yes"], undefined, {
        now: clock(),
        via: "connector",
      });
      expect(requireCard(id).state).toBe("answered");
      setBadUntil(undefined);
      setSystemTime(new Date(BAD_UNTIL + SECOND));
      await checkPendingOwnerRequests(store, clock());
      await pushNewRequestsForOwner(clock());
      expect(pushed).toStrictEqual([]);
    });
  });
});

describe("urgent-actionable-card-visible-during-bad-moment: policy boundaries", () => {
  it("normal importance and quiet instructions stay held and hidden during a bad moment", async () => {
    await withGateEnv(async ({ store }) => {
      const normalId = await submitAndGate(
        store,
        BASE.getTime() + LONG_DEADLINE_DAYS * DAY
      );
      expect(requireCard(normalId).state).toBe("held");
      appendOwnerInstruction({
        effect: "quiet",
        said: "Stay quiet",
        scope: "all",
        text: "Stay quiet",
      });
      const quietId = await submitAndGate(
        store,
        BASE.getTime() + LONG_DEADLINE_DAYS * DAY
      );
      expect(requireCard(quietId).state).toBe("held");
      expect(requireCard(quietId).delivered?.rules).toContain("quiet");
    });
  });

  it("batch instructions and deadline boundaries keep existing gate policy intact", async () => {
    await withGateEnv(async ({ store }) => {
      appendOwnerInstruction({
        effect: "batch",
        said: "Batch at 18:00",
        scope: "all",
        text: "Batch at 18:00",
        times: ["18:00"],
      });
      const batchId = await submitAndGate(
        store,
        BASE.getTime() + LONG_DEADLINE_DAYS * DAY
      );
      expect(requireCard(batchId).state).toBe("held");
      expect(requireCard(batchId).delivered?.rules).toContain("batch");
      expect(
        gateVerdictOf({
          badUntil: BAD_UNTIL,
          deadline: iso(BAD_UNTIL - MIN),
          now: BASE,
          readings: URGENT_READINGS,
          wasSentBack: false,
        })
      ).toStrictEqual({ rules: ["urgent"], verdict: "deliver" });
      expect(
        gateVerdictOf({
          badUntil: BAD_UNTIL,
          deadline: iso(BASE.getTime() + NEAR_DEADLINE_HOURS * HOUR),
          now: BASE,
          readings: URGENT_READINGS,
          wasSentBack: false,
        })
      ).toStrictEqual({
        rules: ["bad moment", "deadline near"],
        silent: true,
        verdict: "deliver",
      });
    });
  });
});
