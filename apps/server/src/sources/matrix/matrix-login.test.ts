import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BRIDGES } from "./matrix-homeserver";
import {
  bridgeBlockOf,
  hasStates,
  readBlock,
  readLogins,
  signInOf,
  startLogin,
  submitLoginStep,
} from "./matrix-login";

test("a bridge that isn't set up or running is a reason it is blocked, never a throw", async () => {
  expect(await readBlock("nowhere")).toBe("nowhere isn't connected right now");
  // In the words of the app he knows, never a connection error.
  expect(await readBlock("whatsapp")).toBe(
    "WhatsApp isn't connected right now"
  );
});

test("a bridge is blocked only when never linked or in a state it won't leave by itself", () => {
  expect(bridgeBlockOf("whatsapp", [])).toContain("not linked");
  expect(
    bridgeBlockOf("whatsapp", [{ state: { state_event: "CONNECTED" } }])
  ).toBeUndefined();
  expect(
    bridgeBlockOf("whatsapp", [
      { state: { state_event: "TRANSIENT_DISCONNECT" } },
    ])
  ).toBeUndefined();
  expect(
    bridgeBlockOf("whatsapp", [
      {
        state: {
          message: "logged out on the phone",
          state_event: "BAD_CREDENTIALS",
        },
      },
    ])
  ).toBe("whatsapp bridge BAD_CREDENTIALS: logged out on the phone");
});

test("he must sign a bridge in when a login is signed out or none was ever made, never while it works or comes back", () => {
  expect(signInOf([])).toBe("never-linked");
  expect(signInOf([{ state: { state_event: "LOGGED_OUT" } }])).toBe(
    "signed-out"
  );
  expect(signInOf([{ state: { state_event: "CONNECTED" } }])).toBeUndefined();
  expect(
    signInOf([{ state: { state_event: "TRANSIENT_DISCONNECT" } }])
  ).toBeUndefined();
});

test("a login goes step by step: his answers to each field, a code shown, until it's linked", async () => {
  const seen: { body: string; path: string }[] = [];
  const steps = [
    {
      login_id: "L",
      step_id: "s1",
      type: "user_input",
      user_input: {
        fields: [
          { id: "email", name: "Email" },
          { id: "password", type: "password" },
        ],
      },
    },
    {
      display_and_wait: { data: "123-456", type: "code" },
      login_id: "L",
      step_id: "s2",
      type: "display_and_wait",
    },
    {
      complete: { user_login_id: "u1" },
      login_id: "L",
      step_id: "s3",
      type: "complete",
    },
  ];
  const server = Bun.serve({
    async fetch(req) {
      seen.push({ body: await req.text(), path: new URL(req.url).pathname });
      return Response.json(steps[seen.length - 1]);
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const dir = join(BRIDGES, "testnet");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "config.yaml"),
    `appservice:\n  port: ${server.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
  try {
    const first = await startLogin("testnet", "password");
    const shown = await submitLoginStep("testnet", first, {
      email: "given-email",
      password: "secret-password",
    });
    expect(shown.display_and_wait?.data).toBe("123-456");
    const done = await submitLoginStep("testnet", shown, {});
    expect(done.complete?.user_login_id).toBe("u1");
  } finally {
    await server.stop();
  }
  expect(seen.map((s) => s.path)).toEqual([
    "/_matrix/provision/v3/login/start/password",
    "/_matrix/provision/v3/login/step/L/s1/user_input",
    "/_matrix/provision/v3/login/step/L/s2/display_and_wait",
  ]);
  expect(JSON.parse(seen[1]?.body ?? "{}")).toEqual({
    email: "given-email",
    password: "secret-password",
  });
});

test("a bridge just started has logins with no state yet: not settled until each reports one", () => {
  expect(hasStates([{ state: { state_event: "CONNECTED" } }, {}])).toBe(false);
  expect(hasStates([{ state: { state_event: "" } }])).toBe(false);
  expect(hasStates([{ state: { state_event: "BAD_CREDENTIALS" } }])).toBe(true);
  expect(hasStates([])).toBe(true); // not linked is settled: bridgeBlockOf says so
});

test("readLogins and startLogin accept null optional fields from mautrix-go", async () => {
  const server = Bun.serve({
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname.endsWith("/whoami")) {
        return Response.json({
          logins: [
            { state: null },
            { state: { message: null, state_event: "CONNECTED" } },
          ],
        });
      }
      return Response.json({
        complete: null,
        cookies: null,
        display_and_wait: null,
        instructions: null,
        login_id: "L",
        step_id: "s1",
        type: "user_input",
        user_input: {
          fields: [{ description: null, id: "email", name: null, type: null }],
        },
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const dir = join(BRIDGES, "nulltest");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "config.yaml"),
    `appservice:\n  port: ${server.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
  try {
    const logins = await readLogins("nulltest");
    expect(logins).toHaveLength(2);
    expect(logins[0]?.state).toBeUndefined();
    expect(logins[1]?.state?.message).toBeUndefined();
    expect(logins[1]?.state?.state_event).toBe("CONNECTED");
    const step = await startLogin("nulltest", "password");
    expect(step.complete).toBeUndefined();
    expect(step.instructions).toBeUndefined();
    expect(step.user_input?.fields?.[0]?.id).toBe("email");
    expect(step.user_input?.fields?.[0]?.name).toBeUndefined();
  } finally {
    await server.stop();
  }
});

test("submitLoginStep accepts unknown bridge step types for callers to handle", async () => {
  const server = Bun.serve({
    fetch() {
      return Response.json({
        login_id: "L",
        step_id: "passkey",
        type: "webauthn",
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const dir = join(BRIDGES, "unknowntype");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "config.yaml"),
    `appservice:\n  port: ${server.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
  try {
    const next = await submitLoginStep(
      "unknowntype",
      { login_id: "L", step_id: "s1", type: "user_input" },
      {}
    );
    expect(next).toEqual({
      login_id: "L",
      step_id: "passkey",
      type: "webauthn",
    });
  } finally {
    await server.stop();
  }
});
