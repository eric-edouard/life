import { describe, expect, jest, mock, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Context, Next } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import type { Admitted } from "../../host/http/auth";
import { browserTurnRoutes } from "../../host/http/browser-turn-routes";
import { signInRoutes } from "../../host/http/sign-in-routes";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import { undoAnswer } from "../../host/owner-requests/answer-undo";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { openAssignment, register } from "../assignments/assignment-writes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  ahead,
  matterView,
  setup,
  withMatters,
} from "../test-support/test-agent-service";

// His card's sign-in form end to end, the site's browser made up (real Chrome is `bun run e2e:sign-in`'s): his phone's
// password reaches the sign-in for the card's own site and nowhere else; his card is answered with its `signsIn` option
// only once the site showed him signed in, after a code step too; a refused password leaves it open; another app is
// refused, and a form showing an older card; his Undo closes the signed-in browser; the password is never in his cards'
// file.

const PASSWORD = "synthetic-form-marker-91d2";
const CODE = "135790";
const PICTURE = {
  generation: "now",
  height: 78,
  picture: "made-up-jpeg",
  width: 304,
};
const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const CONFLICT = 409;
const OK = 200;

const tried: { account?: string; url: string }[] = [];
const closed: string[] = [];

void mock.module("../../memory/asks/sign-in-ready", () => ({
  canSignInNow: (): boolean => true,
}));
void mock.module("../../host/site-sign-in/site-sign-in", () => ({
  signInOnSite: ({
    account,
    password,
    url,
  }: {
    account?: string;
    password: string;
    url: string;
  }): Promise<unknown> => {
    tried.push({ ...(account === undefined ? {} : { account }), url });
    if (password !== PASSWORD) {
      return Promise.resolve({ outcome: "failed", why: "form again" });
    }
    const session = {
      close: (): Promise<void> => {
        closed.push(url);
        return Promise.resolve();
      },
      enterCode: (code: string): Promise<unknown> =>
        Promise.resolve(
          code === CODE
            ? { outcome: "signedIn", why: "form gone" }
            : { outcome: "codeNeeded", why: "code again" }
        ),
      handleCaptcha: (action?: { generation: string }): Promise<unknown> =>
        Promise.resolve(
          action?.generation === "now"
            ? { outcome: "codeNeeded", why: "solved" }
            : { outcome: "captchaNeeded", view: PICTURE, why: "waits" }
        ),
      origin: new URL(url).origin,
    };
    const waitsOn = url.includes("coded") ? "codeNeeded" : "signedIn";
    return Promise.resolve({
      outcome: url.includes("captcha") ? "captchaNeeded" : waitsOn,
      session,
      why: "made up",
    });
  },
}));

const VIEWS = [
  matterView("mat_form_kit", ["obs_form_kit"]),
  matterView("mat_captcha_kit", ["obs_captcha_kit"]),
  matterView("mat_coded_kit", ["obs_coded_kit"]),
  matterView("mat_left_kit", ["obs_left_kit"]),
  matterView("mat_orphan_kit", ["obs_orphan_kit"]),
];

/** A worker's sign-in card on matter `mat_<kit>` for `url`. */
const askedSignIn = async (kit: string, url: string): Promise<string> => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const worker: AssignmentRow | null = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: `mat_${kit}`,
      openedBy: "owner",
    })
  );
  if (!worker) {
    throw new Error("no assignment");
  }
  const { id } = await withMatters(VIEWS, () =>
    submitAgentRequest(agentService, worker, {
      ask: "Sign in for the invoice",
      context: "The November invoice is behind a made-up sign-in.",
      deadline: ahead(DAY),
      needs: [{ account: "avery@example.com", kind: "signin", url }],
      options: [
        { id: "sign-in", label: "Sign in", signsIn: true },
        { id: "skip", label: "Use receipt" },
      ],
      question: "Sign in to get the invoice?",
      push: "none",
      recommended: "sign-in",
      subject: `obs_${kit}`,
      title: "November invoice",
    })
  );
  return id;
};

/** The sign-in routes behind a made-up admission: his phone's app, or another of his apps. */
const appAs = (isPhone: boolean): Hono<Admitted> =>
  new Hono<Admitted>()
    .use(async (c: Context<Admitted>, next: Next): Promise<void> => {
      const auth: AuthInfo = {
        clientId: "app",
        extra: { phone: isPhone },
        scopes: [],
        token: "made-up",
      };
      c.set("auth", auth);
      return await next();
    })
    .route("/", browserTurnRoutes())
    .route("/", signInRoutes());

/** Posts `body` to `path` as `app`, inside the made-up matters. */
const post = (
  app: Hono<Admitted>,
  path: string,
  body: Record<string, unknown>
): Promise<Response> =>
  withMatters(VIEWS, () =>
    Promise.resolve(
      app.request(path, { body: JSON.stringify(body), method: "POST" })
    )
  );

/** Card `id`'s version as his form shows it now. */
const versionOf = (id: string): Promise<string> =>
  withMatters(VIEWS, async (): Promise<string> => {
    const { cardVersion } = await readOpenRequestForOwner(id);
    return cardVersion;
  });

/** Card `id`'s answer as stored, its options. */
const answerOf = (id: string): string[] | undefined =>
  readAll().get(id)?.answer?.options;

describe("his sign-in form", () => {
  test("only his phone's app signs in; a wrong password leaves the card open; the right one answers it", async () => {
    const id = await askedSignIn(
      "form_kit",
      "https://accounts.example.com/login"
    );
    const cardVersion = await versionOf(id);
    const other = await post(appAs(false), "/sign-in", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    const phone = appAs(true);
    const stale = await post(phone, "/sign-in", {
      cardVersion: "older",
      password: PASSWORD,
      ref: id,
    });
    const wrong = await post(phone, "/sign-in", {
      cardVersion,
      password: "nope",
      ref: id,
    });
    const wrongBody: unknown = await wrong.json();
    const isOpenAfterWrong = answerOf(id) === undefined;
    const right = await post(phone, "/sign-in", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    const again = await post(phone, "/sign-in", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    expect([
      other.status,
      stale.status,
      wrong.status,
      right.status,
      again.status,
    ]).toStrictEqual([FORBIDDEN, CONFLICT, OK, OK, CONFLICT]);
    expect(wrongBody).toStrictEqual({ outcome: "failed", why: "form again" });
    expect(isOpenAfterWrong).toBe(true);
    expect(answerOf(id)).toStrictEqual(["sign-in"]);
    expect(tried.at(-1)).toStrictEqual({
      account: "avery@example.com",
      url: "https://accounts.example.com/login",
    });
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(PASSWORD);
    const before = closed.length;
    await withMatters(VIEWS, () => undoAnswer(id));
    expect(answerOf(id)).toBeUndefined();
    expect(closed).toHaveLength(before + 1);
  });
});

describe("his sign-in form's code step", () => {
  test("a code the site asks answers the card only once the site shows him signed in", async () => {
    const id = await askedSignIn(
      "coded_kit",
      "https://coded.example.com/login"
    );
    const phone = appAs(true);
    const first = await post(phone, "/sign-in", {
      cardVersion: await versionOf(id),
      password: PASSWORD,
      ref: id,
    });
    const firstBody: unknown = await first.json();
    const isOpenWhileCoded = answerOf(id) === undefined;
    const otherCode = await post(appAs(false), "/sign-in/code", {
      code: CODE,
      ref: id,
    });
    const badCode = await post(phone, "/sign-in/code", {
      code: "000000",
      ref: id,
    });
    const goodCode = await post(phone, "/sign-in/code", {
      code: CODE,
      ref: id,
    });
    expect(firstBody).toStrictEqual({ outcome: "codeNeeded", why: "made up" });
    expect(isOpenWhileCoded).toBe(true);
    expect([otherCode.status, badCode.status, goodCode.status]).toStrictEqual([
      FORBIDDEN,
      OK,
      OK,
    ]);
    expect(answerOf(id)).toStrictEqual(["sign-in"]);
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(CODE);
  });
});

describe("his sign-in form's CAPTCHA step", () => {
  test("he sees its picture and presses or drags it in his own apps alone; solved, the sign-in goes on to its code and answers the card", async () => {
    const id = await askedSignIn(
      "captcha_kit",
      "https://captcha.example.com/login"
    );
    const phone = appAs(true);
    const cardVersion = await versionOf(id);
    const early = await post(phone, "/browser-turn", {
      cardVersion,
      ref: id,
    });
    await post(phone, "/sign-in", { cardVersion, password: PASSWORD, ref: id });
    const look = { cardVersion, ref: id };
    const press = { generation: "now", kind: "press", x: 20, y: 30 };
    const other = await post(appAs(false), "/browser-turn", look);
    const odd = await post(phone, "/browser-turn", { ...look, action: {} });
    const disallowed = await post(phone, "/browser-turn", {
      ...look,
      action: { generation: "now", kind: "text", text: "nope" },
    });
    const stale = await post(phone, "/browser-turn", {
      ...look,
      cardVersion: "older",
    });
    const code = await post(phone, "/sign-in/code", { code: CODE, ref: id });
    const picture = await post(phone, "/browser-turn", look);
    const solved = await post(phone, "/browser-turn", {
      ...look,
      action: press,
    });
    const again = await post(phone, "/browser-turn", {
      ...look,
      action: press,
    });
    // The look whose connection dropped as the sign-in went on: told where it is, never to start over.
    const caughtUp = await post(phone, "/browser-turn", look);
    const isOpen = answerOf(id) === undefined;
    const coded = await post(phone, "/sign-in/code", { code: CODE, ref: id });
    expect(
      [
        early,
        other,
        odd,
        disallowed,
        stale,
        code,
        picture,
        solved,
        again,
        caughtUp,
        coded,
      ].map((r) => r.status)
    ).toEqual([
      CONFLICT,
      FORBIDDEN,
      BAD_REQUEST,
      CONFLICT,
      CONFLICT,
      CONFLICT,
      OK,
      OK,
      OK,
      OK,
      OK,
    ]);
    expect([await again.json(), await caughtUp.json()]).toEqual([
      { outcome: "codeNeeded", why: "" },
      { outcome: "codeNeeded", why: "" },
    ]);
    expect(await picture.json()).toEqual({
      outcome: "waiting",
      view: PICTURE,
      why: "waits",
    });
    expect(await solved.json()).toEqual({
      outcome: "codeNeeded",
      why: "solved",
    });
    expect(isOpen).toBe(true);
    expect(answerOf(id)).toEqual(["sign-in"]);
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(
      PICTURE.picture
    );
  });

  test("a card he answers another way closes the waiting browser, his phone never calling again", async () => {
    const url = "https://captcha-left.example.com/login";
    const id = await askedSignIn("left_kit", url);
    const cardVersion = await versionOf(id);
    jest.useFakeTimers();
    try {
      await post(appAs(true), "/sign-in", {
        cardVersion,
        password: PASSWORD,
        ref: id,
      });
      jest.advanceTimersByTime(6000);
      await withMatters(VIEWS, () => versionOf(id));
      expect(closed).not.toContain(url);
      await withMatters(VIEWS, async () => {
        await answerRequestForOwner(
          await readOpenRequestForOwner(id),
          { cardVersion, options: ["skip"] },
          "connector"
        );
        jest.advanceTimersByTime(6000);
        for (let i = 0; i < 50 && !closed.includes(url); i += 1) {
          await Promise.resolve();
          await readOpenRequestForOwner(id).catch(() => undefined);
        }
      });
      expect(closed).toContain(url);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("a sign-in card no worker asked", () => {
  test("his form is refused before any sign-in when the card has no asking assignment (one asked before the rule)", async () => {
    const asked = await askedSignIn(
      "orphan_kit",
      "https://orphan.example.com/login"
    );
    // The same card as a pre-rule `owner` card would be stored: its lines copied under a new id, with no assignment.
    const orphan = "dec_0bad5e1f0000";
    const lines = (await Bun.file(OWNER_REQUESTS).text())
      .split("\n")
      .filter((l: string): boolean => l.includes(`"${asked}"`))
      .map((l: string): string => {
        const {
          agent: _agent,
          assignment: _none,
          ...line
        } = z.record(z.string(), z.unknown()).parse(JSON.parse(l));
        return JSON.stringify({
          ...line,
          ...(line.kind === "asked" ? { asker: "owner" } : {}),
          id: orphan,
        });
      });
    await Bun.write(
      OWNER_REQUESTS,
      `${await Bun.file(OWNER_REQUESTS).text()}${lines.join("\n")}\n`
    );
    const before = tried.length;
    const refused = await post(appAs(true), "/sign-in", {
      cardVersion: await versionOf(orphan),
      password: PASSWORD,
      ref: orphan,
    });
    expect(refused.status).toBe(CONFLICT);
    expect(await refused.text()).toContain("no worker asked this sign-in");
    expect(tried).toHaveLength(before);
    expect(answerOf(orphan)).toBeUndefined();
  });
});
