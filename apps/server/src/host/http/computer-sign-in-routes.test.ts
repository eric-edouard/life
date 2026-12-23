import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { z } from "zod";

import { MIN } from "../../core/clock";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { startGoogleSignIn } from "../setup/google-phone-sign-in";
import type { PhoneSignInDeps } from "../setup/phone-sign-in";
import { createPhoneSignIn } from "../setup/phone-sign-in";
import {
  callbackOf,
  deliverRedirect,
  redirectOf,
} from "../setup/sign-in-redirect";
import type { Admitted } from "./auth";
import { computerSignInRoutes } from "./computer-sign-in-routes";
import * as macLink from "./mac-link";

// The made-up sign-in server: a program on this computer waiting on loopback, as Claude's and Codex's CLIs do, and the
// page that would send his browser back to it.

const PHONE = { phone: true };
const STATE = "made-up-state";
const link = spyOn(macLink, "isOverMacLink");

let seen: string[] = [];
let phase = "waiting";
let waiting: ReturnType<typeof Bun.serve>;
const callbackUrl = () => `http://localhost:${waiting.port}/auth/callback`;
const pageUrl = () =>
  `https://auth.example.test/authorize?redirect_uri=${encodeURIComponent(callbackUrl())}&state=${STATE}`;

beforeEach(() => {
  seen = [];
  phase = "waiting";
  link.mockReturnValue(true);
  waiting = Bun.serve({
    fetch: (request) => {
      const url = new URL(request.url);
      seen.push(url.pathname);
      if (url.pathname === "/auth/callback") {
        // As Codex does: its sign-in ends on a second page of its own.
        return Response.redirect(new URL("/success", url).href, 302);
      }
      phase = "succeeded";
      return new Response("done");
    },
    hostname: "127.0.0.1",
    port: 0,
  });
});
afterEach(() => waiting.stop(true));

const asked: string[] = [];
const reply = (body: string) => {
  const ask = z
    .object({ instanceId: z.string().optional(), op: z.string() })
    .parse(JSON.parse(body));
  asked.push(ask.op);
  if (ask.op === "list") {
    return {
      json: [
        { canSignIn: true, instanceId: "codex", label: "Codex" },
        { canSignIn: false, instanceId: "claudeAgent", label: "Claude" },
      ],
      kind: "done" as const,
    };
  }
  if (ask.instanceId === "device") {
    return {
      json: {
        flowId: "f",
        phase: "waiting",
        url: "https://auth.example.test/device",
        userCode: "AB-12",
      },
      kind: "done" as const,
    };
  }
  return {
    json: { flowId: "f", phase, url: pageUrl() },
    kind: "done" as const,
  };
};

const providers: PhoneSignInDeps["providers"] = (body) =>
  Promise.resolve(reply(body));

const deps: Partial<PhoneSignInDeps> = {
  googleAccounts: () =>
    Promise.resolve([{ address: "ana@example.test", valid: false }]),
  ownerEmail: () => "sam@example.test",
  providers,
  wait: () => Promise.resolve(),
};

const app = (
  extra: Record<string, unknown>,
  signIn = createPhoneSignIn(deps)
) => {
  const routes = new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId: "x",
        extra,
        scopes: [],
        token: "t",
      } as AuthInfo);
      return next();
    })
    .route("/", computerSignInRoutes(signIn));
  return (path: string, body?: unknown) =>
    routes.request(
      path,
      body === undefined
        ? undefined
        : { body: JSON.stringify(body), method: "POST" }
    );
};

const Started = z.object({ flow: z.string(), url: z.string() });
const AGENTS = { account: "codex", what: "agents" };
const answer = (query = `code=one-time&state=${STATE}`) =>
  `${callbackUrl()}?${query}`;

test("computer-sign-in-phone-only: no agent, other app or call outside the Mac link starts or finishes a sign-in", async () => {
  const everyCall = (extra: Record<string, unknown>) => {
    const call = app(extra);
    return Promise.all([
      call("/computer-sign-in"),
      call("/computer-sign-in/start", AGENTS),
      call("/computer-sign-in/finish", { callback: answer(), flow: "f" }),
      call("/computer-sign-in/cancel", { flow: "f" }),
    ]).then((all) => all.map((r) => r.status));
  };
  asked.length = 0;
  for (const extra of [{}, { agent: "coder" }, { agent: "coder", ...PHONE }]) {
    expect(await everyCall(extra)).toEqual([403, 403, 403, 403]);
  }
  link.mockReturnValue(false);
  expect(await everyCall(PHONE)).toEqual([403, 403, 403, 403]);
  expect(asked).toEqual([]);
});

test("computer-sign-in-finishes: the page's end reaches the program waiting for it, once", async () => {
  const call = app(PHONE);
  const offer: unknown = await (await call("/computer-sign-in")).json();
  expect(offer).toEqual({
    accounts: [{ id: "codex", label: "Codex" }],
    googleAddress: "ana@example.test",
  });
  // The phone's `ComputerSignInOffer` decodes this one.
  expectWire("computer-sign-in", offer);
  const { flow, url } = Started.parse(
    await (await call("/computer-sign-in/start", AGENTS)).json()
  );
  expect(url).toBe(pageUrl());
  // Another sign-in's state, another address and another flow: refused, and the open one stays.
  for (const [body, words] of [
    [{ callback: answer("code=one-time&state=other"), flow }, "doesn’t belong"],
    [
      {
        callback: `http://localhost:${waiting.port}/elsewhere?code=1&state=${STATE}`,
        flow,
      },
      "doesn’t belong",
    ],
    [{ callback: answer(), flow: "another" }, "no longer open"],
  ] as const) {
    const refused = await call("/computer-sign-in/finish", body);
    expect(refused.status).toBe(409);
    const why = await refused.text();
    expect(why).toContain(words);
    expect(why).not.toContain("one-time");
  }
  expect(seen).toEqual([]);
  expect(
    (await call("/computer-sign-in/finish", { callback: answer(), flow }))
      .status
  ).toBe(200);
  expect(seen).toEqual(["/auth/callback", "/success"]);
  const reused = await call("/computer-sign-in/finish", {
    callback: answer(),
    flow,
  });
  expect(reused.status).toBe(409);
  expect(await reused.text()).toContain("no longer open");
});

test("computer-sign-in-lapses: an old or cancelled sign-in takes nothing", async () => {
  let now = 0;
  const call = app(PHONE, createPhoneSignIn({ ...deps, now: () => now }));
  const start = async () =>
    Started.parse(await (await call("/computer-sign-in/start", AGENTS)).json())
      .flow;
  const old = await start();
  now = 11 * MIN;
  expect(
    (await call("/computer-sign-in/finish", { callback: answer(), flow: old }))
      .status
  ).toBe(409);
  const cancelled = await start();
  asked.length = 0;
  await call("/computer-sign-in/cancel", { flow: cancelled });
  expect(asked).toEqual(["cancel-sign-in"]);
  expect(
    (
      await call("/computer-sign-in/finish", {
        callback: answer(),
        flow: cancelled,
      })
    ).status
  ).toBe(409);
  expect(seen).toEqual([]);
});

test("computer-sign-in-device-code: what can't be caught stays on the computer, and is cancelled", async () => {
  const call = app(PHONE);
  asked.length = 0;
  const start = await call("/computer-sign-in/start", {
    account: "device",
    what: "agents",
  });
  expect(await start.json()).toEqual({ atComputer: true });
  expect(asked).toContain("cancel-sign-in");
});

test("computer-sign-in-redirect: only an https page redirecting to loopback with a state can be caught", () => {
  const page = (redirect: string, scheme = "https", state = "&state=s") =>
    `${scheme}://auth.example.test/a?redirect_uri=${encodeURIComponent(redirect)}${state}`;
  const redirect = redirectOf(page("http://127.0.0.1:50244/oauth2/callback"));
  expect(redirect?.uri.port).toBe("50244");
  for (const refused of [
    page("http://127.0.0.1:50244/c", "http"),
    page("https://console.example.test/code"),
    page("http://example.test:80/c"),
    page("http://localhost/c"),
    page("http://localhost:1455/c", "https", ""),
  ]) {
    expect(redirectOf(refused)).toBeNull();
  }
  if (!redirect) {
    throw new Error("unreachable");
  }
  const at = "http://127.0.0.1:50244/oauth2/callback";
  expect(callbackOf(redirect, `${at}?state=s&code=1`)).not.toBeNull();
  expect(
    callbackOf(redirect, `${at}?state=s&error=access_denied`)
  ).not.toBeNull();
  for (const query of [
    "code=1",
    "state=s",
    "state=s&state=s&code=1",
    "state=s&code=1&code=2",
  ]) {
    expect(callbackOf(redirect, `${at}?${query}`)).toBeNull();
  }
});

test("computer-sign-in-abandoned: a sign-in nobody finishes is ended when it lapses", async () => {
  jest.useFakeTimers();
  try {
    await createPhoneSignIn(deps).start({ account: "codex", what: "agents" });
    asked.length = 0;
    jest.advanceTimersByTime(10 * MIN);
    expect(asked).toEqual(["cancel-sign-in"]);
  } finally {
    jest.useRealTimers();
  }
});

test("computer-sign-in-two-starts: the second ends the first before asking for its own", async () => {
  const signIn = createPhoneSignIn(deps);
  asked.length = 0;
  const ask = { account: "codex", what: "agents" } as const;
  await Promise.all([signIn.start(ask), signIn.start(ask)]);
  expect(asked).toEqual(["sign-in", "cancel-sign-in", "sign-in"]);
});

/** A sign-in that never shows its page, and only its first reply names the flow. */
const pageless = (isReadable: boolean) => {
  const ops: string[] = [];
  const signIn = createPhoneSignIn({
    ...deps,
    providers: (body) => {
      const { op } = z.object({ op: z.string() }).parse(JSON.parse(body));
      ops.push(op);
      if (op === "sign-in-state" && !isReadable) {
        return Promise.reject(new Error("away"));
      }
      const flow = op === "sign-in" ? { flowId: "f" } : {};
      return Promise.resolve({
        json: { ...flow, phase: "starting" },
        kind: "done",
      });
    },
  });
  return { ops, signIn };
};

test("computer-sign-in-no-page: a start that never shows its page leaves no flow open", async () => {
  const { ops, signIn } = pageless(true);
  expect(await signIn.start({ account: "codex", what: "agents" })).toEqual({
    atComputer: true,
  });
  expect(ops.at(-1)).toBe("cancel-sign-in");
});

test("computer-sign-in-unreadable: a state that can't be read leaves no flow open", async () => {
  const { ops, signIn } = pageless(false);
  await expect(
    signIn.start({ account: "codex", what: "agents" })
  ).rejects.toThrow("away");
  expect(ops.at(-1)).toBe("cancel-sign-in");
});

test("computer-sign-in-slow-program: a code it already holds is never sent twice, and slowness is no failure", async () => {
  const hits: string[] = [];
  const slow = Bun.serve({
    fetch: () => {
      hits.push("127.0.0.1");
      return Promise.withResolvers<Response>().promise;
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const other = Bun.serve({
    fetch: () => {
      hits.push("::1");
      return new Response("done");
    },
    hostname: "::1",
    port: slow.port,
  });
  try {
    await deliverRedirect(
      new URL(`http://localhost:${slow.port}/c?code=1`),
      200
    );
    expect(hits).toEqual(["127.0.0.1"]);
  } finally {
    await slow.stop(true);
    await other.stop(true);
  }
});

test.skipIf(process.platform === "win32")(
  "computer-sign-in-other-account: a sign-in with another address says so, without quoting gog",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "life-fake-gog-"));
    const path = process.env.PATH;
    writeFileSync(
      join(dir, "gog"),
      `#!/bin/sh
echo "Visit this URL to authorize:" >&2
echo "https://accounts.example.test/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A50244%2Foauth2%2Fcallback&state=${STATE}" >&2
read -r pasted
echo "exchange code: authorized as bea@example.test, expected ana@example.test" >&2
exit 1
`
    );
    chmodSync(join(dir, "gog"), 0o700);
    process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
    try {
      const google = await startGoogleSignIn("ana@example.test", {
        run: () =>
          Promise.resolve({
            code: 0,
            stderr: "",
            stdout: JSON.stringify({ clients: [{ client: "life" }] }),
          }),
      });
      await expect(
        google.finish("http://127.0.0.1:50244/oauth2/callback?code=1")
      ).rejects.toThrow(
        /^You signed in with another Google account\. Choose the address you typed\.$/u
      );
    } finally {
      process.env.PATH = path;
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

test.skipIf(process.platform === "win32")(
  "computer-sign-in-google: gog takes the page's end on stdin, never as an argument",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "life-fake-gog-"));
    const path = process.env.PATH;
    writeFileSync(
      join(dir, "gog"),
      `#!/bin/sh
echo "$@" > '${dir}/argv'
echo "Visit this URL to authorize:" >&2
echo "https://accounts.example.test/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A50244%2Foauth2%2Fcallback&state=${STATE}" >&2
read -r pasted
echo "$pasted" > '${dir}/stdin'
echo '{}'
`
    );
    chmodSync(join(dir, "gog"), 0o700);
    process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
    try {
      const signIn = createPhoneSignIn({
        ...deps,
        google: (address) =>
          startGoogleSignIn(address, {
            run: () =>
              Promise.resolve({
                code: 0,
                stderr: "",
                stdout: JSON.stringify({ clients: [{ client: "life" }] }),
              }),
          }),
      });
      const call = app(PHONE, signIn);
      const { flow } = Started.parse(
        await (
          await call("/computer-sign-in/start", {
            address: "ana@example.test",
            what: "google",
          })
        ).json()
      );
      const callback = `http://127.0.0.1:50244/oauth2/callback?code=one-time&state=${STATE}`;
      expect(
        (await call("/computer-sign-in/finish", { callback, flow })).status
      ).toBe(200);
      expect(readFileSync(join(dir, "stdin"), "utf8").trim()).toBe(callback);
      const argv = readFileSync(join(dir, "argv"), "utf8");
      expect(argv).toContain("--manual");
      expect(argv).toContain("--gmail-scope=read-send");
      expect(argv).not.toContain("one-time");
    } finally {
      process.env.PATH = path;
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
