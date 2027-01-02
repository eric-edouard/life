import { describe, expect, test as it, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import type { NewName } from "./admin";
import { adminHandler, claimOf, newNameAlertOf, tokenOf } from "./admin";
import { CAA_NONE } from "./dns";
import type { Store } from "./store";
import { openStore } from "./store";

const KEY_LENGTH = 64;
const secret = "s".repeat(KEY_LENGTH);
const mac = "a".repeat(KEY_LENGTH);
const at = new Date("2026-12-11T10:00:00Z");
const MONTH_AGO = new Date("2026-11-10T10:00:00Z");
const ORIGIN = "https://relay.example.test:8443";
const FORBIDDEN = 403;
const RESUME_TOKEN = /name="token" value="(?<token>resume\.[^"]+)"/u;
const LINK = /https:\S+/u;
const added: NewName = { at, cap: 10, count: 3, macId: mac, name: "sam-notes" };

interface KillSwitch {
  caa: Map<string, string>;
  closed: string[];
  done: () => Promise<void>;
  get: (token: string) => Promise<Response>;
  handle: (req: Request) => Promise<Response>;
  path: string;
  post: (token: string, action: string) => Promise<Response>;
  store: Store;
}

const killSwitch = async (): Promise<KillSwitch> => {
  const dir = await mkdtemp(join(tmpdir(), "relay-admin-"));
  const path = join(dir, "relay.sqlite");
  const store = openStore(path);
  store.add("sam-notes", mac, "acct", at.toISOString());
  const caa = new Map<string, string>();
  const closed: string[] = [];
  const handle = adminHandler({
    closeMac: (id: string): void => {
      closed.push(id);
    },
    dns: {
      setNameRecords: (name: string, record: string): Promise<void> => {
        caa.set(name, record);
        return Promise.resolve();
      },
      txt: (): Promise<string[]> => Promise.resolve([]),
    },
    now: (): Date => at,
    secret,
    store,
  });
  return {
    caa,
    closed,
    done: (): Promise<void> => rm(dir, { force: true, recursive: true }),
    get: (token: string): Promise<Response> =>
      handle(
        new Request(`${ORIGIN}/_admin/kill?token=${encodeURIComponent(token)}`)
      ),
    handle,
    path,
    post: (token: string, action: string): Promise<Response> =>
      handle(
        new Request(`${ORIGIN}/_admin/kill`, {
          body: new URLSearchParams({ action, token }),
          method: "POST",
        })
      ),
    store,
  };
};

const killToken = tokenOf(secret, "kill", "sam-notes", at);

describe("the kill switch", (): void => {
  test("relay-kill-switch: GET only shows two buttons; revoke-pause retires, writes the no-issue CAA, closes the Mac and pauses across a reopen", async (): Promise<void> => {
    const { caa, closed, done, get, path, post, store } = await killSwitch();
    const shown = await (await get(killToken)).text();
    expect([shown.includes("revoke-pause"), closed, caa.size]).toStrictEqual([
      true,
      [],
      0,
    ]);
    const html = await (await post(killToken, "revoke-pause")).text();
    expect(store.macOfHost("sam-notes", "sam-notes.hostedbyme.app")).toBeNull();
    expect([caa.get("sam-notes"), closed]).toStrictEqual([CAA_NONE, [mac]]);
    expect(openStore(path).isSignupsPaused()).toBe(true);
    expect(html).toMatch(RESUME_TOKEN);
    await done();
  });

  it("resume: the confirmation's signed resume button lifts the pause; a kill token can't resume, a resume token can't revoke", async (): Promise<void> => {
    const { done, path, post } = await killSwitch();
    const html = await (await post(killToken, "revoke-pause")).text();
    const resume = RESUME_TOKEN.exec(html)?.groups?.token ?? "";
    expect((await post(killToken, "resume")).status).toBe(FORBIDDEN);
    expect((await post(resume, "revoke")).status).toBe(FORBIDDEN);
    expect((await post(resume, "resume")).ok).toBe(true);
    expect(openStore(path).isSignupsPaused()).toBe(false);
    await done();
  });

  it("revoke alone leaves sign-ups open", async (): Promise<void> => {
    const { done, post, store } = await killSwitch();
    await post(killToken, "revoke");
    expect(store.byName("sam-notes")?.retired_at).not.toBeNull();
    expect(store.isSignupsPaused()).toBe(false);
    await done();
  });

  it("relay-kill-form-4kb: a POST body past 4 KB is 413, read no further, and changes nothing", async (): Promise<void> => {
    const { done, handle, store } = await killSwitch();
    const body = new URLSearchParams({
      action: "revoke-pause",
      pad: "x".repeat(4096),
      token: killToken,
    });
    const res = await handle(
      new Request(`${ORIGIN}/_admin/kill`, { body, method: "POST" })
    );
    expect(res.status).toBe(413);
    expect(store.byName("sam-notes")?.retired_at).toBeNull();
    await done();
  });
});

describe("the kill switch's tokens", (): void => {
  test("relay-kill-switch-bad-token: a missing, tampered, foreign or expired token is a bare 403 and changes nothing", async (): Promise<void> => {
    const { done, get, post, store } = await killSwitch();
    const bad = [
      "",
      killToken.replace("sam-notes", "kim-notes"),
      `${killToken}x`,
      `${killToken}.extra`,
      tokenOf("t".repeat(KEY_LENGTH), "kill", "sam-notes", at),
      tokenOf(secret, "kill", "sam-notes", MONTH_AGO),
    ];
    const answers = await Promise.all(
      bad.flatMap((token: string): Promise<Response>[] => [
        get(token),
        post(token, "revoke-pause"),
      ])
    );
    expect(
      new Set(answers.map((res: Response): number => res.status))
    ).toStrictEqual(new Set([FORBIDDEN]));
    expect(store.byName("sam-notes")?.retired_at).toBeNull();
    expect(store.isSignupsPaused()).toBe(false);
    await done();
  });
});

describe("the new-name mail", (): void => {
  const settings = new Map([
    ["RELAY_ADMIN_SECRET", secret],
    ["RELAY_ALERT_EMAIL_FROM", "Relay <alerts@relay.example.test>"],
    ["RELAY_ALERT_EMAIL_TO", "operator@relay.example.test"],
    ["RELAY_ALERT_RESEND_KEY", "re_test"],
    ["RELAY_PUBLIC_ORIGIN", ORIGIN],
  ]);
  const env = (key: string): string | undefined => settings.get(key);

  test("relay-new-name-alert: one loud mail with its subject, count, kill link and a timeout", async (): Promise<void> => {
    const sent: { init: RequestInit; url: string }[] = [];
    await newNameAlertOf(
      env,
      (url: string, init: RequestInit): Promise<Response> => {
        sent.push({ init, url });
        return Promise.resolve(new Response("{}"));
      }
    )(added);
    const rawBody = sent[0]?.init.body;
    const body = z
      .object({ subject: z.string(), text: z.string() })
      .parse(JSON.parse(typeof rawBody === "string" ? rawBody : "{}"));
    expect([sent[0]?.url, body.subject]).toStrictEqual([
      "https://api.resend.com/emails",
      "🚨 [LIFE RELAY] New subdomain registered: sam-notes.hostedbyme.app (3/10 this week)",
    ]);
    expect(sent[0]?.init.signal).toBeInstanceOf(AbortSignal);
    const token = new URL(LINK.exec(body.text)?.[0] ?? ORIGIN).searchParams.get(
      "token"
    );
    expect(claimOf(secret, token ?? "", at)).toStrictEqual({
      kind: "kill",
      name: "sam-notes",
    });
  });

  it("never throws on a Resend failure, and sends nothing with its settings unset", async (): Promise<void> => {
    await newNameAlertOf(env, (): Promise<Response> =>
      Promise.reject(new Error("down"))
    )(added);
    const unset: string[] = [];
    await newNameAlertOf(
      (): undefined => undefined,
      (url: string): Promise<Response> => {
        unset.push(url);
        return Promise.resolve(new Response());
      }
    )(added);
    expect(unset).toStrictEqual([]);
  });
});

test("the alias kill link closes both routes and denies issuance on both names", async () => {
  const { store, post, caa, closed, done } = await killSwitch();
  try {
    store.addAlias("second-name", mac, at.toISOString());
    await post(tokenOf(secret, "kill", "second-name", at), "revoke");
    expect(closed).toEqual([mac]);
    for (const label of ["sam-notes", "second-name"]) {
      expect(caa.get(label)).toBe(CAA_NONE);
      expect(store.macOfHost(label, "")).toBeNull();
    }
  } finally {
    await done();
  }
});
