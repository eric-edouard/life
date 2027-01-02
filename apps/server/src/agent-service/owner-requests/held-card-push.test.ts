import { describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, HOUR, iso, MIN, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_DATA_DIR } from "../../core/paths";
import { SETTINGS, settings, writeSettings } from "../../core/settings";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import { readPendingOwnerRequests } from "../../host/open-requests/open-requests";
import {
  pushNewRequestsForOwner,
  pushNewRequestsIfChanged,
  SEEN,
} from "../../host/owner-requests/owner-request-push";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  deliveredAtOf,
  deliveryOf,
  FACE_ID_INLINE,
  STANDING_SEND,
  isVisibleToOwner,
} from "../../memory/owner-requests/owner-request-delivery";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import { settledBetween } from "../../memory/owner-requests/submitted-request-windows";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore, writing } from "../store/agent-service-writes";
import { seeding, startMainTurn } from "../test-support/test-agent-service";
import { checkPendingOwnerRequests } from "./gate";

const requestAssignments: typeof import("../../agent-service-reads/owner-request-assignment-reads") =
  await import("../../agent-service-reads/owner-request-assignment-reads");
const ownerState: typeof import("../../host/owner-requests/owner-state") =
  await import("../../host/owner-requests/owner-state");
const backgroundWrites: typeof import("../../memory/needs-owner/checked-background-writes") =
  await import("../../memory/needs-owner/checked-background-writes");
const memoryLock: typeof import("../../memory/store/memory-lock") =
  await import("../../memory/store/memory-lock");
const voiceServerPush: typeof import("../../phone-push/voice-server-push") =
  await import("../../phone-push/voice-server-push");

// The gate's tick on a real store: a hold delays a card's push alone. The card is in the open requests and thread from the first
// look (#3072, D06, once for urgent cards only), its push survives a sleeping computer, and his words and level act on
// cards already waiting.

const BASE: Date = new Date("2026-12-10T10:00:00.000Z");
const BAD_WINDOW_MIN = 15;
const BAD_UNTIL: number = BASE.getTime() + BAD_WINDOW_MIN * MIN;
const PAGE_LIMIT = 20;

/** His interruption level in the test's own settings; none, the default. */
const setLevel = (minInterruptImpact?: "asked" | "high" | "medium"): void =>
  writeSettings(SETTINGS, {
    ...settings(),
    preferences: minInterruptImpact === undefined ? {} : { minInterruptImpact },
  });

const cleanState = async (): Promise<void> => {
  await Promise.all([
    rm(OWNER_REQUESTS, { force: true }),
    rm(INSTRUCTIONS, { force: true }),
    rm(SEEN, { force: true }),
  ]);
  setLevel();
};

const submitCard = (
  push: SubmittedRequestForOwner["push"],
  dueInHours: number,
  more: object = {}
): Promise<{ id: string }> =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_000000000001",
      ask: "Confirm the made-up wire",
      context: "A made-up bank wire requested today.",
      deadline: iso(clock().getTime() + dueInHours * HOUR),
      options: [
        { id: "yes", label: "Approve" },
        { id: "drop", label: "Drop" },
      ],
      question: `Approve the made-up wire ${clock().getTime()}?`,
      ...(push ? { push } : {}),
      recommended: "yes",
      title: "Wire approval",
      ...more,
    },
    clock(),
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat: "made-up-chat",
        text: "Approved.",
        to: "Print Shop",
      }),
    // As every agent's card is: the gate reads it, where a paired app's is delivered as it is asked.
    {
      assignment: "asg_000000000001",
      resolveReviewFiles: () => Promise.resolve([PROOF]),
    }
  );

const PROOF = {
  id: `file_${"a".repeat(64)}`,
  mime: "image/png",
  name: "proof.png",
  sha256: "a".repeat(64),
  size: 1,
} as const;
/** What makes a card a message draft that carries a file to check. */
const PROOF_DRAFT = {
  draft: { channel: "whatsapp", text: "Approved.", to: "Print Shop" },
  options: [
    { id: "yes", label: "Send", outgoing: true },
    { id: "drop", label: "Drop" },
  ],
  reviewFiles: [{ name: "proof.png", path: "/made-up/proof.png" }],
};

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
  spies: { mockRestore: () => void }[];
  store: AgentService;
}

const wireGateHarness = (
  store: AgentService,
  spies: { mockRestore: () => void }[]
): GateHarness => {
  let badUntil: number | undefined;
  const pushed: unknown[] = [];
  spies.push(
    spyOn(ownerState, "ownerMomentNow").mockImplementation(() =>
      Promise.resolve({
        ...(badUntil === undefined ? {} : { badUntil }),
        line: badUntil === undefined ? "available" : "in a Focus mode",
      })
    ),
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
    spies,
    store,
  };
};

const resetGateEnv = async (
  dir: string,
  store: AgentService,
  spies: { mockRestore: () => void }[]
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
  const spies: { mockRestore: () => void }[] = [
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
  spies: { mockRestore: () => void }[]
): Promise<void> => {
  await pushNewRequestsForOwner(clock());
  const lockSpy = spyOn(memoryLock, "isLocked").mockReturnValue(true);
  spies.push(lockSpy);
  await pushNewRequestsIfChanged();
  lockSpy.mockReturnValue(false);
};

const submitAndGate = async (
  store: AgentService,
  push: SubmittedRequestForOwner["push"] = "now",
  dueInHours = 48,
  more: object = {}
): Promise<string> => {
  const { id } = await submitCard(push, dueInHours, more);
  setSystemTime(new Date(clock().getTime() + SECOND));
  await checkPendingOwnerRequests(store, clock());
  return id;
};

/** The gate's tick at `at`, then the watcher's look: what reached his phone so far. */
const tickAt = async ({ pushed, store }: GateHarness, at: number) => {
  setSystemTime(new Date(at));
  await checkPendingOwnerRequests(store, clock());
  await pushNewRequestsForOwner(clock());
  return pushed.length;
};

const inHours = (hours: number): number => BASE.getTime() + hours * HOUR;

const tell = (
  effect: "batch" | "interrupt" | "quiet",
  more: { replaces?: string; times?: string[]; until?: string } = {}
) =>
  appendOwnerInstruction({
    effect,
    said: "made up",
    scope: "all",
    text: `made up ${effect}`,
    ...more,
  });

const readVisibilitySnapshot = async (
  id: string
): Promise<{ isListed: boolean; inThread: boolean }> => {
  const pending = requireFull(
    await readPendingOwnerRequests(PAGE_LIMIT, { his: true })
  );
  const thread = requireFull(await readLifeConversation());
  return {
    isListed: pending.requestsForOwner.some((c) => c.ref === id),
    inThread: thread.items.some((i) => i.kind === "ask" && i.ref === id),
  };
};
const SHOWN = { isListed: true, inThread: true };

// The owner, 28 Dec 2026, of a card that came while it worked: "it would not even show up in the UI, it would wait for you
// to be done with your work".
describe("card-waits-for-the-main-session: a worker's card stays out of his thread while the main session answers him", () => {
  it("shows and pushes once, when the turn is over; the requests list has it throughout", async () => {
    await withGateEnv(async (h) => {
      const turn = startMainTurn(h.store);
      const id = await submitAndGate(h.store);
      expect(await tickAt(h, BASE.getTime() + MIN)).toBe(0);
      expect(await readVisibilitySnapshot(id)).toEqual({
        inThread: false,
        isListed: true,
      });
      turn.end();
      expect(await tickAt(h, BASE.getTime() + 2 * MIN)).toBe(1);
      expect(await readVisibilitySnapshot(id)).toEqual(SHOWN);
      expect(await tickAt(h, BASE.getTime() + 3 * MIN)).toBe(1);
    });
  });

  it("a turn over 10 minutes holds it no longer", async () => {
    await withGateEnv(async (h) => {
      startMainTurn(h.store);
      const id = await submitAndGate(h.store);
      expect(await tickAt(h, BASE.getTime() + 9 * MIN)).toBe(0);
      expect(await tickAt(h, BASE.getTime() + 10 * MIN)).toBe(1);
      expect(await readVisibilitySnapshot(id)).toEqual(SHOWN);
    });
  });

  it("another agent's running turn holds nothing", async () => {
    await withGateEnv(async (h) => {
      startMainTurn(h.store);
      seeding(h.store.db).run("update agent set role = null");
      await submitAndGate(h.store);
      expect(await tickAt(h, BASE.getTime() + MIN)).toBe(1);
    });
  });

  it("never waits: due within 10 minutes, under his interrupt, the main session's own", async () => {
    await withGateEnv(async (h) => {
      startMainTurn(h.store);
      const id = await submitAndGate(h.store, "now", 1 / 6);
      expect(await readVisibilitySnapshot(id)).toEqual(SHOWN);
    });
    await withGateEnv(async (h) => {
      startMainTurn(h.store);
      tell("interrupt");
      const id = await submitAndGate(h.store);
      expect(await readVisibilitySnapshot(id)).toEqual(SHOWN);
    });
    await withGateEnv(async (h) => {
      const { agent } = startMainTurn(h.store);
      const id = await submitAndGate(h.store, "now", 48, { agent });
      expect(await readVisibilitySnapshot(id)).toEqual(SHOWN);
    });
  });
});

// The owner, 28 Dec 2026: he answered one card, the agent then replaced its older one, and nothing told him.
describe("own-replacement: a card an agent replaces by itself shows at once, its push the gate's", () => {
  /** Alerts sent by the next tick; his phone is also told to take the old card's notification away. */
  const alertsAfter = async (h: GateHarness) => {
    await tickAt(h, inHours(1) + MIN);
    expect(h.pushed).toContainEqual(
      expect.objectContaining({ kind: "requestsForOwner.removed" })
    );
    return h.pushed.filter((p) => JSON.stringify(p).includes(".new")).length;
  };
  const replaceAfterAnswer = async (
    h: GateHarness,
    push: SubmittedRequestForOwner["push"],
    more: object = {}
  ) => {
    const old = await submitAndGate(h.store, "now", 48, more);
    expect(await tickAt(h, inHours(1))).toBe(1);
    h.spies.push(
      spyOn(requestAssignments, "requestAssignmentsOf").mockImplementation(
        (_db, cards) => new Map(cards.map((c) => [c.id, "asg_000000000001"]))
      )
    );
    writing(h.store.db, () =>
      h.store.db.run(
        "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values ('agt_000000000001', 'asg_000000000001', 'answer', ?1, ?1)",
        [iso(clock().getTime())]
      )
    );
    const { id } = await submitCard(push, 48, {
      ...more,
      changed: ["condition"],
      revises: old,
    });
    expect(requireCard(old).withdrawn?.replacedBy).toBe(id);
    // Before the gate's next look: a thread read stops short of its own instant.
    setSystemTime(new Date(clock().getTime() + SECOND));
    expect(isVisibleToOwner(requireCard(id), clock())).toBe(true);
    expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
    return id;
  };

  it("pushes after his answer, even at Only what I ask", async () => {
    // A draft's replacement keeps the old card's `at`: the gate still sees the turn it was asked in.
    for (const more of [{}, PROOF_DRAFT]) {
      for (const level of ["medium", "asked"] as const) {
        await withGateEnv(async (h) => {
          const id = await replaceAfterAnswer(h, "good_moment", more);
          setLevel(level);
          expect(await alertsAfter(h)).toBe(2);
          expect(requireCard(id).delivered).toMatchObject({
            verdict: "deliver",
          });
        });
      }
    }
  });

  it("a plain card replaced before the gate's first look keeps its own turn: his quiet over, it pushes at Only what I ask", async () => {
    await withGateEnv(async (h) => {
      setLevel("asked");
      const turnEndsAt = inHours(0) + MIN;
      h.spies.push(
        spyOn(requestAssignments, "requestAssignmentsOf").mockImplementation(
          (_db, cards) => new Map(cards.map((c) => [c.id, "asg_000000000001"]))
        )
      );
      writing(h.store.db, () =>
        h.store.db.run(
          "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at) values ('agt_000000000001', 'asg_000000000001', 'answer', ?1, ?1, ?2)",
          [iso(clock().getTime()), iso(turnEndsAt)]
        )
      );
      const old = await submitCard("now", 48);
      await submitCard("now", 48, { changed: ["condition"], revises: old.id });
      tell("quiet", { until: iso(inHours(1)) });
      expect(await tickAt(h, turnEndsAt + MIN)).toBe(0);
      expect(await tickAt(h, inHours(2))).toBe(1);
    });
  });

  it("asked `none`, or under his quiet, it does not push", async () => {
    await withGateEnv(async (h) => {
      await replaceAfterAnswer(h, "none");
      expect(await alertsAfter(h)).toBe(1);
    });
    await withGateEnv(async (h) => {
      const id = await replaceAfterAnswer(h, "now");
      tell("quiet");
      expect(await alertsAfter(h)).toBe(1);
      expect(requireCard(id).delivered).toMatchObject({ verdict: "hold" });
    });
  });

  it("does not wake its own agent about the card it replaced", async () => {
    await withGateEnv(async (h) => {
      const id = await replaceAfterAnswer(h, "now");
      const all = agentQuestionsNow(clock());
      expect(all.some((d) => d.id === id)).toBe(true);
      expect(
        settledBetween(all, BASE, new Date(clock().getTime() + HOUR))
      ).toStrictEqual([]);
    });
  });
});

describe("held-card-shows: every hold delays the push, never the card", () => {
  for (const [name, rule, hold] of [
    [
      "a bad moment",
      "bad moment",
      (h: GateHarness) => h.setBadUntil(BAD_UNTIL),
    ],
    ["his quiet", "quiet", () => tell("quiet")],
    ["his batch moment", "batch", () => tell("batch", { times: ["23:00"] })],
    ["Urgent only", "urgent only", () => setLevel("high")],
    ["Only what I ask", "only what he asks", () => setLevel("asked")],
  ] as const) {
    it(`${name}: in the open requests and thread at once, answerable, not pushed nor marked seen`, async () => {
      await withGateEnv(async (h) => {
        hold(h);
        const id = await submitAndGate(h.store, "good_moment");
        const card = requireCard(id);
        expect(card.delivered).toMatchObject({
          rules: [rule],
          verdict: "hold",
        });
        expect(card.state).toBe("open");
        expect(deliveryOf(card, clock())).toMatchObject({
          state: "held",
          visibleInLife: true,
        });
        expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
        await runBothPushWatchers(h.spies);
        expect(h.pushed).toStrictEqual([]);
        expect(seenCountNow()).toBe(0);
        await answerSubmittedRequest(id, ["yes"], undefined, {
          now: clock(),
          via: "connector",
        });
        h.setBadUntil(undefined);
        expect(await tickAt(h, inHours(20))).toBe(0);
      });
    });
  }

  it("a card at `none` lands in the open requests with no push, ever", async () => {
    await withGateEnv(async (h) => {
      const id = await submitAndGate(h.store, "none");
      expect(await tickAt(h, inHours(1))).toBe(0);
      expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
      setLevel("high");
      expect(await tickAt(h, inHours(2))).toBe(0);
    });
  });

  it("only-what-i-ask: an urgent card never pushes, not when a bad moment ends nor near its deadline, and stays visible", async () => {
    await withGateEnv(async (h) => {
      setLevel("asked");
      h.setBadUntil(BAD_UNTIL);
      const id = await submitAndGate(h.store, "now", 8);
      h.setBadUntil(undefined);
      for (const hours of [1, 5.1, 7.9]) {
        expect(await tickAt(h, inHours(hours))).toBe(0);
        expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
      }
      expect(await tickAt(h, inHours(8) + SECOND)).toBe(0);
      expect(requireCard(id).delivered).toMatchObject({ silent: true });
    });
  });

  it("only-what-i-ask: Life decides lets a waiting card through, and so does his interrupt", async () => {
    for (const free of [() => setLevel("medium"), () => tell("interrupt")]) {
      await withGateEnv(async (h) => {
        setLevel("asked");
        await submitAndGate(h.store);
        expect(await tickAt(h, inHours(1))).toBe(0);
        free();
        expect(await tickAt(h, inHours(1) + SECOND)).toBe(1);
      });
    }
  });
});

describe("held-push-survives: a hold that ended waits for the gate", () => {
  it("pushes once the bad moment ends, and stays visible between its end and the gate's look", async () => {
    await withGateEnv(async (h) => {
      h.setBadUntil(BAD_UNTIL);
      const id = await submitAndGate(h.store);
      h.setBadUntil(undefined);
      setSystemTime(new Date(BAD_UNTIL + SECOND));
      expect(deliveryOf(requireCard(id), clock())).toStrictEqual({
        state: "pending",
        visibleInLife: true,
      });
      await runBothPushWatchers(h.spies);
      expect(h.pushed).toStrictEqual([]);
      expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
      expect(await tickAt(h, BAD_UNTIL + 5 * SECOND)).toBe(1);
      expect(h.pushed[0]).toMatchObject({ kind: "requestForOwner.new" });
      expect(await tickAt(h, BAD_UNTIL + MIN)).toBe(1);
    });
  });

  it("the gate stopped across a hold's end, for hours: the push still goes out", async () => {
    await withGateEnv(async (h) => {
      h.setBadUntil(BAD_UNTIL);
      await submitAndGate(h.store);
      h.setBadUntil(undefined);
      setSystemTime(new Date(inHours(9)));
      await runBothPushWatchers(h.spies);
      expect(h.pushed).toStrictEqual([]);
      expect(await tickAt(h, inHours(9) + SECOND)).toBe(1);
    });
  });

  it("the gate stopped since the ask: the card shows after 10 minutes, its push still goes out", async () => {
    await withGateEnv(async (h) => {
      const { id } = await submitCard("now", 48);
      setSystemTime(new Date(inHours(3)));
      await runBothPushWatchers(h.spies);
      expect(h.pushed).toStrictEqual([]);
      expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
      expect(await tickAt(h, inHours(3) + SECOND)).toBe(1);
      expect(deliveredAtOf(requireCard(id))).toBe(
        iso(BASE.getTime() + 10 * MIN)
      );
    });
  });

  it("read after its deadline, a card still open is delivered silently", async () => {
    await withGateEnv(async (h) => {
      h.setBadUntil(BAD_UNTIL);
      const id = await submitAndGate(h.store, "now", 6);
      h.setBadUntil(undefined);
      expect(await tickAt(h, inHours(7))).toBe(0);
      expect(requireCard(id).delivered).toMatchObject({
        rules: ["deadline passed: no push"],
        silent: true,
      });
    });
  });

  it("at the deadline's margin the push goes out in a bad moment, a real push", async () => {
    await withGateEnv(async (h) => {
      h.setBadUntil(inHours(20));
      const id = await submitAndGate(h.store, "good_moment", 8);
      expect(await tickAt(h, inHours(4.9))).toBe(0);
      expect(await tickAt(h, inHours(5) + SECOND)).toBe(1);
      expect(deliveryOf(requireCard(id))).toStrictEqual({ state: "delivered" });
      expect(h.pushed[0]).toMatchObject({ level: "time-sensitive" });
    });
  });

  it("a three-day event hides nothing and still pushes at 12 h, a Focus read again every 15 minutes too; the card keeps its first time", async () => {
    await withGateEnv(async (h) => {
      h.setBadUntil(inHours(72));
      const id = await submitAndGate(h.store, "good_moment", 96);
      const shownAt = deliveredAtOf(requireCard(id));
      expect(await tickAt(h, inHours(11.9))).toBe(0);
      expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
      expect(await tickAt(h, inHours(12.1))).toBe(1);
      expect(deliveredAtOf(requireCard(id))).toBe(shownAt);
    });
    await withGateEnv(async (h) => {
      h.setBadUntil(BAD_UNTIL);
      const id = await submitAndGate(h.store, "good_moment", 96);
      const shownAt = deliveredAtOf(requireCard(id));
      let at = BAD_UNTIL;
      while (at < inHours(12)) {
        h.setBadUntil(at + BAD_WINDOW_MIN * MIN);
        expect(await tickAt(h, at)).toBe(0);
        expect(deliveredAtOf(requireCard(id))).toBe(shownAt);
        at += BAD_WINDOW_MIN * MIN;
      }
      h.setBadUntil(at + BAD_WINDOW_MIN * MIN);
      expect(await tickAt(h, inHours(12.1))).toBe(1);
      expect(deliveredAtOf(requireCard(id))).toBe(shownAt);
    });
  });
});

describe("held-card-follows-his-words: what he says acts on cards already waiting", () => {
  it("goblin stops a waiting push, castle releases it", async () => {
    await withGateEnv(async (h) => {
      h.setBadUntil(BAD_UNTIL);
      const id = await submitAndGate(h.store);
      h.setBadUntil(undefined);
      const goblin = tell("quiet");
      // Heard while the bad moment still held it.
      expect(await tickAt(h, BASE.getTime() + 5 * MIN)).toBe(0);
      expect(requireCard(id).delivered?.rules).toStrictEqual(["quiet"]);
      expect(await tickAt(h, inHours(3))).toBe(0);
      tell("quiet", { replaces: goblin.id, until: "now" });
      expect(await tickAt(h, inHours(3) + SECOND)).toBe(1);
    });
  });

  it("castle is not missed when neither the verdict nor its retry could be written: the next tick reads the card again", async () => {
    await withGateEnv(async (h) => {
      const goblin = tell("quiet");
      const id = await submitAndGate(h.store);
      expect(requireCard(id).delivered?.rules).toStrictEqual(["quiet"]);
      tell("quiet", { replaces: goblin.id, until: "now" });
      const failing = spyOn(
        backgroundWrites,
        "recordDeliveredIfPending"
      ).mockRejectedValue(new Error("made-up busy lock"));
      expect(await tickAt(h, inHours(1))).toBe(0);
      expect(failing).toHaveBeenCalledTimes(2);
      failing.mockRestore();
      expect(await tickAt(h, inHours(1) + SECOND)).toBe(1);
    });
  });

  it("a card he edited by hand before the gate read it, with no verdict line, is never read by the gate again nor pushed", async () => {
    await withGateEnv(async (h) => {
      const { id } = await submitCard("now", 48);
      appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
        {
          at: iso(BASE.getTime()),
          bubblesByOwner: [0],
          draft: {
            channel: "whatsapp",
            chat: "15500011122@s.whatsapp.net",
            styleDigest: "none",
            text: "Made-up words of his",
            to: "Kit",
          },
          id,
          kind: "draft-edited",
          schemaVersion: OWNER_REQUESTS_VERSION,
        },
      ]);
      const write = spyOn(backgroundWrites, "recordDeliveredIfPending");
      h.spies.push(write);
      expect(await tickAt(h, inHours(1))).toBe(0);
      expect(await tickAt(h, inHours(1) + SECOND)).toBe(0);
      expect(write).not.toHaveBeenCalled();
      expect(isVisibleToOwner(requireCard(id))).toBe(true);
    });
  });

  it("a quiet with an end releases the push at its end; without one it holds past the deadline, then no push", async () => {
    await withGateEnv(async (h) => {
      tell("quiet", { until: iso(inHours(4)) });
      await submitAndGate(h.store);
      expect(await tickAt(h, inHours(3.9))).toBe(0);
      expect(await tickAt(h, inHours(4) + SECOND)).toBe(1);
    });
    await withGateEnv(async (h) => {
      tell("quiet");
      const id = await submitAndGate(h.store, "now", 6);
      expect(await tickAt(h, inHours(5.9))).toBe(0);
      expect(await readVisibilitySnapshot(id)).toStrictEqual(SHOWN);
      expect(await tickAt(h, inHours(6.1))).toBe(0);
      expect(requireCard(id).delivered?.silent).toBe(true);
    });
  });

  it("his interrupt pushes a card already held, time-sensitive", async () => {
    await withGateEnv(async (h) => {
      setLevel("high");
      h.setBadUntil(inHours(20));
      await submitAndGate(h.store, "good_moment");
      expect(await tickAt(h, inHours(1))).toBe(0);
      tell("interrupt");
      expect(await tickAt(h, inHours(1) + SECOND)).toBe(1);
      expect(h.pushed[0]).toMatchObject({ level: "time-sensitive" });
    });
  });

  it("a changed level reads held cards again, both ways; one unchanged writes and reads nothing", async () => {
    await withGateEnv(async (h) => {
      setLevel("high");
      const id = await submitAndGate(h.store, "good_moment");
      const line = requireCard(id).delivered;
      expect(line).toMatchObject({
        rules: ["urgent only"],
        until: iso(inHours(45)),
      });
      expect(await tickAt(h, inHours(1))).toBe(0);
      expect(requireCard(id).delivered).toStrictEqual(line);
      setLevel("medium");
      expect(await tickAt(h, inHours(2))).toBe(1);
    });
    await withGateEnv(async (h) => {
      h.setBadUntil(BAD_UNTIL);
      const id = await submitAndGate(h.store, "good_moment");
      setLevel("high");
      h.setBadUntil(undefined);
      expect(await tickAt(h, inHours(0.1))).toBe(0);
      expect(requireCard(id).delivered?.rules).toStrictEqual(["urgent only"]);
      expect(await tickAt(h, inHours(1))).toBe(0);
    });
  });

  it("a batch moment that comes pushes the card once, never held for the next", async () => {
    await withGateEnv(async (h) => {
      tell("batch", { times: ["23:00"] });
      const id = await submitAndGate(h.store);
      const until = Date.parse(requireCard(id).delivered?.until ?? "");
      expect(await tickAt(h, until - MIN)).toBe(0);
      expect(await tickAt(h, until + SECOND)).toBe(1);
    });
  });
});

describe("sensitive-person-draft: his words on a person reach a draft into their chat that no matter holds", () => {
  it("is never pushed, by the gate nor the watcher; one into another chat is", async () => {
    const file = join(OWNER_DATA_DIR, "truth", "people.yaml");
    const people = await readFile(file, "utf-8");
    await writeFile(
      file,
      `${people}    handles: { whatsapp: ["+10000000001"] }\n`
    );
    try {
      await withGateEnv(async (h) => {
        appendOwnerInstruction({
          about: "person:test-ana",
          effect: "sensitive",
          said: "made up",
          scope: "made up",
          text: "made up",
        });
        const submitDraft = (chat: string) => {
          const draft = {
            channel: "whatsapp",
            styleDigest: "none",
            text: "See you at seven",
            to: "Made-up chat",
          };
          return submitOwnerRequest(
            "agent_service",
            {
              agent: "agt_000000000001",
              ask: "Send the made-up reply",
              context: "A made-up reply.",
              deadline: iso(inHours(48)),
              draft,
              options: [
                { id: "send", label: "Send it", outgoing: true },
                { id: "skip", label: "Skip" },
              ],
              push: "now",
              question: `Send it to ${chat}?`,
              recommended: "send",
              title: "Made-up reply",
            },
            clock(),
            () => Promise.resolve({ ...draft, chat }),
            { assignment: "asg_000000000001" }
          );
        };
        const { id } = await submitDraft("10000000001@s.whatsapp.net");
        expect(await tickAt(h, inHours(0) + SECOND)).toBe(0);
        expect(deliveryOf(requireCard(id))).toEqual({
          silent: true,
          state: "delivered",
        });
        await submitDraft("10000000002@s.whatsapp.net");
        expect(await tickAt(h, inHours(0) + 2 * SECOND)).toBe(1);
      });
    } finally {
      await writeFile(file, people);
    }
  });
});

describe("follow-up-under-quiet: a card that follows what he just did", () => {
  const asFollowUp = async (body: (h: GateHarness) => Promise<void>) =>
    await withGateEnv(async (h) => {
      const owners = spyOn(
        requestAssignments,
        "requestAssignmentsOf"
      ).mockImplementation(
        (_db, cards) => new Map(cards.map((c) => [c.id, "asg_x"]))
      );
      writing(h.store.db, () =>
        h.store.db.run(
          "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values ('agt_x', 'asg_x', 'answer', ?1, ?1)",
          [iso(inHours(-1))]
        )
      );
      h.spies.push(owners);
      await body(h);
    });

  it("pushes at Urgent only and in a bad moment; his quiet still holds it", async () => {
    await asFollowUp(async (h) => {
      setLevel("high");
      h.setBadUntil(inHours(2));
      const id = await submitAndGate(h.store, "good_moment");
      expect(requireCard(id).delivered?.rules).toStrictEqual(["follow-up"]);
      expect(await tickAt(h, inHours(0.1))).toBe(1);
    });
    await asFollowUp(async (h) => {
      const quiet = tell("quiet");
      await submitAndGate(h.store);
      expect(await tickAt(h, inHours(1))).toBe(0);
      tell("quiet", { replaces: quiet.id, until: "now" });
      expect(await tickAt(h, inHours(1) + SECOND)).toBe(1);
    });
  });
});

describe("standing-send-hold: a worker's card Life sends by itself", () => {
  it("waits for no look while it goes, whatever his words change; one that did not go pushes once, at Only what I ask and under his quiet too", async () => {
    await withGateEnv(async (h) => {
      setLevel("asked");
      const { id } = await submitCard("now", 48);
      const until = BASE.getTime() + MIN;
      recordDelivered(
        id,
        { rules: [STANDING_SEND], until: iso(until), verdict: "hold" },
        clock()
      );
      tell("quiet");
      expect(await tickAt(h, BASE.getTime() + 5 * SECOND)).toBe(0);
      expect(requireCard(id).delivered?.verdict).toBe("hold");
      expect(await tickAt(h, until + SECOND)).toBe(1);
      expect(requireCard(id).delivered?.rules).toStrictEqual([STANDING_SEND]);
      expect(await tickAt(h, until + MIN)).toBe(1);
    });
  });
});

describe("face-id-inline-once: a check his phone confirms inline", () => {
  it("is never shown nor read by the gate while held, whatever his words change; past it, it shows and pushes once", async () => {
    await withGateEnv(async (h) => {
      const { id } = await submitCard("now", 1);
      const until = BASE.getTime() + 20 * SECOND;
      recordDelivered(
        id,
        { rules: [FACE_ID_INLINE], until: iso(until), verdict: "hold" },
        clock()
      );
      tell("batch", { times: ["23:00"] });
      expect(await tickAt(h, BASE.getTime() + 5 * SECOND)).toBe(0);
      expect(requireCard(id).state).toBe("held");
      expect(isVisibleToOwner(requireCard(id))).toBe(false);
      expect(await readVisibilitySnapshot(id)).toStrictEqual({
        isListed: false,
        inThread: false,
      });
      expect(await tickAt(h, until + SECOND)).toBe(1);
      expect(requireCard(id).delivered?.rules).toStrictEqual(["face id"]);
      expect(await tickAt(h, until + MIN)).toBe(1);
    });
  });
});
