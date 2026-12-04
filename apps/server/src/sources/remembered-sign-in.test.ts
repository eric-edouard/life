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
  forgetStartedSignIns,
  pinToSignBackIn,
  rememberForm,
} from "./remembered-sign-in";

// LINE signed out: Life signs it back in with the remembered form, and the fix ask carries the PIN he confirms.

const FORM = "dev.highest.matrix.line.enter_creds";
const line = NETWORKS.find((n) => n.name === "line") as Network;
let starts = 0;
let refuse = false;
let confirm: (() => void) | undefined;

const bridge = Bun.serve({
  async fetch(req) {
    const path = new URL(req.url).pathname.replace(
      "/_matrix/provision/v3/",
      ""
    );
    if (path.startsWith("login/start/")) {
      starts += 1;
      return Response.json({
        login_id: "L1",
        step_id: FORM,
        type: "user_input",
      });
    }
    if (path === `login/step/L1/${FORM}/user_input`) {
      return refuse
        ? Response.json({ error: "bad password" }, { status: 400 })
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
  rmSync(SECRETS.networkForms, { force: true });
  if (kept === undefined) {
    rmSync(config, { force: true });
  } else {
    writeFileSync(config, kept);
  }
});

test("a signed-out LINE is signed back in by Life; he only enters its PIN", async () => {
  expect(await pinToSignBackIn("line", () => undefined)).toBeUndefined();
  rememberForm(line, "another-step", { code: "1" });
  expect(existsSync(SECRETS.networkForms)).toBe(false);
  rememberForm(line, FORM, { email: "ana@example.com", password: "pw" });

  let linked = 0;
  const pin = await pinToSignBackIn("line", () => {
    linked += 1;
  });
  expect(pin).toBe("482913");
  expect(
    await pinToSignBackIn("line", () => {
      linked += 1;
    })
  ).toBe(pin);
  expect(starts).toBe(1);

  while (!confirm) {
    // biome-ignore lint/performance/noAwaitInLoops: until the bridge holds the PIN's wait
    await Bun.sleep(5);
  }
  confirm();
  await Bun.sleep(20);
  expect(linked).toBe(1);
});

test("a form LINE refuses is forgotten, and no sign-in starts again before its wait", async () => {
  forgetStartedSignIns();
  refuse = true;
  expect(await pinToSignBackIn("line", () => undefined)).toBeUndefined();
  expect(JSON.parse(readFileSync(SECRETS.networkForms, "utf8"))).toEqual({});
  expect(await pinToSignBackIn("line", () => undefined)).toBeUndefined();
  expect(starts).toBe(2);
});
