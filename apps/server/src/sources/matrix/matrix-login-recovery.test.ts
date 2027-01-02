import {
  afterAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { HOUR, MIN } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { untilAnswers } from "../../core/proc";
import { SECRETS } from "../../core/secret";
import type { Network } from "../shared/networks";
import { NETWORKS } from "../shared/networks";
import { BRIDGES } from "./matrix-homeserver";
import {
  forgetForm,
  readPin,
  rememberForm,
  signBackIn,
} from "./matrix-remembered-sign-in";

// LINE signed out: the watcher signs it back in with the remembered form, and every reader sees the PIN he confirms.

const FORM = "dev.highest.matrix.line.enter_creds";
const line: Network | undefined = NETWORKS.find((n) => n.name === "line");
if (line === undefined) {
  throw new Error("Missing LINE network");
}
const TAKEN = { step_id: "wait" };
const T0 = Date.parse("2026-12-04T10:00:00Z");
let starts = 0;
let state = "BAD_CREDENTIALS";
/** How the bridge answers the form, as beeper/line 1.2.0 does: every error is its form again, as a 200. */
let answer: "offline" | "pin" | "wrong" = "pin";
let wait: ((linked: boolean) => void) | undefined;

const ERRORS = {
  offline:
    "Error when logging in: Login failed: failed to get RSA key info: dial tcp: no route to host",
  wrong: "Error when logging in: invalid password",
};

// Intercept at the transport so the real login calls run without a listening socket.
const bridge = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1]
    ): Promise<Response> => {
      const req = new Request(input, init);
      const path = new URL(req.url).pathname.replace(
        "/_matrix/provision/v3/",
        ""
      );
      if (path === "whoami") {
        return Response.json({ logins: [{ state: { state_event: state } }] });
      }
      if (path.startsWith("login/start/")) {
        starts += 1;
        return Response.json({
          login_id: "L1",
          step_id: FORM,
          type: "user_input",
        });
      }
      if (path === `login/step/L1/${FORM}/user_input`) {
        return answer === "pin"
          ? Response.json({
              instructions:
                "Open LINE and enter this PIN on your mobile device: 482913",
              login_id: "L1",
              step_id: "wait",
              type: "display_and_wait",
            })
          : Response.json({
              instructions: ERRORS[answer],
              login_id: "L1",
              step_id: FORM,
              type: "user_input",
            });
      }
      const linked = await new Promise<boolean>((done) => {
        wait = done;
      });
      wait = undefined;
      return linked
        ? Response.json({ login_id: "L1", step_id: "ok", type: "complete" })
        : Response.json({ error: "verification failed" }, { status: 500 });
    },
    { preconnect: globalThis.fetch.preconnect }
  )
);

const config = join(BRIDGES, "line", "config.yaml");
const kept = existsSync(config) ? readFileSync(config, "utf-8") : undefined;

beforeEach(async () => {
  mkdirSync(join(BRIDGES, "line"), { recursive: true });
  writeFileSync(
    config,
    "appservice:\n  port: 9000\nprovisioning:\n  shared_secret: s3cret\n"
  );
  setSystemTime(T0);
  starts = 0;
  state = "BAD_CREDENTIALS";
  answer = "pin";
  forgetForm("line");
  await rm(SECRETS.networkForms, { force: true });
});

afterAll(() => {
  setSystemTime();
  bridge.mockRestore();
  forgetForm("line");
  if (kept === undefined) {
    rmSync(config, { force: true });
  } else {
    writeFileSync(config, kept);
  }
});

const formsSchema = z.record(z.string(), z.record(z.string(), z.string()));
const forms = () =>
  parseJsonWith(
    readFileSync(SECRETS.networkForms, "utf-8"),
    formsSchema,
    "network forms"
  );
const at = (ms: number) => setSystemTime(T0 + ms);
/** Waits for `done`, by the real clock (the test's is set): a loaded Mac only makes it slower. */
const until = (done: () => boolean, what: string) =>
  untilAnswers(() => Promise.resolve(done() || undefined), what, 10_000, 5);

/** Ends the bridge's wait for his PIN once it holds one, then waits until its end has `landed`. */
async function endWait(linked: boolean, landed: () => boolean) {
  await until(() => wait !== undefined, "the bridge's PIN wait");
  wait?.(linked);
  await until(landed, "the PIN wait's end");
}

const remember = (): void =>
  rememberForm(line, FORM, { email: "ana@example.com", password: "pw" }, TAKEN);

describe("remembering a LINE login", () => {
  test("only a form the bridge took is kept, and his own sign-in isn't raced", async () => {
    rememberForm(line, "another-step", { code: "1" }, TAKEN);
    rememberForm(line, FORM, { password: "typo" }, { step_id: FORM });
    expect(existsSync(SECRETS.networkForms)).toBe(false);
    remember();
    expect(forms().line?.password).toBe("pw");
    await signBackIn(() => undefined);
    expect(starts).toBe(0);
  });

  test("an app he stopped using is never signed back in", async () => {
    remember();
    at(11 * MIN);
    await signBackIn(
      () => undefined,
      () => false
    );
    expect(starts).toBe(0);
    expect(existsSync(SECRETS.networkForms)).toBe(true);
  });

  test("the watcher signs a signed-out LINE back in; a PIN not confirmed leaves the card; he confirms the next", async () => {
    remember();
    let linked = 0;
    const onLinked = (): void => {
      linked += 1;
    };
    at(11 * MIN);
    await signBackIn(onLinked);
    expect(readPin("line")).toBe("482913");
    await signBackIn(onLinked);
    expect(starts).toBe(1);

    await endWait(false, () => readPin("line") === undefined);
    await signBackIn(onLinked);
    expect(starts).toBe(1);

    at(11 * MIN + 3 * HOUR);
    await signBackIn(onLinked);
    expect(readPin("line")).toBe("482913");
    await endWait(true, () => linked > 0);
    expect(linked).toBe(1);
    expect(readPin("line")).toBeUndefined();
    await signBackIn(onLinked);
    expect(starts).toBe(3);
    await endWait(true, () => linked === 2);
  });
});
describe("recovery after a login error", () => {
  test("debt-2159: a failed call keeps the form and tries again in minutes, not hours; a refused password forgets it; a working login starts nothing", async () => {
    remember();
    at(11 * MIN);
    answer = "offline";
    await signBackIn(() => undefined);
    expect(forms().line?.password).toBe("pw");
    expect(starts).toBe(1);
    // Regression case debt-2159: a failed call waited the full 3 hours.
    at(21 * MIN);
    await signBackIn(() => undefined);
    expect(starts).toBe(2);

    at(11 * MIN + 6 * HOUR);
    answer = "wrong";
    await signBackIn(() => undefined);
    expect(forms()).toStrictEqual({});

    at(11 * MIN + 9 * HOUR);
    rememberForm(
      line,
      FORM,
      { email: "ana@example.com", password: "new" },
      TAKEN
    );
    at(11 * MIN + 10 * HOUR);
    state = "CONNECTED";
    await signBackIn(() => undefined);
    expect(starts).toBe(3);
  });
});
