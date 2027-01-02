import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { SECRETS } from "../../core/secret";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import type { OpExecResult } from "../../host/site-sign-in/one-password-op";
import { clearOnePasswordCache } from "../../host/site-sign-in/one-password-vault";
import {
  closeOnePasswordSessions,
  closeSignInSession,
  readSignedInSite,
  signInByHisWord,
} from "../../host/site-sign-in/sign-in-by-his-word";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { withMatters } from "../test-support/test-agent-service";
import {
  makeVaultFakeOp as makeFakeOp,
  setVaultEnterCodeHook,
  setVaultSiteHook,
  VAULT_CODE as CODE,
  VAULT_CONFLICT as CONFLICT,
  VAULT_ID,
  VAULT_ITEM_ID as ITEM_ID,
  VAULT_OK as OK,
  VAULT_PASSWORD as PASSWORD,
  VAULT_TOKEN as TOKEN,
  VAULT_TOKEN_TWO as TOKEN_TWO,
  VAULT_VIEWS as VIEWS,
  vaultAdmittedApp as admittedApp,
  vaultAnswerOf as answerOf,
  vaultAskedSignIn as askedSignIn,
  vaultClosed as closed,
  vaultReq as req,
  vaultTried as tried,
  vaultVersionOf as versionOf,
} from "../test-support/vault-1password-harness";

afterEach(async () => {
  setVaultSiteHook(undefined);
  setVaultEnterCodeHook(undefined);
  setSystemTime();
  await closeOnePasswordSessions();
  clearOnePasswordCache();
  rmSync(SECRETS.onePassword, { force: true });
});

describe("POST /sign-in/1password end-to-end, validation, lock and generation revocation", () => {
  test("signs in with one op item get call, handles failed password and code step, supports username fallback", async () => {
    const { runner, state } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });

    // Direct signedIn
    const id1 = await askedSignIn("v4", "https://accounts.example.com/login");
    const v1 = await versionOf(id1);
    const res1 = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: v1,
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id1,
      vaultId: VAULT_ID,
    });
    expect(res1.status).toBe(OK);
    expect(await res1.json()).toStrictEqual({
      outcome: "signedIn",
      why: "made up",
    });
    expect(answerOf(id1)).toStrictEqual(["sign-in"]);
    const getCall = state.calls.find(
      (c) => c.args[0] === "item" && c.args[1] === "get"
    );
    expect(getCall?.args).toStrictEqual([
      "item",
      "get",
      "--vault",
      VAULT_ID,
      "--format",
      "json",
      "--reveal",
      "--",
      ITEM_ID,
    ]);
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(PASSWORD);
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(TOKEN);

    // Failed password leaves card open and writes nothing to 1Password
    const wrongPassOp = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [
            { purpose: "USERNAME", value: "avery@example.com" },
            { purpose: "PASSWORD", value: "wrong-password" },
          ],
          id: ITEM_ID,
          title: "Acme Billing",
          urls: [{ href: "https://accounts.example.com/login" }],
          vault: { id: VAULT_ID },
          version: 3,
        }),
        timedOut: false,
      }),
    });
    const wrongApp = admittedApp(wrongPassOp.runner);
    await req(wrongApp, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id2 = await askedSignIn("v5", "https://accounts.example.com/login");
    const failRes = await req(wrongApp, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id2),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id2,
      vaultId: VAULT_ID,
    });
    expect(failRes.status).toBe(OK);
    expect(await failRes.json()).toStrictEqual({
      outcome: "failed",
      why: "the site shows its password form again",
    });
    expect(answerOf(id2)).toBeUndefined();
    expect(
      wrongPassOp.state.calls.some(
        (c) => c.args.includes("edit") || c.args.includes("create")
      )
    ).toBe(false);

    // Code step reuses POST /sign-in/code
    const codedOp = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [{ purpose: "PASSWORD", value: PASSWORD }],
          id: ITEM_ID,
          title: "Coded Site",
          urls: [{ href: "https://coded.example.com/login" }],
          vault: { id: VAULT_ID },
          version: 3,
        }),
        timedOut: false,
      }),
    });
    const codedApp = admittedApp(codedOp.runner);
    await req(codedApp, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id3 = await askedSignIn(
      "v6",
      "https://coded.example.com/login",
      "fallback@example.com"
    );
    const step1 = await req(codedApp, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id3),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id3,
      vaultId: VAULT_ID,
    });
    expect(step1.status).toBe(OK);
    expect(await step1.json()).toStrictEqual({
      outcome: "codeNeeded",
      why: "made up",
    });
    expect(tried.at(-1)?.account).toBe("fallback@example.com");
    expect(answerOf(id3)).toBeUndefined();

    const step2 = await req(codedApp, "POST", "/sign-in/code", "phone", {
      code: CODE,
      ref: id3,
    });
    expect(step2.status).toBe(OK);
    expect(answerOf(id3)).toStrictEqual(["sign-in"]);
  });

  test("rejects flag-shaped ids, foreign vaults, version/vault/origin/category changes, deleted item, missing password/username before launching Chrome", async () => {
    const id = await askedSignIn(
      "v7",
      "https://accounts.example.com/login",
      null
    );
    const cardVersion = await versionOf(id);
    const triedBefore = tried.length;

    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });

    // Flag-shaped ids
    for (const bad of [
      { itemId: "--reveal", vaultId: VAULT_ID },
      { itemId: "-x", vaultId: VAULT_ID },
      { itemId: ITEM_ID, vaultId: "--vault" },
    ]) {
      const r = await req(app, "POST", "/sign-in/1password", "phone", {
        cardVersion,
        itemId: bad.itemId,
        itemVersion: "3",
        ref: id,
        vaultId: bad.vaultId,
      });
      expect(r.status).toBe(CONFLICT);
      expect(await r.text()).toContain("invalid 1Password");
    }

    // Foreign vaultId
    const foreign = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion,
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: "othervault99",
    });
    expect(foreign.status).toBe(CONFLICT);
    expect(await foreign.text()).toContain("not in the connected");

    // Deleted, version changed, vault moved, origin changed, no password, no username & no card account
    const mutations: [string, OpExecResult, string][] = [
      [
        "deleted",
        {
          code: 1,
          stderr: `"${ITEM_ID}" isn't an item`,
          stdout: "",
          timedOut: false,
        },
        "no longer in the connected",
      ],
      [
        "versionChanged",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "u" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 4,
          }),
          timedOut: false,
        },
        "changed in 1Password",
      ],
      [
        "vaultMoved",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "u" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: "moved999" },
            version: 3,
          }),
          timedOut: false,
        },
        "moved out of the connected",
      ],
      [
        "originChanged",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "u" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://elsewhere.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        },
        "no longer for this site",
      ],
      [
        "noPassword",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [{ purpose: "USERNAME", value: "u" }],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        },
        "no password",
      ],
      [
        "noUsername",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [{ purpose: "PASSWORD", value: PASSWORD }],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        },
        "no username",
      ],
    ];

    for (const [, opRes, expectedWords] of mutations) {
      const m = makeFakeOp({ getHandler: () => opRes });
      const mApp = admittedApp(m.runner);
      await req(mApp, "POST", "/vault/1password/connect", "phone", {
        token: TOKEN,
      });
      const r = await req(mApp, "POST", "/sign-in/1password", "phone", {
        cardVersion,
        itemId: ITEM_ID,
        itemVersion: "3",
        ref: id,
        vaultId: VAULT_ID,
      });
      expect(r.status).toBe(CONFLICT);
      const body = await r.text();
      expect(body).toContain(expectedWords);
      expect(body).not.toContain(PASSWORD);
      expect(body).not.toContain(TOKEN);
    }

    // Chrome was NEVER launched for any of these failures
    expect(tried).toHaveLength(triedBefore);
  });

  test("shares per-card lock with POST /sign-in and releases lock on failure", async () => {
    const id = await askedSignIn("v8", "https://accounts.example.com/login");
    const cardVersion = await versionOf(id);

    let releaseOp: (() => void) | undefined;
    const opStarted = new Promise<void>((resolve) => {
      releaseOp = resolve;
    });
    let finishOp: (() => void) | undefined;
    const opWait = new Promise<void>((resolve) => {
      finishOp = resolve;
    });

    const { runner } = makeFakeOp({
      getHandler: async () => {
        releaseOp?.();
        await opWait;
        return {
          code: 1,
          stderr: "dial tcp: offline",
          stdout: "",
          timedOut: false,
        };
      },
    });
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });

    const first = req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion,
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: VAULT_ID,
    });
    await opStarted;

    // Concurrent form submit on the same card is refused by shared lock
    const concurrentForm = await req(app, "POST", "/sign-in", "phone", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    expect(concurrentForm.status).toBe(CONFLICT);
    expect(await concurrentForm.text()).toContain("already running");

    // Finish first with failure -> lock MUST be released
    finishOp?.();
    expect((await first).status).toBe(CONFLICT);

    // Form submit now succeeds
    const afterFailure = await req(app, "POST", "/sign-in", "phone", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    expect(afterFailure.status).toBe(OK);
    await closeSignInSession(id);
  });

  test("Disconnect and re-Connect revoke in-flight sign-ins at all 3 checkpoints and close 1Password sessions without touching form sessions", async () => {
    // Checkpoint 1: Disconnect during op item get (before Chrome starts)
    let releaseGet: (() => void) | undefined;
    const getWait = new Promise<void>((r) => {
      releaseGet = r;
    });
    let getEntered: (() => void) | undefined;
    const enteredGet = new Promise<void>((r) => {
      getEntered = r;
    });
    const op1 = makeFakeOp({
      getHandler: async () => {
        getEntered?.();
        await getWait;
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "avery@example.com" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        };
      },
    });
    const app1 = admittedApp(op1.runner);
    await req(app1, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const idCp1 = await askedSignIn(
      "cp1",
      "https://accounts.example.com/login"
    );
    const beforeCp1 = tried.length;
    const cp1Req = req(app1, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(idCp1),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: idCp1,
      vaultId: VAULT_ID,
    });
    await enteredGet;
    await req(app1, "POST", "/vault/1password/disconnect", "phone");
    releaseGet?.();
    const cp1Res = await cp1Req;
    expect(cp1Res.status).toBe(CONFLICT);
    expect(await cp1Res.text()).toContain("disconnected");
    expect(tried).toHaveLength(beforeCp1);

    // Checkpoint 2: Disconnect while Chrome is running (before keeping browser or answering)
    const op2 = makeFakeOp();
    const app2 = admittedApp(op2.runner);
    await req(app2, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const idCp2 = await askedSignIn(
      "cp2",
      "https://accounts.example.com/login"
    );
    let cp2Closed = false;
    setVaultSiteHook(async ({ onBrowserLaunched, shouldAbort }) => {
      let stopped = false;
      onBrowserLaunched(() => {
        stopped = true;
        return Promise.resolve();
      });
      expect(shouldAbort()).toBe(false);
      await req(app2, "POST", "/vault/1password/disconnect", "phone");
      expect(stopped).toBe(true);
      expect(shouldAbort()).toBe(true);
      return {
        outcome: "signedIn",
        session: {
          close: (): Promise<void> => {
            cp2Closed = true;
            return Promise.resolve();
          },
          enterCode: (): Promise<unknown> =>
            Promise.resolve({ outcome: "signedIn", why: "ok" }),
          origin: "https://accounts.example.com",
          page: {
            isClosed: (): boolean => cp2Closed,
            origin: "https://accounts.example.com",
            send: (): Promise<unknown> => Promise.resolve({}),
            session: "s2",
          },
        },
        why: "signed in",
      };
    });
    const cp2Res = await req(app2, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(idCp2),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: idCp2,
      vaultId: VAULT_ID,
    });
    setVaultSiteHook(undefined);
    expect(cp2Res.status).toBe(CONFLICT);
    expect(cp2Closed).toBe(true);
    expect(answerOf(idCp2)).toBeUndefined();

    // Checkpoint 3: re-Connect during code step closes browser and refuses to answer card
    const op3 = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [
            { purpose: "USERNAME", value: "avery@example.com" },
            { purpose: "PASSWORD", value: PASSWORD },
          ],
          id: ITEM_ID,
          title: "Coded",
          urls: [{ href: "https://coded.example.com/login" }],
          vault: { id: VAULT_ID },
          version: 3,
        }),
        timedOut: false,
      }),
    });
    const app3 = admittedApp(op3.runner);
    await req(app3, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const closing = await askedSignIn(
      "closed-code",
      "https://coded.example.com/login"
    );
    expect(
      (
        await req(app3, "POST", "/sign-in/1password", "phone", {
          cardVersion: await versionOf(closing),
          itemId: ITEM_ID,
          itemVersion: "3",
          ref: closing,
          vaultId: VAULT_ID,
        })
      ).status
    ).toBe(OK);
    setVaultEnterCodeHook(async () => {
      await closeSignInSession(closing);
      return { outcome: "signedIn", why: "late reply" };
    });
    try {
      expect(
        (
          await req(app3, "POST", "/sign-in/code", "phone", {
            code: CODE,
            ref: closing,
          })
        ).status
      ).toBe(CONFLICT);
      expect(answerOf(closing)).toBeUndefined();
    } finally {
      setVaultEnterCodeHook(undefined);
    }
    const idCp3 = await askedSignIn("cp3", "https://coded.example.com/login");
    expect(
      (
        await req(app3, "POST", "/sign-in/1password", "phone", {
          cardVersion: await versionOf(idCp3),
          itemId: ITEM_ID,
          itemVersion: "3",
          ref: idCp3,
          vaultId: VAULT_ID,
        })
      ).status
    ).toBe(OK);
    const closedBeforeCp3 = closed.length;
    setVaultEnterCodeHook(async () => {
      // A new Connect bumps generation while enterCode is in flight
      await req(app3, "POST", "/vault/1password/connect", "phone", {
        token: TOKEN_TWO,
      });
      return { outcome: "signedIn", why: "ok" };
    });
    const cp3Res = await req(app3, "POST", "/sign-in/code", "phone", {
      code: CODE,
      ref: idCp3,
    });
    setVaultEnterCodeHook(undefined);
    expect(cp3Res.status).toBe(CONFLICT);
    expect(await cp3Res.text()).toContain("disconnected");
    expect(closed.length).toBeGreaterThan(closedBeforeCp3);
    expect(answerOf(idCp3)).toBeUndefined();

    // Disconnect closes an already signed-in 1Password session, while leaving a form session open
    const idForm = await askedSignIn(
      "form",
      "https://accounts.example.com/login"
    );
    await withMatters(
      VIEWS,
      async () =>
        await signInByHisWord({
          cardVersion: await versionOf(idForm),
          password: PASSWORD,
          ref: idForm,
        })
    );
    const op4 = makeFakeOp();
    const app4 = admittedApp(op4.runner);
    await req(app4, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id1p = await askedSignIn("1p", "https://accounts.example.com/login");
    expect(
      (
        await req(app4, "POST", "/sign-in/1password", "phone", {
          cardVersion: await versionOf(id1p),
          itemId: ITEM_ID,
          itemVersion: "3",
          ref: id1p,
          vaultId: VAULT_ID,
        })
      ).status
    ).toBe(OK);
    const closedBeforeDisc = closed.length;
    await req(app4, "POST", "/vault/1password/disconnect", "phone");
    // 1Password browser closed; worker read refused
    expect(closed.length).toBe(closedBeforeDisc + 1);
    await expect(readSignedInSite({ ref: id1p })).rejects.toThrow(
      "no signed-in browser"
    );
    // Form browser is still held (not closed by 1Password Disconnect)
    const closedAfterFormCheck = closed.length;
    await closeSignInSession(idForm);
    expect(closed.length).toBe(closedAfterFormCheck + 1);
  });

  test("his own 1Password sign-in on an open card is not blocked by an earlier decline on another card", async () => {
    const declined = await askedSignIn(
      "decl1",
      "https://accounts.example.com/login"
    );
    const openCard = await askedSignIn(
      "decl2",
      "https://accounts.example.com/login"
    );
    await withMatters(VIEWS, async () => {
      const card = await readOpenRequestForOwner(declined);
      await answerRequestForOwner(
        card,
        { cardVersion: card.cardVersion, options: ["skip"] },
        "connector"
      );
    });
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const res = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(openCard),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: openCard,
      vaultId: VAULT_ID,
    });
    expect(res.status).toBe(OK);
    expect(answerOf(openCard)).toStrictEqual(["sign-in"]);
  });

  test("scrubs revealed secrets if the browser throws an error mentioning them", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id = await askedSignIn("scrub", "https://accounts.example.com/login");
    setVaultSiteHook(() =>
      Promise.reject(new Error(`chrome failed with ${PASSWORD} and ${TOKEN}`))
    );
    const res = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: VAULT_ID,
    });
    setVaultSiteHook(undefined);
    expect(res.status).toBe(CONFLICT);
    const body = await res.text();
    expect(body).not.toContain(PASSWORD);
    expect(body).not.toContain(TOKEN);
    expect(body).toContain("[hidden]");
  });
});
