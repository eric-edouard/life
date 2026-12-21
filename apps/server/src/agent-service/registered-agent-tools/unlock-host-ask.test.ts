import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { Caller } from "../../host/connector/tool-call";
import { connectorCallerOf } from "../../host/http/tools/shared-write";
import { submitRequestAtConnector } from "../../host/http/tools/submit-request-for-owner";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import {
  FACE_ID_DEADLINE_MS,
  faceIdRequestOf,
  requestOwnerFaceId,
} from "../../host/owner-requests/face-id-check";
import { readOpenRequestForOwner } from "../../host/owner-requests/inbox";
import type { UnlockHost } from "../../host/owner-requests/unlock-host-ask";
import {
  askOwnerToUnlockHost,
  unlockRequestOf,
} from "../../host/owner-requests/unlock-host-ask";
import { VERIFIES_OWNER_ONLY_REFUSAL } from "../../memory/owner-requests/request-submission";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { register } from "../assignments/assignment-writes";
import { setup as setupAgentService } from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";

// `ask_owner_to_unlock_host`: its card, its refusal on the public submit, each status and each unavailable case.

afterEach(() => {
  for (const f of [OWNER_REQUESTS, CORRECTIONS]) {
    rmSync(f, { force: true });
  }
});

const caller = () =>
  connectorCallerOf({
    can: {
      actsOnHisTurnOnly: false,
      isHisRead: true,
      requiresSaid: false,
      word: "his",
      writesQuietLine: false,
    },
    isBudgeted: false,
    isHisPhone: false,
    reader: { clientId: "claude-client", kind: "app" },
    report: () => undefined,
    server: { mode: "connector" },
  } satisfies Caller);

const phone = {
  isHisPhone: true,
  reader: { clientId: "phone-client", kind: "app" as const },
  report: () => undefined,
};

/** A Mac with Unlock from iPhone on and installed, locked as `isLocked` says. */
const host = (isLocked: () => boolean | null): UnlockHost => ({
  isMacHost: true,
  isSwitchOn: () => true,
  readLock: () => Promise.resolve({ isInstalled: true, isLocked: isLocked() }),
});

const askUnlockCard = async (now = clock()) => {
  const { id } = await submitOwnerRequest(
    OWNER_ASKER,
    unlockRequestOf("Finish the build", "Asked by your agent.", now),
    now,
    undefined,
    { verifiesOwner: true }
  );
  const open = await readOpenRequestForOwner(id);
  return { cardVersion: open.cardVersion, id };
};

describe("ask_owner_to_unlock_host", () => {
  test("its one card: Unlock (verifiesOwner + unlocksHost) or Not now, 10 minutes, pushed now, never on silence", () => {
    const now = new Date("2026-12-21T10:00:00.000Z");
    const card = unlockRequestOf(
      " Finish the build ",
      "Asked by your agent.",
      now
    );
    expect(card).toEqual({
      ask: "Unlock your computer",
      context: "Finish the build\n\nAsked by your agent.",
      deadline: new Date(now.getTime() + FACE_ID_DEADLINE_MS).toISOString(),
      onSilence: null,
      options: [
        {
          id: "unlock",
          label: "Unlock",
          unlocksHost: true,
          verifiesOwner: true,
        },
        { icon: "no", id: "decline", label: "Not now" },
      ],
      push: "now",
      question: "Unlock your computer?",
      recommended: "unlock",
      title: "Unlock your computer",
    });
  });

  test("`unlocksHost` is refused on submit_request_for_owner at both doors, and alone without `verifiesOwner`", async () => {
    const card = unlockRequestOf(
      "Finish the build",
      "Asked by your agent.",
      clock()
    );
    await expect(
      submitRequestAtConnector(caller(), card, undefined)
    ).rejects.toThrow(VERIFIES_OWNER_ONLY_REFUSAL);
    const onlyUnlocks = {
      ...card,
      options: [
        { id: "unlock", label: "Unlock", unlocksHost: true },
        { icon: "no", id: "decline", label: "Not now" },
      ],
    };
    await expect(
      submitRequestAtConnector(caller(), onlyUnlocks, undefined)
    ).rejects.toThrow(VERIFIES_OWNER_ONLY_REFUSAL);
    const res = z
      .object({
        result: z.object({
          content: z.array(z.object({ text: z.string() })),
          isError: z.boolean(),
        }),
      })
      .parse(
        (
          await rpc(await token(), "tools/call", {
            arguments: onlyUnlocks,
            name: "submit_request_for_owner",
          })
        ).json
      );
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0]?.text).toContain("ask_owner_to_unlock_host");

    const { agentService } = setupAgentService();
    const workerId = register(agentService, {
      brief: "Test worker",
      runtime: "fake",
    });
    const row = agentService.db
      .query<{ id: string }, [string]>(
        "select id from assignment where agent_id = ?"
      )
      .get(workerId);
    const assignment = row ? assignmentOf(agentService.db, row.id) : null;
    if (!assignment) {
      throw new Error("no assignment");
    }
    const worker = agentToolCallerOf(
      agentService,
      agentOf(agentService.db, workerId),
      assignment,
      undefined,
      {
        can: {
          actsOnHisTurnOnly: false,
          isHisRead: true,
          requiresSaid: false,
          word: "agent",
          writesQuietLine: false,
        },
        isBudgeted: false,
        isHisPhone: false,
        reader: { clientId: "claude-client", kind: "app" },
        report: () => undefined,
        server: { mode: "connector" },
      }
    );
    await expect(worker.submitRequestForOwner(card)).rejects.toThrow(
      VERIFIES_OWNER_ONLY_REFUSAL
    );

    // Internally, `unlocksHost` still needs `verifiesOwner`.
    await expect(
      submitOwnerRequest(OWNER_ASKER, onlyUnlocks, undefined, undefined, {
        verifiesOwner: true,
      })
    ).rejects.toThrow("an `unlocksHost` option is also `verifiesOwner`");
  });

  test("unavailable, with no card asked: not macOS, his switch off, not installed, not locked, no paired iPhone", async () => {
    const before = readAll().size;
    const ask = (h: UnlockHost, hasPhone = true) =>
      askOwnerToUnlockHost({ why: "Finish the build" }, caller(), {
        ...h,
        hasPhone: () => hasPhone,
        waitMs: 10,
      });
    const locked = host(() => true);
    for (const [h, why, hasPhone] of [
      [{ ...locked, isMacHost: false }, "macOS only", true],
      [
        { ...locked, isSwitchOn: () => false },
        "hasn't turned on Unlock from iPhone",
        true,
      ],
      [
        {
          ...locked,
          readLock: () =>
            Promise.resolve({ isInstalled: false, isLocked: true }),
        },
        "isn't installed",
        true,
      ],
      [host(() => false), "isn't locked now", true],
      [locked, "No paired iPhone", false],
    ] as const) {
      const res = await ask(h, hasPhone);
      expect(res.status).toBe("unavailable");
      expect(res.status === "unavailable" && res.why).toContain(why);
    }
    expect(readAll().size).toBe(before);
  });

  test("pending, then unlocked or still_locked by the lock screen now; declined, withdrawn, expired", async () => {
    let isLocked: boolean | null = true;
    const h = host(() => isLocked);
    const pending = await askOwnerToUnlockHost(
      { why: "Finish the build" },
      caller(),
      {
        ...h,
        hasPhone: () => true,
        sleep: () => Promise.resolve(),
        waitMs: 0,
      }
    );
    expect(pending.status).toBe("pending");
    if (pending.status !== "pending") {
      throw new Error("expected pending");
    }
    const stored = readAll().get(pending.ref);
    expect(stored?.options[0]).toMatchObject({
      unlocksHost: true,
      verifiesOwner: true,
    });

    const open = await readOpenRequestForOwner(pending.ref);
    await answerWithResult(
      pending.ref,
      {
        cardVersion: open.cardVersion,
        options: ["unlock"],
        ownerVerified: true,
      },
      phone
    );
    const resume = () =>
      askOwnerToUnlockHost({ ref: pending.ref }, caller(), {
        ...h,
        hasPhone: () => true,
        waitMs: 0,
      });
    expect(await resume()).toMatchObject({
      ref: pending.ref,
      status: "still_locked",
    });
    // An unreadable lock screen is never taken for unlocked.
    isLocked = null;
    expect(await resume()).toMatchObject({
      ref: pending.ref,
      status: "still_locked",
    });
    isLocked = false;
    expect(await resume()).toMatchObject({
      ref: pending.ref,
      status: "unlocked",
    });

    const declined = await askUnlockCard();
    await answerWithResult(
      declined.id,
      { cardVersion: declined.cardVersion, options: ["decline"] },
      phone
    );
    expect(
      await askOwnerToUnlockHost({ ref: declined.id }, caller(), {
        ...h,
        waitMs: 0,
      })
    ).toMatchObject({ status: "declined" });

    const withdrawn = await askUnlockCard();
    await submitOwnerRequest(OWNER_ASKER, {
      why: "Done without it",
      withdraw: withdrawn.id,
    });
    expect(
      await askOwnerToUnlockHost({ ref: withdrawn.id }, caller(), {
        ...h,
        waitMs: 0,
      })
    ).toMatchObject({ status: "withdrawn", why: "Done without it" });

    const now = clock();
    const expired = await askUnlockCard(now);
    expect(
      await askOwnerToUnlockHost({ ref: expired.id }, caller(), {
        ...h,
        now: () => new Date(now.getTime() + FACE_ID_DEADLINE_MS + 1000),
        waitMs: 0,
      })
    ).toMatchObject({ status: "expired" });
  });

  test("its pick needs his phone's verified tap; each tool reads only its own cards", async () => {
    const card = await askUnlockCard();
    await expect(
      answerWithResult(
        card.id,
        { cardVersion: card.cardVersion, options: ["unlock"] },
        phone
      )
    ).rejects.toThrow("Confirm on your iPhone.");
    await expect(
      requestOwnerFaceId({ ref: card.id }, caller(), { hasPhone: () => true })
    ).rejects.toThrow("is no Face ID check");
    const { id: faceIdRef } = await submitOwnerRequest(
      OWNER_ASKER,
      faceIdRequestOf("Read bank details", "Asked from Ask Life.", clock()),
      undefined,
      undefined,
      { verifiesOwner: true }
    );
    await expect(
      askOwnerToUnlockHost({ ref: faceIdRef }, caller(), {
        ...host(() => true),
        hasPhone: () => true,
      })
    ).rejects.toThrow("is no unlock ask");
  });
});
