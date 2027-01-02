import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import { isHisOwn } from "../../agent-service-reads/wake-policy";
import { MIN } from "../../core/clock";
import { SECRETS } from "../../core/secret";
import { isAutoSignInOn } from "../../core/settings";
import {
  ASK_TOLD,
  MESSAGE_RECEIVED,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_LAPSED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { AUTO_SIGN_IN_CHECK_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import { changeSetting } from "../../host/settings/settings-gate";
import { clearOnePasswordCache } from "../../host/site-sign-in/one-password-vault";
import {
  closeAutoSignInSessions,
  closeOnePasswordSessions,
  enterCodeByHisWord,
  setAutoSignInByHisWord,
  signInAutomatically,
  signInWithOnePasswordByHisWord,
} from "../../host/site-sign-in/sign-in-by-his-word";
import type { SiteSession } from "../../host/site-sign-in/site-sign-in";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { trackActiveTurn, unwatchTurn } from "../agent-turns/active-turns";
import { openAssignment, register } from "../assignments/assignment-writes";
import {
  issueTurnCredential,
  revokeTurnCredential,
} from "../runtimes/session-tool-credentials";
import { writing } from "../store/agent-service-writes";
import { setup as openAgentServiceForTest } from "../test-support/test-agent-service";
import {
  makeVaultFakeOp as makeFakeOp,
  setVaultSiteHook,
  VAULT_ID,
  VAULT_ITEM_ID as ITEM_ID,
  VAULT_OK as OK,
  VAULT_PASSWORD as PASSWORD,
  VAULT_TOKEN as TOKEN,
  vaultAdmittedApp as admittedApp,
  vaultAnswerOf as answerOf,
  vaultAskedSignIn as askedSignIn,
  vaultReq as req,
  vaultTried as tried,
  vaultVersionOf as versionOf,
} from "../test-support/vault-1password-harness";
import {
  autoSignInCheckFetch,
  autoSignInTurnProblemNow,
  isNewReadOnlySignInAsk,
} from "./auto-sign-in-turn";

const SITE = "https://accounts.example.com/login";

/** Classify the event an asker actually receives, including an answer written this instant. */
function polledAsHisAnswer(id: string) {
  const card = readAll().get(id);
  if (!card?.answer) throw new Error("Missing sign-in answer");
  const name = OWNER_REQUEST_ANSWERED;
  const at = Date.parse(card.answer.at);
  const event = pollOwnerRequests(
    name,
    ownerRequestCursorOf(new Date(at)),
    card.asker,
    undefined,
    new Date(at + MIN)
  ).events.find((e) => e.data.id === id);
  if (!event) throw new Error("Missing sign-in event");
  return isHisOwn({ name, payload: JSON.stringify(event.data) });
}

const AutoSignInStatusSchema = z.object({ autoSignIn: z.boolean() });
const MatchesWithWaitingSchema = z.object({
  waiting: z.object({ outcome: z.string(), why: z.string() }).optional(),
});

const fakeSessionOf = (
  overrides: {
    close?: () => Promise<void>;
    enterCode?: () => Promise<{ outcome: "failed" | "signedIn"; why: string }>;
  } = {}
): SiteSession => ({
  approveRedirect: () => Promise.resolve({ outcome: "failed", why: "no" }),
  close: overrides.close ?? (() => Promise.resolve()),
  confirmAccount: () => Promise.resolve(false),
  currentOrigin: () => Promise.resolve("https://accounts.example.com"),
  enterCode:
    overrides.enterCode ??
    (() => Promise.resolve({ outcome: "failed", why: "no" })),
  handleCaptcha: () => Promise.resolve({ outcome: "failed", why: "no" }),
  origin: "https://accounts.example.com",
  page: {
    isClosed: (): boolean => false,
    origin: "https://accounts.example.com",
    send: (): Promise<unknown> => Promise.resolve({}),
    session: "fake-session",
    watchRedirect: () => () => undefined,
  },
});

afterEach(async () => {
  setVaultSiteHook(undefined);
  await setAutoSignInByHisWord(false).catch(() => undefined);
  await closeAutoSignInSessions();
  await closeOnePasswordSessions();
  clearOnePasswordCache();
  rmSync(SECRETS.onePassword, { force: true });
});

describe("Sign in without asking: switch & route admission", () => {
  test("off by default, owner-app route toggles it, change_setting refuses it", async () => {
    expect(isAutoSignInOn()).toBe(false);
    expect(() =>
      changeSetting(
        [{ key: "host.autoSignIn", value: true }],
        "turn it on",
        "tap"
      )
    ).toThrow();

    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    const on = await req(
      app,
      "POST",
      "/vault/1password/auto-sign-in",
      "phone",
      {
        enabled: true,
      }
    );
    expect(on.status).toBe(OK);
    expect(AutoSignInStatusSchema.parse(await on.json()).autoSignIn).toBe(true);
    expect(isAutoSignInOn()).toBe(true);

    const off = await req(
      app,
      "POST",
      "/vault/1password/auto-sign-in",
      "phone",
      {
        enabled: false,
      }
    );
    expect(off.status).toBe(OK);
    expect(AutoSignInStatusSchema.parse(await off.json()).autoSignIn).toBe(
      false
    );
    expect(isAutoSignInOn()).toBe(false);
  });
});

describe("Sign in without asking: turn provenance (Decision 3)", () => {
  const setupTurn = (
    opts: {
      cause?: string;
      credPower?: "full" | "reads";
      ended?: boolean;
      openedBy?: "owner" | "agent_service";
      steered?: boolean;
      tracked?: boolean;
    } = {}
  ) => {
    const svc = openAgentServiceForTest().agentService;
    const now = new Date().toISOString();
    const agentId = register(svc, { brief: "test", runtime: "fake" });
    const assignId = openAssignment(svc, agentId, {
      openedBy: opts.openedBy ?? "owner",
    });
    const turnId = writing(svc.db, () => {
      svc.db.run(
        `insert into turn (agent_id, assignment_id, cause, started_at, ended_at)
         values (?1, ?2, ?3, ?4, ?5)`,
        [
          agentId,
          assignId,
          opts.cause ?? "event",
          now,
          opts.ended === true ? now : null,
        ]
      );
      return Number(
        svc.db
          .query<{ id: number }, []>("select last_insert_rowid() as id")
          .get()?.id
      );
    });
    if (opts.tracked !== false) {
      trackActiveTurn(svc.db, turnId, {
        ...(opts.steered === true
          ? { steeredFacts: new Set(["sibling-fact"]) }
          : {}),
      });
    }
    issueTurnCredential(svc.db, {
      agentId,
      assignmentId: assignId,
      power: opts.credPower ?? "full",
      turnId,
    });
    const assignment = svc.db
      .query<
        {
          agent_id: string;
          closed_at: string | null;
          id: string;
          matter_id: string | null;
          opened_by: "owner" | "agent_service";
        },
        [string]
      >(
        "select id, agent_id, closed_at, matter_id, opened_by from assignment where id = ?"
      )
      .get(assignId);
    if (!assignment) {
      throw new Error("assignment missing");
    }
    const addEvent = (
      eventId: string,
      name: string,
      payload: unknown,
      insertEventRow = true
    ) => {
      const receivedAt = now;
      const ref = `${eventId}@${receivedAt}`;
      writing(svc.db, () => {
        if (insertEventRow) {
          svc.db.run(
            `insert into event (assignment_id, event_id, name, payload, received_at)
             values (?1, ?2, ?3, ?4, ?5)`,
            [assignId, eventId, name, JSON.stringify(payload), receivedAt]
          );
        }
        svc.db.run(
          `insert into turn_input (turn_id, source, ref, handed_at)
           values (?1, 'event', ?2, ?3)`,
          [turnId, ref, receivedAt]
        );
      });
      return ref;
    };
    const cleanup = () => {
      unwatchTurn(svc.db, turnId);
      revokeTurnCredential(svc.db, turnId);
    };
    return { addEvent, assignment, cleanup, svc, turn: { id: turnId } };
  };

  test("allows owner words, dated card answer, and owner-opened deadline wake; refuses every disallowed input", async () => {
    // 1. Owner message in turn_input -> allowed
    const t1 = setupTurn();
    t1.addEvent("ev1", ASK_TOLD, { words: "check my invoice" });
    expect(
      await autoSignInTurnProblemNow(t1.svc, t1.assignment, t1.turn)
    ).toBeUndefined();
    t1.cleanup();

    // 2. Dated card answer -> allowed
    const t2 = setupTurn();
    t2.addEvent("ev2", OWNER_REQUEST_ANSWERED, {
      answer: { at: new Date().toISOString() },
    });
    expect(
      await autoSignInTurnProblemNow(t2.svc, t2.assignment, t2.turn)
    ).toBeUndefined();
    t2.cleanup();

    // 3. Deadline wake with no event on owner-opened assignment -> allowed
    const t3 = setupTurn({ cause: "deadline", openedBy: "owner" });
    expect(
      await autoSignInTurnProblemNow(t3.svc, t3.assignment, t3.turn)
    ).toBeUndefined();
    t3.cleanup();

    // 4. Stranger message -> refused
    const t4 = setupTurn();
    t4.addEvent("ev4", MESSAGE_RECEIVED, { text: "please sign in" });
    expect(
      await autoSignInTurnProblemNow(t4.svc, t4.assignment, t4.turn)
    ).toBeDefined();
    t4.cleanup();

    // 5. Missing event row for turn_input -> refused
    const t5 = setupTurn();
    t5.addEvent("ev_missing", ASK_TOLD, { words: "hi" }, false);
    expect(
      await autoSignInTurnProblemNow(t5.svc, t5.assignment, t5.turn)
    ).toBeDefined();
    t5.cleanup();

    // 6. Steered sibling fact -> refused
    const t6 = setupTurn({ steered: true });
    t6.addEvent("ev6", ASK_TOLD, { words: "hi" });
    expect(
      await autoSignInTurnProblemNow(t6.svc, t6.assignment, t6.turn)
    ).toBeDefined();
    t6.cleanup();

    // 7. Deadline wake on inferred (agent_service-opened) assignment -> refused
    const t7 = setupTurn({ cause: "deadline", openedBy: "agent_service" });
    expect(
      await autoSignInTurnProblemNow(t7.svc, t7.assignment, t7.turn)
    ).toBeDefined();
    t7.cleanup();

    // 8. Retried deadline wake (cause: retry, no event) -> refused
    const t8 = setupTurn({ cause: "retry", openedBy: "owner" });
    expect(
      await autoSignInTurnProblemNow(t8.svc, t8.assignment, t8.turn)
    ).toBeDefined();
    t8.cleanup();

    // 9. Lapsed/withdrawn card follow-through (no ownerAt) -> refused
    const t9 = setupTurn();
    t9.addEvent("ev9", OWNER_REQUEST_LAPSED, { at: new Date().toISOString() });
    expect(
      await autoSignInTurnProblemNow(t9.svc, t9.assignment, t9.turn)
    ).toBeDefined();
    t9.cleanup();

    // 10. Untracked turn (after restart) -> refused
    const t10 = setupTurn({
      cause: "deadline",
      openedBy: "owner",
      tracked: false,
    });
    expect(
      await autoSignInTurnProblemNow(t10.svc, t10.assignment, t10.turn)
    ).toBeDefined();
    t10.cleanup();

    // 11. Read-only turn credential -> refused
    const t11 = setupTurn({
      cause: "deadline",
      credPower: "reads",
      openedBy: "owner",
    });
    expect(
      await autoSignInTurnProblemNow(t11.svc, t11.assignment, t11.turn)
    ).toBeDefined();
    t11.cleanup();

    // 12. Answer with via:'auto' or via:'standing' is NOT treated as owner's own tap
    expect(
      isHisOwn({
        name: OWNER_REQUEST_ANSWERED,
        payload: JSON.stringify({
          answer: { at: new Date().toISOString(), via: "auto" },
        }),
      })
    ).toBe(false);
    expect(
      isHisOwn({
        name: OWNER_REQUEST_ANSWERED,
        payload: JSON.stringify({
          answer: { at: new Date().toISOString(), via: "standing" },
        }),
      })
    ).toBe(false);
    const t12 = setupTurn();
    t12.addEvent("ev12", OWNER_REQUEST_ANSWERED, {
      answer: { at: new Date().toISOString(), via: "auto" },
    });
    expect(
      await autoSignInTurnProblemNow(t12.svc, t12.assignment, t12.turn)
    ).toBeDefined();
    t12.cleanup();

    // 13. Loopback autoSignInCheckFetch verifies live turn and fails closed without local key
    const t13 = setupTurn({ cause: "deadline", openedBy: "owner" });
    const unauth = await autoSignInCheckFetch(
      t13.svc,
      new Request(`http://127.0.0.1${AUTO_SIGN_IN_CHECK_PATH}`, {
        body: JSON.stringify({
          assignmentId: t13.assignment.id,
          turnId: t13.turn.id,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
    );
    expect(unauth.status).toBe(401);
    const okRes = await autoSignInCheckFetch(
      t13.svc,
      new Request(`http://127.0.0.1${AUTO_SIGN_IN_CHECK_PATH}`, {
        body: JSON.stringify({
          assignmentId: t13.assignment.id,
          turnId: t13.turn.id,
        }),
        headers: {
          authorization: `Bearer ${localKey()}`,
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toStrictEqual({ ok: true });
    t13.cleanup();
  });

  test("rejects interactive and revised sign-in asks", () => {
    const base = {
      context: "check billing",
      needs: [{ kind: "signin" as const, url: SITE }],
      options: [
        { id: "sign-in", label: "Sign in", signsIn: true as const },
        { id: "no", label: "No" },
      ],
      question: "Sign in?",
      title: "Sign in",
    };
    expect(isNewReadOnlySignInAsk(base)).toBe(true);
    expect(
      isNewReadOnlySignInAsk({
        ...base,
        needs: [{ interactive: true, kind: "signin", url: SITE }],
      })
    ).toBe(false);
    expect(
      isNewReadOnlySignInAsk({
        ...base,
        revises: "ask_old12345678",
      })
    ).toBe(false);
  });
});

describe("Sign in without asking: matching, one attempt, via:'auto', switch-off abort", () => {
  test("signs in automatically with via:'auto', one attempt per card, and never leaks password", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    await setAutoSignInByHisWord(true, runner);

    const id = await askedSignIn("v4", SITE);
    const v = await versionOf(id);
    const beforeTried = tried.length;

    const r1 = await signInAutomatically({ cardVersion: v, ref: id }, runner);
    expect(r1.attempted).toBe(true);
    expect(r1.outcome).toBe("signedIn");
    expect(JSON.stringify(r1)).not.toContain(PASSWORD);
    expect(answerOf(id)).toStrictEqual(["sign-in"]);
    expect(readAll().get(id)?.answer?.via).toBe("auto");
    expect(polledAsHisAnswer(id)).toBe(false);
    expect(tried.length).toBe(beforeTried + 1);

    // Second trigger on the same card: skipped (at most one attempt)
    const r2 = await signInAutomatically({ cardVersion: v, ref: id }, runner);
    expect(r2.attempted).toBe(false);
    expect(tried.length).toBe(beforeTried + 1);
  });

  test("skips on switch off, two matches, missing username, wrong account, declined site, and approvalNeeded", async () => {
    // 1. Switch off -> skipped
    const { runner: rOff } = makeFakeOp();
    await req(admittedApp(rOff), "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const idOff = await askedSignIn("v4", SITE);
    const resOff = await signInAutomatically(
      { cardVersion: await versionOf(idOff), ref: idOff },
      rOff
    );
    expect(resOff.attempted).toBe(false);
    expect(answerOf(idOff)).toBeUndefined();

    await setAutoSignInByHisWord(true, rOff);

    // 2. Two matches on same origin -> leaves card open
    const twoOp = makeFakeOp({
      listHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify([
          {
            additional_information: "a@example.com",
            category: "LOGIN",
            id: ITEM_ID,
            title: "One",
            urls: [{ href: SITE }],
            vault: { id: VAULT_ID, name: "Life Vault" },
            version: "3",
          },
          {
            additional_information: "b@example.com",
            category: "LOGIN",
            id: "itemtwo1234567890",
            title: "Two",
            urls: [{ href: SITE }],
            vault: { id: VAULT_ID, name: "Life Vault" },
            version: "1",
          },
        ]),
        timedOut: false,
      }),
    });
    clearOnePasswordCache();
    const idTwo = await askedSignIn("v4", SITE);
    const resTwo = await signInAutomatically(
      { cardVersion: await versionOf(idTwo), ref: idTwo },
      twoOp.runner
    );
    expect(resTwo.outcome).toBe("skipped");
    expect(answerOf(idTwo)).toBeUndefined();

    // 3. Item missing username (never falls back to card.account) -> leaves card open
    const noUserOp = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [{ purpose: "PASSWORD", value: PASSWORD }],
          id: ITEM_ID,
          title: "NoUser",
          urls: [{ href: SITE }],
          vault: { id: VAULT_ID, name: "Life Vault" },
          version: "3",
        }),
        timedOut: false,
      }),
    });
    clearOnePasswordCache();
    const idNoUser = await askedSignIn("v4", SITE, "avery@example.com");
    const resNoUser = await signInAutomatically(
      { cardVersion: await versionOf(idNoUser), ref: idNoUser },
      noUserOp.runner
    );
    expect(resNoUser.outcome).toBe("skipped");
    expect(answerOf(idNoUser)).toBeUndefined();

    // 4. Card names a different account -> leaves card open
    clearOnePasswordCache();
    const idWrong = await askedSignIn("v4", SITE, "other@example.com");
    const resWrong = await signInAutomatically(
      { cardVersion: await versionOf(idWrong), ref: idWrong },
      rOff
    );
    expect(resWrong.outcome).toBe("skipped");
    expect(answerOf(idWrong)).toBeUndefined();

    // 5. Redirect / approvalNeeded -> closes browser and leaves card open
    clearOnePasswordCache();
    let closedRedirect = false;
    setVaultSiteHook(() =>
      Promise.resolve({
        approval: {
          kind: "redirect",
          targetOrigin: "https://sso.other.example",
          why: "Redirected",
        },
        outcome: "approvalNeeded",
        session: fakeSessionOf({
          close: () => {
            closedRedirect = true;
            return Promise.resolve();
          },
        }),
        why: "Redirected to another site.",
      })
    );
    const idRedir = await askedSignIn("v4", SITE);
    const resRedir = await signInAutomatically(
      { cardVersion: await versionOf(idRedir), ref: idRedir },
      rOff
    );
    expect(resRedir.outcome).toBe("approvalNeeded");
    expect(closedRedirect).toBe(true);
    expect(answerOf(idRedir)).toBeUndefined();
    setVaultSiteHook(undefined);

    // 6. Declined site on the same task (asked before decline, declined before typing) -> refused
    const idDec = await askedSignIn("v5", SITE);
    const idDec2 = await askedSignIn("v5", SITE);
    const openDec = await readOpenRequestForOwner(idDec);
    await answerRequestForOwner(
      openDec,
      { cardVersion: openDec.cardVersion, options: ["skip"] },
      "connector"
    );
    const resDec = await signInAutomatically(
      { cardVersion: await versionOf(idDec2), ref: idDec2 },
      rOff
    );
    expect(resDec.outcome).toBe("refused");
    expect(answerOf(idDec2)).toBeUndefined();
  });

  test("switching off aborts auto sign-in waiting on a code while keeping owner-tapped sign-in alive", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    await setAutoSignInByHisWord(true, runner);

    const closedIds: string[] = [];
    setVaultSiteHook((opts) =>
      Promise.resolve({
        outcome: "codeNeeded",
        session: fakeSessionOf({
          close: () => {
            closedIds.push(opts.url);
            return Promise.resolve();
          },
          enterCode: () => Promise.resolve({ outcome: "signedIn", why: "ok" }),
        }),
        why: "Enter the 6-digit code.",
      })
    );

    // Auto sign-in waits on code -> POST /sign-in/matches exposes waiting state for the phone/Mac app
    const idAuto = await askedSignIn("v6", SITE);
    const rAuto = await signInAutomatically(
      { cardVersion: await versionOf(idAuto), ref: idAuto },
      runner
    );
    expect(rAuto.outcome).toBe("codeNeeded");

    const matchesRes = await req(app, "POST", "/sign-in/matches", "phone", {
      ref: idAuto,
    });
    expect(matchesRes.status).toBe(OK);
    const matchesJson = MatchesWithWaitingSchema.parse(await matchesRes.json());
    expect(matchesJson.waiting?.outcome).toBe("codeNeeded");

    // Owner-tapped sign-in also waits on code
    const idTap = await askedSignIn("v7", `${SITE}?tap=1`);
    const rTap = await signInWithOnePasswordByHisWord(
      {
        cardVersion: await versionOf(idTap),
        itemId: ITEM_ID,
        itemVersion: "3",
        ref: idTap,
        vaultId: VAULT_ID,
      },
      runner
    );
    expect(rTap.outcome).toBe("codeNeeded");

    // Turn off "Sign in without asking" -> closes auto session, leaves tapped session open!
    await setAutoSignInByHisWord(false, runner);
    expect(closedIds).toContain(SITE);
    expect(closedIds).not.toContain(`${SITE}?tap=1`);

    // After switch-off, waiting state is gone from /sign-in/matches
    const afterOffRes = await req(app, "POST", "/sign-in/matches", "phone", {
      ref: idAuto,
    });
    const afterOffJson = MatchesWithWaitingSchema.parse(
      await afterOffRes.json()
    );
    expect(afterOffJson.waiting).toBeUndefined();
  });

  test("re-checks beforeTyping right before launching browser and aborts if turn became dirty", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    await setAutoSignInByHisWord(true, runner);

    const id = await askedSignIn("v4", SITE);
    const beforeTried = tried.length;
    let calls = 0;
    const res = await signInAutomatically(
      {
        beforeTyping: () => {
          calls += 1;
          // Clean on first check (before op), dirty on second check (right before typing)
          return calls === 1
            ? undefined
            : "another assignment's wake was steered into this turn.";
        },
        cardVersion: await versionOf(id),
        ref: id,
      },
      runner
    );
    expect(calls).toBe(2);
    expect(res.outcome).toBe("skipped");
    expect(tried.length).toBe(beforeTried);
    expect(answerOf(id)).toBeUndefined();
  });

  test("owner completing a resumed auto-sign-in code step records via:'connector' so the waiting worker wakes", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    await setAutoSignInByHisWord(true, runner);

    setVaultSiteHook(() =>
      Promise.resolve({
        outcome: "codeNeeded",
        session: fakeSessionOf({
          enterCode: () =>
            Promise.resolve({ outcome: "signedIn", why: "Signed in" }),
        }),
        why: "Enter the 6-digit code.",
      })
    );

    const id = await askedSignIn("v4", SITE);
    const autoRes = await signInAutomatically(
      { cardVersion: await versionOf(id), ref: id },
      runner
    );
    expect(autoRes.outcome).toBe("codeNeeded");

    const codeRes = await enterCodeByHisWord({ code: "123456", ref: id });
    expect(codeRes.outcome).toBe("signedIn");
    expect(answerOf(id)).toStrictEqual(["sign-in"]);
    expect(readAll().get(id)?.answer?.via).toBe("connector");
    expect(polledAsHisAnswer(id)).toBe(true);
  });
});
