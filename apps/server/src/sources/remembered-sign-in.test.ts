import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SECRETS } from "../core/secret";
import { BRIDGES } from "./matrix";
import { NETWORKS, type Network } from "./networks";
import {
  forgetForm,
  pinOf,
  rememberForm,
  signBackIn,
} from "./remembered-sign-in";

// LINE signed out: the watcher signs it back in with the remembered form, and every reader sees the PIN he confirms.

const FORM = "dev.highest.matrix.line.enter_creds";
const line = NETWORKS.find((n) => n.name === "line") as Network;
const ACCEPTED = { step_id: "wait" };
let starts = 0;
let state = "BAD_CREDENTIALS";
let refuse = false;
let confirm: (() => void) | undefined;

const bridge = Bun.serve({
  async fetch(req) {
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
      // As beeper/line 1.2.0 answers a refused password: its form again, with the error, as a 200.
      return refuse
        ? Response.json({
            instructions: "Error when logging in: wrong password",
            login_id: "L1",
            step_id: FORM,
            type: "user_input",
          })
        : Response.json({
            instructions:
              "Open LINE and enter this PIN on your mobile device: 482913",
            login_id: "L1",
            step_id: "wait",
            type: "display_and_wait",
          });
    }
    await new Promise<void>((done) => {
      confirm = done;
    });
    return Response.json({ login_id: "L1", step_id: "ok", type: "complete" });
  },
  port: 0,
});

const config = join(BRIDGES, "line", "config.yaml");
const kept = existsSync(config) ? readFileSync(config, "utf8") : undefined;

beforeAll(() => {
  mkdirSync(join(BRIDGES, "line"), { recursive: true });
  writeFileSync(
    config,
    `appservice:\n  port: ${bridge.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
});

afterAll(() => {
  bridge.stop(true);
  forgetForm("line");
  if (kept === undefined) {
    rmSync(config, { force: true });
  } else {
    writeFileSync(config, kept);
  }
});

const forms = () => JSON.parse(readFileSync(SECRETS.networkForms, "utf8"));

test("only a form the bridge took is kept", () => {
  rememberForm(line, "another-step", { code: "1" }, ACCEPTED);
  rememberForm(line, FORM, { password: "typo" }, { step_id: FORM });
  expect(existsSync(SECRETS.networkForms)).toBe(false);
  rememberForm(
    line,
    FORM,
    { email: "ana@example.com", password: "pw" },
    ACCEPTED
  );
  expect(forms().line.password).toBe("pw");
});

test("a signed-out LINE is signed back in by the watcher; he only enters its PIN", async () => {
  let linked = 0;
  const onLinked = () => {
    linked += 1;
  };
  await signBackIn(onLinked);
  expect(pinOf("line")).toBe("482913");
  await signBackIn(onLinked);
  expect(starts).toBe(1);

  while (!confirm) {
    // biome-ignore lint/performance/noAwaitInLoops: until the bridge holds the PIN's wait
    await Bun.sleep(5);
  }
  confirm();
  await Bun.sleep(20);
  expect(linked).toBe(1);
  expect(pinOf("line")).toBeUndefined();
});

test("a password LINE refuses is forgotten; a working login starts nothing", async () => {
  refuse = true;
  await signBackIn(() => undefined);
  expect(forms()).toEqual({});
  expect(pinOf("line")).toBeUndefined();

  refuse = false;
  rememberForm(
    line,
    FORM,
    { email: "ana@example.com", password: "new" },
    ACCEPTED
  );
  state = "CONNECTED";
  await signBackIn(() => undefined);
  expect(starts).toBe(2);
});
