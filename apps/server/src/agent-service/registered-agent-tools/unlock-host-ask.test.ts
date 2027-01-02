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
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import {
  FACE_ID_DEADLINE_MS,
  faceIdRequestOf,
  requestOwnerFaceId,
} from "../../host/owner-requests/face-id-check";
import type { UnlockHost } from "../../host/owner-requests/unlock-host-ask";
import {
  ALREADY_UNLOCKED_WHY,
  askOwnerToUnlockHost,
  unlockRequestOf,
  withdrawOpenUnlockAsks,
  withdrawOpenUnlockAsksIfUnlocked,
} from "../../host/owner-requests/unlock-host-ask";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { VERIFIES_OWNER_ONLY_REFUSAL } from "../../memory/owner-requests/request-submission";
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

/** A Mac locked as `isLocked` says. */
const host = (isLocked: () => boolean | null): UnlockHost => ({
  isMacHost: true,
  readIsLocked: () => Promise.resolve(isLocked()),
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

  test("unavailable, with no card asked: not macOS, or switched off", async () => {
    const before = readAll().size;
    for (const [isMacHost, why] of [
      [false, "macOS only"],
      [true, "Unlock from phone is off."],
    ] as const) {
      const res = await askOwnerToUnlockHost(
        { why: "Finish the build" },
        caller(),
        { ...host(() => true), hasPhone: () => true, isMacHost, waitMs: 10 }
      );
      expect(res.status).toBe("unavailable");
      expect(res.status === "unavailable" && res.why).toContain(why);
    }
    expect(readAll().size).toBe(before);
  });

  test("one asked before: unlocked or still_locked by the lock screen now; declined, withdrawn, expired", async () => {
    let isLocked: boolean | null = true;
    const h = host(() => isLocked);
    const pending = { ref: (await askUnlockCard()).id };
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

  test("its pick needs his phone's verified tap; Mac app is refused directly in answerWithResult; each tool reads only its own cards", async () => {
    const card = await askUnlockCard();
    await expect(
      answerWithResult(
        card.id,
        { cardVersion: card.cardVersion, options: ["unlock"] },
        phone
      )
    ).rejects.toThrow("Confirm on your phone.");
    await expect(
      answerWithResult(
        card.id,
        {
          cardVersion: card.cardVersion,
          options: ["unlock"],
          ownerVerified: true,
        },
        {
          isMacApp: true,
          reader: { clientId: "mac-client", kind: "app" as const },
          report: () => undefined,
        }
      )
    ).rejects.toThrow("Confirm on your phone.");
    expect(readAll().get(card.id)?.answer).toBeUndefined();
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

  test("already unlocked before asking: asks no card, withdraws any stale open unlock card, and returns unlocked at once", async () => {
    const stale = await askUnlockCard();
    const other = await submitOwnerRequest(OWNER_ASKER, {
      context: "Ordinary question",
      deadline: new Date(clock().getTime() + FACE_ID_DEADLINE_MS).toISOString(),
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { icon: "no", id: "no", label: "No" },
      ],
      push: "now",
      question: "Keep this open?",
      recommended: "yes",
      title: "Ordinary card",
    });
    const before = readAll().size;
    const res = await askOwnerToUnlockHost(
      { why: "Click Submit in Chrome" },
      caller(),
      {
        ...host(() => false),
        hasPhone: () => false,
        isOn: () => false,
        waitMs: 5000,
      }
    );
    expect(res).toEqual({ status: "unlocked" });
    expect(readAll().size).toBe(before);
    expect(readAll().get(stale.id)?.withdrawn?.why).toBe(ALREADY_UNLOCKED_WHY);
    expect(readAll().get(other.id)?.withdrawn).toBeUndefined();
  });

  test("unlocked while waiting or before ref resume: withdraws card promptly and returns unlocked; re-lock after withdrawal returns withdrawn", async () => {
    let isLocked: boolean | null = true;
    let nowMs = clock().getTime();
    let polls = 0;
    const pending = await askUnlockCard(new Date(nowMs));

    // Unlocks during the wait loop: withdraws card and returns `unlocked` promptly without waiting out `waitMs`.
    const waited = await askOwnerToUnlockHost({ ref: pending.id }, caller(), {
      ...host(() => isLocked),
      hasPhone: () => true,
      lockPollMs: 1000,
      now: () => new Date(nowMs),
      pollMs: 500,
      sleep: (ms) => {
        polls += 1;
        nowMs += ms;
        if (polls === 2) {
          isLocked = false;
        }
        return Promise.resolve();
      },
      waitMs: 50_000,
    });
    expect(waited).toEqual({ ref: pending.id, status: "unlocked" });
    expect(polls).toBeLessThanOrEqual(3);
    expect(readAll().get(pending.id)?.withdrawn?.why).toBe(
      ALREADY_UNLOCKED_WHY
    );

    // Resuming the already-withdrawn card while still unlocked still reports `unlocked`.
    expect(
      await askOwnerToUnlockHost({ ref: pending.id }, caller(), {
        ...host(() => false),
        hasPhone: () => false,
        waitMs: 0,
      })
    ).toEqual({ ref: pending.id, status: "unlocked" });

    // If the computer re-locked (or lock screen is unreadable) since withdrawal, never claim `unlocked`.
    for (const locked of [true, null] as const) {
      expect(
        await askOwnerToUnlockHost({ ref: pending.id }, caller(), {
          ...host(() => locked),
          hasPhone: () => true,
          waitMs: 0,
        })
      ).toEqual({
        ref: pending.id,
        status: "withdrawn",
        why: ALREADY_UNLOCKED_WHY,
      });
    }

    // Immediate ref resume when still open but computer already unlocked settles in 0 polls, even without a phone.
    const open = await askUnlockCard();
    expect(
      await askOwnerToUnlockHost({ ref: open.id }, caller(), {
        ...host(() => false),
        hasPhone: () => false,
        waitMs: 0,
      })
    ).toEqual({ ref: open.id, status: "unlocked" });
    expect(readAll().get(open.id)?.withdrawn?.why).toBe(ALREADY_UNLOCKED_WHY);
  });

  test("withdrawOpenUnlockAsksIfUnlocked: skips lock read when none open, ignores true/null, withdraws only unlock cards on false", async () => {
    let lockReads = 0;
    const readLocked = (value: boolean | null) => () => {
      lockReads += 1;
      return Promise.resolve(value);
    };

    // No open unlock card: never spawns a lock read.
    expect(await withdrawOpenUnlockAsksIfUnlocked(readLocked(false))).toEqual(
      []
    );
    expect(lockReads).toBe(0);

    const unlockCard = await askUnlockCard();
    const normalCard = await submitOwnerRequest(OWNER_ASKER, {
      context: "Ordinary",
      deadline: new Date(clock().getTime() + FACE_ID_DEADLINE_MS).toISOString(),
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { icon: "no", id: "no", label: "No" },
      ],
      push: "now",
      question: "Ordinary?",
      recommended: "yes",
      title: "Ordinary",
    });

    // Locked or unreadable (`null`): leaves open unlock card untouched.
    expect(await withdrawOpenUnlockAsksIfUnlocked(readLocked(true))).toEqual(
      []
    );
    expect(await withdrawOpenUnlockAsksIfUnlocked(readLocked(null))).toEqual(
      []
    );
    expect(lockReads).toBe(2);
    expect(readAll().get(unlockCard.id)?.withdrawn).toBeUndefined();

    // Unlocked (`false`): withdraws only the unlock card.
    expect(await withdrawOpenUnlockAsksIfUnlocked(readLocked(false))).toEqual([
      unlockCard.id,
    ]);
    expect(readAll().get(unlockCard.id)?.withdrawn?.why).toBe(
      ALREADY_UNLOCKED_WHY
    );
    expect(readAll().get(normalCard.id)?.withdrawn).toBeUndefined();
  });

  test("race guard: phone's verified unlock answer after ALREADY_UNLOCKED_WHY withdrawal settles idempotently; unverified/non-phone/note callers are still refused", async () => {
    const card = await askUnlockCard();
    await withdrawOpenUnlockAsks();
    expect(readAll().get(card.id)?.withdrawn?.why).toBe(ALREADY_UNLOCKED_WHY);

    // Phone's verified single-option unlock answer returns settled result instead of `no_longer_open`.
    const res = await answerWithResult(
      card.id,
      {
        cardVersion: card.cardVersion,
        options: ["unlock"],
        ownerVerified: true,
      },
      phone
    );
    expect(res).toMatchObject({
      changed: { requestForOwner: card.id, state: "withdrawn" },
      ref: card.id,
    });

    // Unverified, non-phone, note-bearing, or decline answers are still refused.
    await expect(
      answerWithResult(
        card.id,
        { cardVersion: card.cardVersion, options: ["unlock"] },
        phone
      )
    ).rejects.toThrow("no longer open");
    await expect(
      answerWithResult(
        card.id,
        {
          cardVersion: card.cardVersion,
          options: ["unlock"],
          ownerVerified: true,
        },
        {
          isMacApp: true,
          reader: { clientId: "mac-client", kind: "app" as const },
          report: () => undefined,
        }
      )
    ).rejects.toThrow("no longer open");
    await expect(
      answerWithResult(
        card.id,
        {
          cardVersion: card.cardVersion,
          note: "extra words",
          options: ["unlock"],
          ownerVerified: true,
        },
        phone
      )
    ).rejects.toThrow("no longer open");
    await expect(
      answerWithResult(
        card.id,
        { cardVersion: card.cardVersion, options: ["decline"] },
        phone
      )
    ).rejects.toThrow("no longer open");
  });
});
