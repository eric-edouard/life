import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  appendFile,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { recentEvents } from "../../core/log";
import { SECRETS } from "../../core/secret";
import { readSettings, setSettings } from "../../core/settings";
import { BRIDGES } from "../../sources/matrix/matrix-homeserver";
import type { MatrixLoginStep } from "../../sources/matrix/matrix-service";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  HOLD,
  LINKING,
  PHONE_RECONNECT_REFUSAL,
  reconnectMessagingNetwork,
} from "./network-sign-in";

// Phone bridge reconnect (`reconnect_messaging_network`, `host/bridges/network-sign-in.ts`): fake bridges only.
// Verifies WhatsApp phone link code + QR flows, Telegram phone code + 2FA password refusal,
// LINE remembered-form PIN flow, cookie-network refusals, already-connected refusal, missing-bridge/app-keys refusals,
// and server-produced wire fixtures that Kit decodes.

const PHONE = { isOwnersApp: true };
const WIDE_HOLD_MS = 60_000;
const FAKE_BRIDGE_PORT = 29_999; // Never opened: `fetch` is the fake bridge.
const NETWORKS_WITH_BRIDGE = [
  "whatsapp",
  "telegram",
  "line",
  "instagram",
  "messenger",
  "linkedin",
] as const;

const noop = (): void => undefined;

const jsonReply = (raw: string): Response =>
  new Response(raw, { headers: { "content-type": "application/json" } });

const PHONE_INPUT_JSON = JSON.stringify({
  instructions: "Enter your phone number in international format.",
  ...Object.fromEntries([
    ["login_id", "WA1"],
    ["step_id", "phone-input"],
    ["type", "user_input"],
    [
      "user_input",
      {
        fields: [
          {
            description: "Include the country code, for example +33612345678.",
            id: "phone",
            name: "Phone number",
            type: "phone_number",
          },
        ],
      },
    ],
  ]),
});

const TWO_FACTOR_JSON = JSON.stringify({
  instructions: "Enter your Telegram two-step verification password.",
  ...Object.fromEntries([
    ["login_id", "WA1"],
    ["step_id", "tg-2fa"],
    ["type", "user_input"],
    [
      "user_input",
      { fields: [{ id: "password", name: "Password", type: "password" }] },
    ],
  ]),
});

const PAIR_CODE_JSON = JSON.stringify({
  instructions:
    "Enter this code in WhatsApp under Settings → Linked Devices → Link with phone number instead.",
  ...Object.fromEntries([
    ["display_and_wait", { data: "ABCD-EFGH", type: "code" }],
    ["login_id", "WA1"],
    ["step_id", "pair-code"],
    ["type", "display_and_wait"],
  ]),
});

const DONE_JSON = JSON.stringify({
  complete: Object.fromEntries([["user_login_id", "wa-user-1"]]),
  ...Object.fromEntries([
    ["login_id", "WA1"],
    ["step_id", "done"],
    ["type", "complete"],
  ]),
});

const QR_ONE_JSON = JSON.stringify({
  instructions: "Scan the QR code.",
  ...Object.fromEntries([
    ["display_and_wait", { data: "2@fake-qr-payload-1", type: "qr" }],
    ["login_id", "QR1"],
    ["step_id", "qr1"],
    ["type", "display_and_wait"],
  ]),
});

const QR_TWO_JSON = JSON.stringify({
  instructions: "Scan the refreshed QR code.",
  ...Object.fromEntries([
    ["display_and_wait", { data: "2@fake-qr-payload-2", type: "qr" }],
    ["login_id", "QR1"],
    ["step_id", "qr2"],
    ["type", "display_and_wait"],
  ]),
});

const LINE_FORM_JSON = JSON.stringify({
  instructions: "Sign in with your LINE email.",
  ...Object.fromEntries([
    ["login_id", "LINE1"],
    ["step_id", "dev.highest.matrix.line.enter_creds"],
    ["type", "user_input"],
    [
      "user_input",
      {
        fields: [
          { id: "email", name: "Email", type: "email" },
          { id: "password", name: "Password", type: "password" },
        ],
      },
    ],
  ]),
});

const LINE_PIN_STEP: MatrixLoginStep = JSON.parse(
  JSON.stringify({
    instructions: "Open LINE and enter this PIN on your phone: 482913",
    ...Object.fromEntries([
      ["display_and_wait", { type: "nothing" }],
      ["login_id", "LINE1"],
      ["step_id", "pin-step"],
      ["type", "display_and_wait"],
    ]),
  })
);

interface FakeBridgeContext {
  releaseWait: () => void;
  seen: { body: string; path: string }[];
  setState: (next: string) => void;
  setTelegramTwoFactor: (isEnabled: boolean) => void;
}

const INSTAGRAM_COOKIES_JSON = JSON.stringify({
  instructions: "Sign in to Instagram.",
  ...Object.fromEntries([
    [
      "cookies",
      {
        extract_js: "({ ig_did: window._sharedData?.device_id })",
        fields: [
          {
            id: "sessionid",
            required: true,
            sources: [
              {
                cookie_domain: ".instagram.com",
                name: "sessionid",
                type: "cookie",
              },
            ],
          },
          {
            id: "csrftoken",
            required: true,
            sources: [
              {
                cookie_domain: ".instagram.com",
                name: "csrftoken",
                type: "cookie",
              },
            ],
          },
        ],
        url: "https://www.instagram.com/accounts/login/",
        user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        wait_for_url_pattern: "^https://www\\.instagram\\.com/(?:$|direct/)",
      },
    ],
    ["login_id", "IG1"],
    ["step_id", "cookies"],
    ["type", "cookies"],
  ]),
});

const MESSENGER_COOKIES_JSON = JSON.stringify({
  instructions: "Sign in to Messenger.",
  ...Object.fromEntries([
    [
      "cookies",
      {
        fields: [
          {
            id: "c_user",
            required: true,
            sources: [
              {
                cookie_domain: ".facebook.com",
                name: "c_user",
                type: "cookie",
              },
            ],
          },
        ],
        url: "https://www.messenger.com/login/",
      },
    ],
    ["login_id", "FB1"],
    ["step_id", "cookies"],
    ["type", "cookies"],
  ]),
});

const LINKEDIN_COOKIES_JSON = JSON.stringify({
  instructions: "Sign in to LinkedIn.",
  ...Object.fromEntries([
    [
      "cookies",
      {
        fields: [
          {
            id: "li_at",
            required: true,
            sources: [
              {
                cookie_domain: ".linkedin.com",
                name: "li_at",
                type: "cookie",
              },
            ],
          },
        ],
        url: "https://www.linkedin.com/login",
      },
    ],
    ["login_id", "LI1"],
    ["step_id", "cookies"],
    ["type", "cookies"],
  ]),
});

const staticReplies: Record<string, string> = {
  "login/start/cookies": LINKEDIN_COOKIES_JSON,
  "login/start/dev.highest.matrix.line.email_login": LINE_FORM_JSON,
  "login/start/facebook": MESSENGER_COOKIES_JSON,
  "login/start/instagram": INSTAGRAM_COOKIES_JSON,
  "login/start/phone": PHONE_INPUT_JSON,
  "login/start/qr": QR_ONE_JSON,
  "login/step/FB1/cookies/cookies": DONE_JSON,
  "login/step/IG1/cookies/cookies": DONE_JSON,
  "login/step/LI1/cookies/cookies": DONE_JSON,
  "login/step/LINE1/dev.highest.matrix.line.enter_creds/user_input":
    JSON.stringify(LINE_PIN_STEP),
  "login/step/QR1/qr1/display_and_wait": QR_TWO_JSON,
  "login/step/WA1/tg-2fa/user_input": DONE_JSON,
};

/** The code the fake bridge ends a linking code's wait with. */
const givesUp = { code: "LOGIN_TIMEOUT" };

/** The failed links logged today, by their step. */
const linkErrors = async () =>
  (await recentEvents<{ error: string; step: string }>(1, "run.error")).filter(
    (e) => e.step.startsWith("bridge.link")
  );

const fakeBridgeResponse = (
  path: string,
  state: string,
  isTwoFactor: boolean,
  onWait: (done: () => void) => void
): Promise<Response> | Response => {
  if (path === "whoami") {
    return jsonReply(
      JSON.stringify({
        logins: [{ state: Object.fromEntries([["state_event", state]]) }],
      })
    );
  }
  const fixed = staticReplies[path];
  if (fixed !== undefined) {
    return jsonReply(fixed);
  }
  if (path === "login/step/WA1/phone-input/user_input") {
    return jsonReply(isTwoFactor ? TWO_FACTOR_JSON : PAIR_CODE_JSON);
  }
  if (path === "login/step/PASSKEY/phone-input/user_input") {
    return Response.json({
      login_id: "PASSKEY",
      step_id: "passkey",
      type: "webauthn",
    });
  }
  // A failed link, by what the login is named: the bridge's code, and words that name an account.
  const failed = /^login\/step\/FAIL-(\d+)-([\w.]+)\//u.exec(path);
  if (failed) {
    const code = failed[2] ?? "";
    return Response.json(
      {
        errcode: code.includes(".") ? code : `FI.MAU.WHATSAPP.${code}`,
        error: "about +33600000000",
      },
      { status: Number(failed[1]) }
    );
  }
  if (path === "login/step/WA9/fi.mau.whatsapp.login.code/display_and_wait") {
    return new Promise<void>((done: () => void) => {
      onWait(done);
    }).then(() =>
      givesUp.code === "PASSKEY"
        ? Response.json({
            login_id: "WA9",
            step_id: "passkey",
            type: "webauthn",
          })
        : Response.json(
            { errcode: `FI.MAU.WHATSAPP.${givesUp.code}`, error: "gave up" },
            { status: 400 }
          )
    );
  }
  if (path === "login/step/WA1/pair-code/display_and_wait") {
    return new Promise<void>((done: () => void) => {
      onWait(done);
    }).then(() => jsonReply(DONE_JSON));
  }
  return Response.json({ error: `unexpected path ${path}` }, { status: 404 });
};

const writeFakeConfigs = async (
  port: number
): Promise<Map<string, string | undefined>> => {
  const kept = new Map<string, string | undefined>();
  await Promise.all(
    NETWORKS_WITH_BRIDGE.map(async (name): Promise<void> => {
      const dir = join(BRIDGES, name);
      const cfg = join(dir, "config.yaml");
      const registration = join(dir, "registration.yaml");
      await mkdir(dir, { recursive: true });
      for (const file of [cfg, registration]) {
        kept.set(file, await readFile(file, "utf-8").catch(() => undefined));
      }
      await writeFile(registration, "id: made-up\n");
      await writeFile(
        cfg,
        `appservice:\n  port: ${port}\nprovisioning:\n  shared_secret: s3cret\n`
      );
    })
  );
  return kept;
};

const restoreFakeConfigs = async (
  kept: Map<string, string | undefined>
): Promise<void> => {
  await Promise.all(
    [...kept.entries()].map(([cfg, prev]): Promise<void> =>
      prev === undefined ? rm(cfg, { force: true }) : writeFile(cfg, prev)
    )
  );
};

const withFakeBridge = async (
  fn: (ctx: FakeBridgeContext) => Promise<void>
): Promise<void> => {
  const seen: { body: string; path: string }[] = [];
  let state = "LOGGED_OUT";
  let isTwoFactor = false;
  let release: (() => void) | undefined;
  const answer = async (
    ...args: Parameters<typeof fetch>
  ): Promise<Response> => {
    const req = new Request(...args);
    const url = new URL(req.url);
    if (url.host !== `127.0.0.1:${FAKE_BRIDGE_PORT}`) {
      return Response.json(
        { error: `unexpected ${url.host}` },
        { status: 404 }
      );
    }
    const path = url.pathname.replace("/_matrix/provision/v3/", "");
    seen.push({ body: await req.text(), path });
    return await fakeBridgeResponse(path, state, isTwoFactor, (done) => {
      release = done;
    });
  };
  const bridge = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(answer, { preconnect: fetch.preconnect })
  );
  const { sources } = readSettings();
  const prevHold = { ...HOLD };
  HOLD.ms = WIDE_HOLD_MS;
  const kept = await writeFakeConfigs(FAKE_BRIDGE_PORT);
  const stateFiles = [SECRETS.networkForms, join(BRIDGES, "sign-back-in.json")];
  for (const file of stateFiles) {
    kept.set(file, await readFile(file, "utf-8").catch(() => undefined));
    await rm(file, { force: true });
  }
  try {
    await fn({
      releaseWait: (): void => {
        release?.();
      },
      seen,
      setState: (next: string): void => {
        state = next;
      },
      setTelegramTwoFactor: (isEnabled: boolean): void => {
        isTwoFactor = isEnabled;
      },
    });
  } finally {
    bridge.mockRestore();
    await restoreFakeConfigs(kept);
    setSettings({ sources });
    Object.assign(HOLD, prevHold);
  }
};

describe("phone bridge reconnect: whatsapp phone code", () => {
  test("whatsapp starts with phone input and returns a copyable code step", async (): Promise<void> => {
    await withFakeBridge(async ({ seen }): Promise<void> => {
      const first = await reconnectMessagingNetwork(
        { network: "whatsapp" },
        PHONE
      );
      expect(seen.at(-1)?.path).toBe("login/start/phone");
      expect(first).toStrictEqual({
        status: "step",
        step: {
          fallbackFlow: "qr",
          fields: [
            {
              description:
                "Include the country code, for example +33612345678.",
              id: "phone",
              name: "Phone number",
              type: "phone_number",
            },
          ],
          instructions: "Enter your phone number in international format.",
          loginId: "WA1",
          stepId: "phone-input",
          type: "user_input",
        },
      });
      expectWire("reconnect_messaging_network_step", first);

      const code = await reconnectMessagingNetwork(
        {
          answers: { phone: "+33600000001" },
          loginId: "WA1",
          network: "whatsapp",
          stepId: "phone-input",
          type: "user_input",
        },
        PHONE
      );
      expect(code).toStrictEqual({
        status: "step",
        step: {
          display: { data: "ABCD-EFGH", type: "code" },
          fallbackFlow: "qr",
          instructions:
            "Enter this code in WhatsApp under Settings → Linked Devices → Link with phone number instead.",
          loginId: "WA1",
          stepId: "pair-code",
          type: "display_and_wait",
        },
      });
      expectWire("reconnect_messaging_network_display", code);
    });
  });
});

describe("phone bridge reconnect: wait and qr", () => {
  test("whatsapp display_and_wait holds across polls and completes once linked", async (): Promise<void> => {
    await withFakeBridge(async ({ releaseWait }): Promise<void> => {
      const waitStep = {
        loginId: "WA1",
        network: "whatsapp" as const,
        stepId: "pair-code",
        type: "display_and_wait" as const,
      };
      HOLD.ms = 0;
      const waiting = await reconnectMessagingNetwork(waitStep, PHONE);
      expect(waiting).toStrictEqual({
        loginId: "WA1",
        status: "waiting",
        stepId: "pair-code",
      });
      expectWire("reconnect_messaging_network_waiting", waiting);

      HOLD.ms = WIDE_HOLD_MS;
      releaseWait();
      const done = await reconnectMessagingNetwork(waitStep, PHONE);
      expect(done).toStrictEqual({
        network: "whatsapp",
        status: "done",
      });
      expectWire("reconnect_messaging_network_done", done);
    });
  });

  test("display_and_wait calls afterLinked when returning done after a restart or expired wait", async (): Promise<void> => {
    await withFakeBridge(async ({ setState }): Promise<void> => {
      setSettings({
        sources: readSettings().sources.filter((s) => s !== "line"),
      });
      setState("CONNECTED");
      const done = await reconnectMessagingNetwork(
        {
          loginId: "LINE_RESTART",
          network: "line",
          stepId: "pin-step",
          type: "display_and_wait",
        },
        PHONE
      );
      expect(done).toStrictEqual({ network: "line", status: "done" });
      expect(readSettings().sources).toContain("line");
    });
  });
});

/** One line of the bridge's log as it is when the phone took the code `agoMs` ago. */
const codeTakenLine = (agoMs: number, phoneCode = true): string =>
  `${JSON.stringify({
    action: "login",
    level: "debug",
    message:
      '<iq to="s.whatsapp.net" type="set"><link_code_companion_reg stage="companion_finish"/></iq>',
    phone_code: phoneCode,
    time: new Date(Date.now() - agoMs).toISOString(),
  })}\n`;

describe("phone bridge reconnect: a code WhatsApp took and never linked", () => {
  const LOG = join(BRIDGES, "whatsapp", "logs", "bridge.log");
  const waitStep = {
    loginId: "WA9",
    network: "whatsapp" as const,
    stepId: "fi.mau.whatsapp.login.code",
    type: "display_and_wait" as const,
  };
  const STALLED =
    "Not done: WhatsApp took the code but didn't finish linking. Scan the QR code in Life on your computer instead, with WhatsApp on your phone.";
  const look = { ...LINKING };
  /** Starts the wait over an old attempt's log, which says nothing of this one, then has `lines` written. */
  const waitThen = async (lines: string): Promise<void> => {
    await mkdir(join(BRIDGES, "whatsapp", "logs"), { recursive: true });
    await writeFile(LOG, codeTakenLine(300_000));
    HOLD.ms = 30;
    LINKING.lookMs = 5;
    expect((await reconnectMessagingNetwork(waitStep, PHONE)).status).toBe(
      "waiting"
    );
    await appendFile(LOG, lines);
  };
  afterEach(async (): Promise<void> => {
    Object.assign(LINKING, look);
    givesUp.code = "LOGIN_TIMEOUT";
    await rm(LOG, { force: true });
  });

  test("a minute after the phone took it, Life says so and offers the QR code", async (): Promise<void> => {
    await withFakeBridge(async ({ releaseWait }): Promise<void> => {
      await waitThen(codeTakenLine(61_000));
      HOLD.ms = WIDE_HOLD_MS;
      await expect(reconnectMessagingNetwork(waitStep, PHONE)).rejects.toThrow(
        STALLED
      );
      releaseWait();
    });
  });

  test("still inside its minute, a line of a QR sign-in or half a line: Life waits on", async (): Promise<void> => {
    for (const lines of [
      codeTakenLine(5000),
      codeTakenLine(61_000, false),
      codeTakenLine(61_000).trimEnd(),
    ]) {
      await withFakeBridge(async ({ releaseWait }): Promise<void> => {
        await waitThen(lines);
        expect((await reconnectMessagingNetwork(waitStep, PHONE)).status).toBe(
          "waiting"
        );
        // Ended as the bridge does by itself, so no wait is left for the next one.
        HOLD.ms = WIDE_HOLD_MS;
        releaseWait();
        await reconnectMessagingNetwork(waitStep, PHONE).catch(() => undefined);
      });
    }
  });

  /** What is logged of a link the bridge ends with `code`, before the stall was told or after it. */
  const loggedOf = async (code: string, isToldFirst: boolean) => {
    givesUp.code = code;
    const before = (await linkErrors()).length;
    const since = async () =>
      (await linkErrors()).slice(before).map((e) => e.step);
    const logged: string[][] = [];
    await withFakeBridge(async ({ releaseWait }): Promise<void> => {
      await waitThen(codeTakenLine(isToldFirst ? 61_000 : 5000));
      HOLD.ms = WIDE_HOLD_MS;
      if (!isToldFirst) {
        releaseWait();
      }
      await expect(reconnectMessagingNetwork(waitStep, PHONE)).rejects.toThrow(
        STALLED
      );
      logged.push(await since());
      releaseWait();
      await Bun.sleep(20);
      logged.push(await since());
    });
    return logged;
  };

  test("one failure is logged once, when the bridge ends it: its reason when it gives one, else the stall", async (): Promise<void> => {
    for (const [code, step] of [
      ["CLIENT_OUTDATED", "bridge.link.client-outdated"],
      ["LOGIN_TIMEOUT", "bridge.linking-code"],
      ["PASSKEY", "bridge.link.unknown-step"],
    ] as const) {
      expect(await loggedOf(code, false)).toEqual([[step], [step]]);
      expect(await loggedOf(code, true)).toEqual([[], [step]]);
    }
  });

  test("the bridge giving up after the phone took it reads the same; before, it is the bridge's own refusal", async (): Promise<void> => {
    await withFakeBridge(async ({ releaseWait }): Promise<void> => {
      await waitThen(codeTakenLine(5000));
      HOLD.ms = WIDE_HOLD_MS;
      releaseWait();
      await expect(reconnectMessagingNetwork(waitStep, PHONE)).rejects.toThrow(
        STALLED
      );
    });
    await withFakeBridge(async ({ releaseWait }): Promise<void> => {
      await waitThen("");
      HOLD.ms = WIDE_HOLD_MS;
      releaseWait();
      await expect(reconnectMessagingNetwork(waitStep, PHONE)).rejects.toThrow(
        "WhatsApp didn't accept that"
      );
    });
  });
});

describe("phone bridge reconnect: qr refresh", () => {
  test("whatsapp qr flow exposes phone fallback and preserves fallbackFlow on refresh", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      const qr = await reconnectMessagingNetwork(
        { flow: "qr", network: "whatsapp" },
        PHONE
      );
      expect(qr).toStrictEqual({
        status: "step",
        step: {
          display: { data: "2@fake-qr-payload-1", type: "qr" },
          fallbackFlow: "phone",
          instructions: "Scan the QR code.",
          loginId: "QR1",
          stepId: "qr1",
          type: "display_and_wait",
        },
      });
      const refreshed = await reconnectMessagingNetwork(
        {
          loginId: "QR1",
          network: "whatsapp",
          stepId: "qr1",
          type: "display_and_wait",
        },
        PHONE
      );
      expect(refreshed).toMatchObject({
        status: "step",
        step: {
          display: { data: "2@fake-qr-payload-2", type: "qr" },
          fallbackFlow: "phone",
          stepId: "qr2",
          type: "display_and_wait",
        },
      });
    });
  });
});

describe("phone bridge reconnect: line form and remembered form", () => {
  test("line uses remembered form when present and falls back to email/password input on phone when missing or rejected", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      const formStep = await reconnectMessagingNetwork(
        { network: "line" },
        PHONE,
        noop,
        { submitRememberedForm: () => Promise.resolve({ outcome: "none" }) }
      );
      expect(formStep).toStrictEqual({
        status: "step",
        step: {
          fields: [
            { id: "email", name: "Email", type: "email" },
            { id: "password", name: "Password", type: "password" },
          ],
          instructions: "Sign in with your LINE email.",
          loginId: "LINE1",
          stepId: "dev.highest.matrix.line.enter_creds",
          type: "user_input",
        },
      });

      const fromPhoneCreds = await reconnectMessagingNetwork(
        {
          answers: {
            email: "owner@example.test",
            password: "made-up-secret-value",
          },
          loginId: "LINE1",
          network: "line",
          stepId: "dev.highest.matrix.line.enter_creds",
          type: "user_input",
        },
        PHONE
      );
      expect(fromPhoneCreds).toStrictEqual({
        status: "step",
        step: {
          display: { data: "482913", type: "code" },
          instructions: "Open LINE and enter this PIN on your phone: 482913",
          loginId: "LINE1",
          stepId: "pin-step",
          type: "display_and_wait",
        },
      });
      const savedForms: unknown = JSON.parse(
        await readFile(SECRETS.networkForms, "utf-8")
      );
      expect(savedForms).toStrictEqual({
        line: {
          email: "owner@example.test",
          password: "made-up-secret-value",
        },
      });
      expect((await stat(SECRETS.networkForms)).mode % 0o1000).toBe(0o600);

      const pinStep = await reconnectMessagingNetwork(
        { network: "line" },
        PHONE,
        noop,
        {
          submitRememberedForm: () =>
            Promise.resolve({ outcome: "step", step: LINE_PIN_STEP }),
        }
      );
      expect(pinStep).toStrictEqual(fromPhoneCreds);

      const refusedFallback = await reconnectMessagingNetwork(
        { network: "line" },
        PHONE,
        noop,
        { submitRememberedForm: () => Promise.resolve({ outcome: "refused" }) }
      );
      expect(refusedFallback).toStrictEqual(formStep);
    });
  });
});

describe("phone bridge reconnect: browser cookies (instagram, messenger, linkedin)", () => {
  test("instagram, messenger and linkedin return cookies steps and complete without persisting cookies", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      const igStep = await reconnectMessagingNetwork(
        { network: "instagram" },
        PHONE
      );
      expect(igStep).toStrictEqual({
        status: "step",
        step: {
          cookies: {
            extractJs: "({ ig_did: window._sharedData?.device_id })",
            fields: [
              {
                id: "sessionid",
                required: true,
                sources: [
                  {
                    cookieDomain: ".instagram.com",
                    name: "sessionid",
                    type: "cookie",
                  },
                ],
              },
              {
                id: "csrftoken",
                required: true,
                sources: [
                  {
                    cookieDomain: ".instagram.com",
                    name: "csrftoken",
                    type: "cookie",
                  },
                ],
              },
            ],
            url: "https://www.instagram.com/accounts/login/",
            userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
            waitForUrlPattern: "^https://www\\.instagram\\.com/(?:$|direct/)",
          },
          instructions: "Sign in to Instagram.",
          loginId: "IG1",
          stepId: "cookies",
          type: "cookies",
        },
      });
      expectWire("reconnect_messaging_network_cookies", igStep);

      const igDone = await reconnectMessagingNetwork(
        {
          answers: { csrftoken: "c1", sessionid: "s1" },
          loginId: "IG1",
          network: "instagram",
          stepId: "cookies",
          type: "cookies",
        },
        PHONE
      );
      expect(igDone).toStrictEqual({ network: "instagram", status: "done" });

      const fbStep = await reconnectMessagingNetwork(
        { network: "messenger" },
        PHONE
      );
      expect(fbStep).toMatchObject({
        status: "step",
        step: {
          cookies: { url: "https://www.messenger.com/login/" },
          loginId: "FB1",
          type: "cookies",
        },
      });
      expect(
        await reconnectMessagingNetwork(
          {
            answers: { c_user: "10001" },
            loginId: "FB1",
            network: "messenger",
            stepId: "cookies",
            type: "cookies",
          },
          PHONE
        )
      ).toStrictEqual({ network: "messenger", status: "done" });

      const liStep = await reconnectMessagingNetwork(
        { network: "linkedin" },
        PHONE
      );
      expect(liStep).toMatchObject({
        status: "step",
        step: {
          cookies: { url: "https://www.linkedin.com/login" },
          loginId: "LI1",
          type: "cookies",
        },
      });
      expect(
        await reconnectMessagingNetwork(
          {
            answers: { li_at: "li-token" },
            loginId: "LI1",
            network: "linkedin",
            stepId: "cookies",
            type: "cookies",
          },
          PHONE
        )
      ).toStrictEqual({ network: "linkedin", status: "done" });

      await expect(readFile(SECRETS.networkForms, "utf-8")).rejects.toThrow();
    });
  });
});

describe("phone bridge reconnect refusals: gates", () => {
  test("a connected bridge is done with no login started; pending app keys are refused", async (): Promise<void> => {
    await withFakeBridge(async ({ setState }): Promise<void> => {
      setState("CONNECTED");
      expect(
        await reconnectMessagingNetwork({ network: "whatsapp" }, PHONE)
      ).toEqual({ network: "whatsapp", status: "done" });
      setState("LOGGED_OUT");

      await expect(
        reconnectMessagingNetwork({ network: "telegram" }, PHONE, noop, {
          pendingAppKeys: () =>
            Promise.resolve([{ isNumber: true, path: "network.api_id" }]),
        })
      ).rejects.toThrow(
        "Not done: Telegram needs its setup keys on your computer first."
      );
    });
  });
});

describe("phone adds a network", () => {
  test("a network not added yet is added, then its sign-in starts; the phone hears it is still working", async (): Promise<void> => {
    await withFakeBridge(async ({ setState }): Promise<void> => {
      setState("LOGGED_OUT");
      const added: string[] = [];
      const reports: unknown[] = [];
      const { pingMs } = HOLD;
      HOLD.pingMs = 5;
      const first = await reconnectMessagingNetwork(
        { network: "whatsapp" },
        PHONE,
        (step): void => {
          reports.push(step);
        },
        {
          ensureBridgeAdded: async (n) => {
            added.push(n.name);
            await Bun.sleep(30);
            return { needsKeys: false };
          },
          hasCompleteBridgeSetup: () => false,
        }
      ).finally(() => {
        HOLD.pingMs = pingMs;
      });
      expect(added).toEqual(["whatsapp"]);
      expect(reports).toContainEqual({ step: "waiting" });
      expect(first.status).toBe("step");
    });
  });

  test("one that waits for his own keys installs nothing", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      // Half added: its keys were still missing when it stopped.
      await rm(join(BRIDGES, "telegram", "registration.yaml"), { force: true });
      const added: string[] = [];
      await expect(
        reconnectMessagingNetwork({ network: "telegram" }, PHONE, noop, {
          ensureBridgeAdded: (n) => {
            added.push(n.name);
            return Promise.resolve({ needsKeys: true });
          },
        })
      ).rejects.toThrow("needs its setup keys on your computer first");
      expect(added).toEqual([]);
    });
  });

  test("Life's own registration goes in whole, and never over a key of his", async (): Promise<void> => {
    await withFakeBridge(async ({ setState }): Promise<void> => {
      setState("LOGGED_OUT");
      const carried = {
        "network.api_hash": "0123456789abcdef".repeat(2),
        "network.api_id": "42",
      };
      const idPending = { isNumber: true, path: "network.api_id" };
      const hashPending = { isNumber: false, path: "network.api_hash" };
      const saved: Record<string, string>[] = [];
      const startWith = (pending: (typeof idPending)[]) =>
        reconnectMessagingNetwork({ network: "telegram" }, PHONE, noop, {
          carriedAppKeys: () => carried,
          ensureBridgeAdded: () => Promise.resolve({ needsKeys: true }),
          hasCompleteBridgeSetup: () => false,
          pendingAppKeys: () => Promise.resolve(pending),
          saveAppKeys: (_n, keys) => {
            saved.push(keys);
            return Promise.resolve();
          },
        });
      expect((await startWith([idPending, hashPending])).status).toBe("step");
      expect(saved).toEqual([carried]);
      // Both his: nothing of Life's is written.
      expect((await startWith([])).status).toBe("step");
      // One his, one missing: still his to finish.
      await expect(startWith([hashPending])).rejects.toThrow(
        "needs its setup keys on your computer first"
      );
      expect(saved).toEqual([carried]);
    });
  });

  test("no other app or agent adds one", async (): Promise<void> => {
    const added: string[] = [];
    await expect(
      reconnectMessagingNetwork(
        { network: "line" },
        { isOwnersApp: false },
        noop,
        {
          ensureBridgeAdded: (n) => {
            added.push(n.name);
            return Promise.resolve({ needsKeys: false });
          },
          hasCompleteBridgeSetup: () => false,
        }
      )
    ).rejects.toThrow(PHONE_RECONNECT_REFUSAL);
    expect(added).toEqual([]);
  });
});

describe("phone bridge reconnect: telegram 2fa password", () => {
  test("telegram password step is returned and submitted over the phone connector", async (): Promise<void> => {
    await withFakeBridge(async ({ setTelegramTwoFactor }): Promise<void> => {
      setTelegramTwoFactor(true);
      const twoFactorStep = await reconnectMessagingNetwork(
        {
          answers: { phone: "+33600000001" },
          loginId: "WA1",
          network: "telegram",
          stepId: "phone-input",
          type: "user_input",
        },
        PHONE,
        noop,
        { pendingAppKeys: () => Promise.resolve([]) }
      );
      expect(twoFactorStep).toStrictEqual({
        status: "step",
        step: {
          fields: [{ id: "password", name: "Password", type: "password" }],
          instructions: "Enter your Telegram two-step verification password.",
          loginId: "WA1",
          stepId: "tg-2fa",
          type: "user_input",
        },
      });
      setTelegramTwoFactor(false);

      const done = await reconnectMessagingNetwork(
        {
          answers: { password: "made-up-secret-value" },
          loginId: "WA1",
          network: "telegram",
          stepId: "tg-2fa",
          type: "user_input",
        },
        PHONE
      );
      expect(done).toStrictEqual({ network: "telegram", status: "done" });
      await expect(readFile(SECRETS.networkForms, "utf-8")).rejects.toThrow();
    });
  });
});

describe("phone bridge reconnect: why a link failed", () => {
  test("the bridge's own reason is logged by its code alone, and his own slips are not", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      const loggedFor = async (login: string) => {
        const before = (await linkErrors()).length;
        await reconnectMessagingNetwork(
          {
            answers: { phone: "+33600000000" },
            loginId: login,
            network: "whatsapp",
            stepId: "phone-input",
            type: "user_input",
          },
          PHONE
        ).catch(() => undefined);
        return (await linkErrors()).slice(before);
      };
      const outdated = await loggedFor("FAIL-500-CLIENT_OUTDATED");
      expect(outdated.map((e) => e.step)).toEqual([
        "bridge.link.client-outdated",
      ]);
      expect(JSON.stringify(outdated)).not.toContain("33600000000");
      expect(
        (await loggedFor("FAIL-400-RATE_LIMITED")).map((e) => e.step)
      ).toEqual(["bridge.link.rate-limited"]);
      expect(
        (await loggedFor("FAIL-410-FI.MAU.BRIDGE.LOGIN_DISCONNECTED")).map(
          (e) => e.step
        )
      ).toEqual(["bridge.link.disconnected"]);
      expect(await loggedFor("FAIL-400-PHONE_NUMBER_TOO_SHORT")).toEqual([]);
      expect(await loggedFor("FAIL-400-LOGIN_TIMEOUT")).toEqual([]);
      expect(await loggedFor("FAIL-410-FI.MAU.BRIDGE.LOGIN_TIMED_OUT")).toEqual(
        []
      );
      const words = await loggedFor("FAIL-500-for33600000000");
      expect(words.map((e) => [e.step, e.error])).toEqual([
        ["bridge.link", "No code from the bridge"],
      ]);
    });
  });

  test("LINE's remembered sign-in hands on no unknown step either", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      const before = (await linkErrors()).length;
      await expect(
        reconnectMessagingNetwork({ network: "line" }, PHONE, noop, {
          submitRememberedForm: () =>
            Promise.resolve({
              outcome: "step",
              step: {
                ...LINE_PIN_STEP,
                ...Object.fromEntries([["type", "webauthn"]]),
              },
            }),
        })
      ).rejects.toThrow("LINE asked for a step this version of Life");
      expect((await linkErrors()).slice(before).map((e) => e.step)).toEqual([
        "bridge.link.unknown-step",
      ]);
    });
  });

  test("a step Life doesn't know is said and logged, never handed on", async (): Promise<void> => {
    await withFakeBridge(async (): Promise<void> => {
      const before = (await linkErrors()).length;
      await expect(
        reconnectMessagingNetwork(
          {
            answers: { phone: "+33600000000" },
            loginId: "PASSKEY",
            network: "whatsapp",
            stepId: "phone-input",
            type: "user_input",
          },
          PHONE
        )
      ).rejects.toThrow(
        "WhatsApp asked for a step this version of Life can't do yet."
      );
      expect((await linkErrors()).slice(before).map((e) => e.step)).toEqual([
        "bridge.link.unknown-step",
      ]);
    });
  });
});
