import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import {
  agentOf,
  assignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import type { Caller } from "../../host/connector/tool-call";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import {
  FACE_ID_INLINE_GRACE_MS,
  requestOwnerFaceId,
} from "../../host/owner-requests/face-id-check";
import { readOpenRequestForOwner } from "../../host/owner-requests/inbox";
import { askOwnerToUnlockHost } from "../../host/owner-requests/unlock-host-ask";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import {
  seeding,
  setup as setupAgentService,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";

// Amendment 1 of the Face ID plan: a Face ID check asked on a turn typed in his phone's Ask Life streams a `face_id`
// line with its card's ref and holds the card (off his thread, unpushed) for a grace; a spoken ask's pushes at once.

afterEach(() => rmSync(OWNER_REQUESTS, { force: true }));

const phoneCaller: Caller = {
  can: {
    actsOnHisTurnOnly: false,
    isHisRead: true,
    requiresSaid: false,
    word: "his",
    writesQuietLine: false,
  },
  isBudgeted: false,
  isHisPhone: true,
  reader: { clientId: "phone-client", kind: "app" },
  report: () => undefined,
  server: { mode: "connector" },
};

/** The main session's caller on an open turn, its ask typed in his phone's app or not; the lines its phone hears. */
function mainCallerOf(isInApp: boolean) {
  const { agentService } = setupAgentService();
  const { db } = agentService;
  const mainId = register(agentService, { brief: "Main", runtime: "fake" });
  const write = seeding(db);
  write.run("update agent set role = 'main' where id = ?", [mainId]);
  write.run(
    "insert into turn (agent_id, assignment_id, started_at, cause) select agent_id, id, ?, 'event' from assignment where agent_id = ?",
    [clock().toISOString(), mainId]
  );
  const row = db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ?"
    )
    .get(mainId);
  const s = row ? assignmentOf(db, row.id) : null;
  const turn = openTurn(db, mainId);
  if (!(s && turn)) {
    throw new Error("missing assignment or turn");
  }
  const lines: MainSessionLine[] = [];
  turnsIn(db).set(turn.id, {
    acts: [],
    entry: 1,
    followUps: new Map(),
    isInApp,
    isTap: false,
    say: (l) => {
      lines.push(l);
    },
    words: [],
  });
  const caller = agentToolCallerOf(
    agentService,
    agentOf(db, mainId),
    s,
    turn,
    phoneCaller
  );
  return { caller, lines };
}

const fakeClock = () => {
  // From the real clock: the card's ask and grace are stamped by it.
  let ms = clock().getTime();
  return {
    advance: (by: number) => {
      ms += by;
    },
    now: () => new Date(ms),
  };
};

test("a phone Ask Life turn streams the face_id line with its ref and holds the push inside the grace", async () => {
  const { caller, lines } = mainCallerOf(true);
  const fake = fakeClock();
  const seen: string[] = [];
  const result = await requestOwnerFaceId({ why: "Read my passport" }, caller, {
    hasPhone: () => true,
    now: fake.now,
    pollMs: 1000,
    sleep: (ms) => {
      const ref = lines.find((l) => l.kind === "face_id");
      const d =
        ref?.kind === "face_id"
          ? readSubmittedRequestById(ref.ref, fake.now())
          : undefined;
      if (d) {
        seen.push(deliveryOf(d, fake.now()).state);
      }
      fake.advance(ms);
      return Promise.resolve();
    },
    waitMs: FACE_ID_INLINE_GRACE_MS + 5000,
  });
  expect(result.status).toBe("pending");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ kind: "face_id", ref: result.ref });
  // Held (unseen, unpushed) through the grace, then delivered once with the Face ID rule.
  expect(seen.slice(0, 20).every((s) => s === "held")).toBe(true);
  const d = readSubmittedRequestById(result.ref ?? "", fake.now());
  expect(d?.delivered?.verdict).toBe("deliver");
  expect(d?.delivered?.rules).toEqual(["face id"]);
  expect(d && deliveryOf(d, fake.now()).state).toBe("delivered");
});

test("verified inline inside the grace: never delivered, so never pushed", async () => {
  const { caller, lines } = mainCallerOf(true);
  const fake = fakeClock();
  let isAnswered = false;
  let isInInbox: boolean | undefined;
  const result = await requestOwnerFaceId({ why: "Read my passport" }, caller, {
    hasPhone: () => true,
    now: fake.now,
    pollMs: 1000,
    sleep: async (ms) => {
      fake.advance(ms);
      const line = lines.find((l) => l.kind === "face_id");
      if (!isAnswered && line?.kind === "face_id") {
        isAnswered = true;
        // Held off his inbox: the phone answers with the line's own card version.
        isInInbox = await readOpenRequestForOwner(line.ref).then(
          () => true,
          () => false
        );
        await answerWithResult(
          line.ref,
          {
            cardVersion: line.cardVersion,
            options: ["confirm"],
            ownerVerified: true,
          },
          {
            isHisPhone: true,
            reader: phoneCaller.reader,
            report: () => undefined,
          }
        );
      }
    },
    waitMs: FACE_ID_INLINE_GRACE_MS + 5000,
  });
  expect(result.status).toBe("verified");
  expect(isInInbox).toBe(false);
  expect(lines).toHaveLength(1);
  const d = readSubmittedRequestById(result.ref ?? "", fake.now());
  expect(d?.delivered?.verdict).toBe("hold");
});

test("a spoken ask's check streams no line and is delivered at once", async () => {
  const { caller, lines } = mainCallerOf(false);
  const fake = fakeClock();
  const result = await requestOwnerFaceId({ why: "Read my passport" }, caller, {
    hasPhone: () => true,
    now: fake.now,
    pollMs: 10,
    sleep: (ms) => {
      fake.advance(ms);
      return Promise.resolve();
    },
    waitMs: 20,
  });
  expect(result.status).toBe("pending");
  expect(lines).toEqual([]);
  const d = readSubmittedRequestById(result.ref ?? "", fake.now());
  expect(d?.delivered?.verdict).toBe("deliver");
  expect(d && deliveryOf(d, fake.now()).state).toBe("delivered");
});

test("the held card refuses every answer but his iPhone's verified one", async () => {
  const { caller, lines } = mainCallerOf(true);
  const fake = fakeClock();
  const answers: (() => Promise<unknown>)[] = [];
  await requestOwnerFaceId({ why: "Read my passport" }, caller, {
    hasPhone: () => true,
    now: fake.now,
    pollMs: 1000,
    sleep: (ms) => {
      fake.advance(ms);
      return Promise.resolve();
    },
    waitMs: 1000,
  });
  const line = lines[0];
  if (line?.kind !== "face_id") {
    throw new Error("no face_id line");
  }
  const { cardVersion, ref } = line;
  const asked = {
    cardVersion,
    options: ["confirm"],
    ownerVerified: true as const,
  };
  answers.push(
    // His other token (claude.ai, the Mac) with ownerVerified.
    () =>
      answerWithResult(ref, asked, {
        isHisPhone: false,
        reader: { clientId: "claude-client", kind: "app" },
        report: () => undefined,
      }),
    // An agent or a session writing the answer directly.
    () =>
      answerSubmittedRequest(ref, ["confirm"], undefined, {
        version: { named: cardVersion, shown: cardVersion },
        via: "connector",
      }),
    // His phone without the check.
    () =>
      answerWithResult(
        ref,
        { cardVersion, options: ["confirm"] },
        {
          isHisPhone: true,
          reader: phoneCaller.reader,
          report: () => undefined,
        }
      )
  );
  for (const answer of answers) {
    await expect(answer()).rejects.toThrow("Confirm on your iPhone.");
  }
  expect(readSubmittedRequestById(ref, fake.now())?.state).toBe("held");
});

test("an unlock ask on a phone Ask Life turn is never held inline: no face_id line, delivered at once", async () => {
  const { caller, lines } = mainCallerOf(true);
  const result = await askOwnerToUnlockHost(
    { why: "Finish the build" },
    caller,
    {
      hasPhone: () => true,
      isMacHost: true,
      isSwitchOn: () => true,
      readLock: () => Promise.resolve({ isInstalled: true, isLocked: true }),
      sleep: () => Promise.resolve(),
      waitMs: 0,
    }
  );
  expect(result.status).toBe("pending");
  expect(lines).toEqual([]);
  const d = readSubmittedRequestById(
    result.status === "pending" ? result.ref : "",
    clock()
  );
  expect(d?.delivered?.verdict).toBe("deliver");
  expect(d && deliveryOf(d, clock()).state).toBe("delivered");
});
