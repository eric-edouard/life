import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isAbortError } from "../../core/proc";
import { notDone, Refused } from "../../core/refused";
import { readSettings, setSettings } from "../../core/settings";
import { BRIDGES, readYaml } from "../../sources/matrix/matrix-homeserver";
import { readLogins } from "../../sources/matrix/matrix-login";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { hostPlatformFor } from "../platform/host-platform";
import { ensureBridgeAdded, HOMESERVER_YAML, refuseBridges } from "./bridges";
import { HOLD, NetworkSignIn, signInToNetwork } from "./network-sign-in";

// Local host messaging sign-in (`host/bridges/network-sign-in.ts`): auto-adds missing bridges, handles Telegram app_keys
// before `readLogins`, validates fallback flows, holds display-and-wait polls, and never echoes submitted credentials.

const PASSWORD = "made-up-pw-7731";
const noop = () => undefined;
const seen: { body: string; path: string }[] = [];
let state = "LOGGED_OUT";
let refuseStep = false;
let unreadableWhoami = false;
let whoamiWithoutList = false;
let startWithCookies = false;
/** The bridge's held display wait: its release, once the request has reached the bridge. */
const held = Promise.withResolvers<() => void>();

const bridge = Bun.serve({
  async fetch(req) {
    const path = new URL(req.url).pathname.replace(
      "/_matrix/provision/v3/",
      ""
    );
    seen.push({ body: await req.text(), path });
    if (path === "whoami") {
      if (unreadableWhoami) {
        return new Response("<html>proxy page</html>");
      }
      if (whoamiWithoutList) {
        return Response.json({ logins: {} });
      }
      return Response.json({
        logins: [{ state: { state_event: state } }],
      });
    }
    if (path.startsWith("login/start/") && startWithCookies) {
      return Response.json({
        cookies: {
          extract_js: "() => ({ session: 'from-the-page' })",
          fields: [
            {
              id: "session",
              required: true,
              sources: [
                {
                  cookie_domain: "www.example.com",
                  name: "sid",
                  type: "cookie",
                },
                { name: "session", type: "special" },
                {
                  name: "x-session",
                  request_url_regex: "^https://www\\.example\\.com/api/",
                  type: "request_header",
                },
              ],
            },
          ],
          url: "https://www.example.com/login",
          user_agent: "Mozilla/5.0 (Macintosh)",
          wait_for_url_pattern: "^https://www\\.example\\.com/feed",
        },
        instructions: "Sign in on the page.",
        login_id: "C1",
        step_id: "c1",
        type: "cookies",
      });
    }
    if (path.startsWith("login/start/")) {
      return Response.json({
        instructions: "Sign in with your LINE email.",
        login_id: "L1",
        step_id: "s1",
        type: "user_input",
        unknown_to_the_host: "dropped",
        user_input: {
          fields: [
            { id: "email", name: "Email", type: "email" },
            { id: "password", name: "Password", type: "password" },
          ],
        },
      });
    }
    if (path === "login/step/L1/s1/user_input") {
      return refuseStep
        ? Response.json({ error: `bad password ${PASSWORD}` }, { status: 400 })
        : Response.json({
            display_and_wait: { data: "482913", type: "code" },
            instructions: "Enter this PIN in LINE.",
            login_id: "L1",
            step_id: "s2",
            type: "display_and_wait",
          });
    }
    if (path === "login/step/TG1/qr1/display_and_wait") {
      return Response.json({
        display_and_wait: { data: "tg://login?token=refreshed", type: "qr" },
        instructions: "Scan the refreshed QR code.",
        login_id: "TG1",
        step_id: "qr2",
        type: "display_and_wait",
      });
    }
    await new Promise<void>((done) => {
      held.resolve(done);
    });
    return Response.json({
      complete: { user_login_id: "u1" },
      login_id: "L1",
      step_id: "s3",
      type: "complete",
    });
  },
  hostname: "127.0.0.1",
  port: 0,
});

const dir = join(BRIDGES, "line");
const config = join(dir, "config.yaml");
const lineReg = join(dir, "registration.yaml");
const kept = existsSync(config) ? readFileSync(config, "utf8") : undefined;
const keptLineReg = existsSync(lineReg)
  ? readFileSync(lineReg, "utf8")
  : undefined;
const tgDir = join(BRIDGES, "telegram");
const tgConfig = join(tgDir, "config.yaml");
const tgReg = join(tgDir, "registration.yaml");
const tgKept = existsSync(tgConfig)
  ? readFileSync(tgConfig, "utf8")
  : undefined;
const tgKeptReg = existsSync(tgReg) ? readFileSync(tgReg, "utf8") : undefined;
const { sources } = readSettings();
const hold = { ...HOLD };
const WIDE_HOLD_MS = 60_000;

beforeAll(() => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    config,
    `appservice:\n  port: ${bridge.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
  writeFileSync(lineReg, "id: line\n");
  mkdirSync(tgDir, { recursive: true });
  writeFileSync(
    tgConfig,
    `appservice:\n  port: ${bridge.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
  writeFileSync(tgReg, "id: telegram\n");
  setSettings({ sources: sources.filter((s) => s !== "line") });
  // Load-proof: a hold that must end before the bridge answers is 0 (the bridge holds until `release`); every other wide.
  HOLD.ms = WIDE_HOLD_MS;
});

afterAll(() => {
  bridge.stop(true);
  if (kept === undefined) {
    rmSync(config, { force: true });
  } else {
    writeFileSync(config, kept);
  }
  if (keptLineReg === undefined) {
    rmSync(lineReg, { force: true });
  } else {
    writeFileSync(lineReg, keptLineReg);
  }
  if (tgKept === undefined) {
    rmSync(tgConfig, { force: true });
  } else {
    writeFileSync(tgConfig, tgKept);
  }
  if (tgKeptReg === undefined) {
    rmSync(tgReg, { force: true });
  } else {
    writeFileSync(tgReg, tgKeptReg);
  }
  setSettings({ sources });
  Object.assign(HOLD, hold);
});

test("schema rejects path-traversal step ids before any bridge call", (): void => {
  for (const loginId of ["..", ".", "a/b"]) {
    expect(
      NetworkSignIn.safeParse({
        loginId,
        network: "line",
        stepId: "s1",
        type: "user_input",
      }).success
    ).toBe(false);
  }
});

test("a network whose login works is never signed in again: no account swapped, and its answer is done, not words (ios-state audit #3)", async (): Promise<void> => {
  state = "CONNECTED";
  expect(await signInToNetwork({ network: "line" })).toEqual({
    network: "line",
    status: "done",
  });
  expect(readSettings().sources).toContain("line");
  state = "LOGGED_OUT";
  expect(seen.some((s) => s.path.startsWith("login/"))).toBe(false);
});

test("unsupported flow override is refused; Telegram defaults to qr with phone fallback", async (): Promise<void> => {
  await expect(
    signInToNetwork({ flow: "phone", network: "line" })
  ).rejects.toThrow("Not done: LINE doesn't support that sign-in method.");

  const qrStart = await signInToNetwork({ network: "telegram" }, noop, {
    pendingAppKeys: () => Promise.resolve([]),
  });
  expect(seen.at(-1)?.path).toBe("login/start/qr");
  expect(qrStart).toMatchObject({
    status: "step",
    step: { fallbackFlow: "phone" },
  });

  const phoneStart = await signInToNetwork(
    { flow: "phone", network: "telegram" },
    noop,
    { pendingAppKeys: () => Promise.resolve([]) }
  );
  expect(seen.at(-1)?.path).toBe("login/start/phone");
  expect(phoneStart.status).toBe("step");
  expect(JSON.stringify(phoneStart)).not.toContain("fallbackFlow");
});

test("Telegram pending app_keys are returned before reading logins, then saved and login starts", async (): Promise<void> => {
  const beforeWhoami = seen.filter((s) => s.path === "whoami").length;
  const saved: Record<string, string>[] = [];
  const step = await signInToNetwork({ network: "telegram" }, noop, {
    pendingAppKeys: () =>
      Promise.resolve([
        { isNumber: true, path: "network.api_id" },
        { isNumber: false, path: "network.api_hash" },
      ]),
  });
  // Must NOT call whoami before returning app_keys (exiting Telegram bridge would fail whoami).
  expect(seen.filter((s) => s.path === "whoami").length).toBe(beforeWhoami);
  expect(step).toStrictEqual({
    status: "step",
    step: {
      fallbackFlow: "phone",
      fields: [
        { id: "network.api_id", name: "api_id", type: "number" },
        { id: "network.api_hash", name: "api_hash", type: "password" },
      ],
      instructions:
        "Telegram needs your own keys from https://my.telegram.org. Log in there with your phone number, open API development tools and create an app. Then copy its api_id and api_hash here.",
      loginId: "app_keys",
      opens: "https://my.telegram.org",
      stepId: "app_keys",
      type: "app_keys",
    },
  });
  // Life.app's LifeAppWireTests decode this step.
  expectWire("network_sign_in_step", step);

  const next = await signInToNetwork(
    {
      answers: {
        "network.api_hash": "hash123",
        "network.api_id": "42",
      },
      flow: "phone",
      loginId: "app_keys",
      network: "telegram",
      stepId: "app_keys",
      type: "app_keys",
    },
    noop,
    {
      saveAppKeys: (_n, answers) => {
        saved.push(answers);
        return Promise.resolve();
      },
    }
  );
  expect(saved).toStrictEqual([
    { "network.api_hash": "hash123", "network.api_id": "42" },
  ]);
  expect(seen.at(-1)?.path).toBe("login/start/phone");
  expect(next).toMatchObject({ status: "step" });
});

test("missing bridge is auto-added on start via ensureBridgeAdded", async (): Promise<void> => {
  const added: string[] = [];
  const res = await signInToNetwork({ network: "messenger" }, noop, {
    ensureBridgeAdded: (n) => {
      added.push(n.name);
      return Promise.reject(notDone("no messenger binary"));
    },
  }).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  expect(added).toStrictEqual(["messenger"]);
  expect(res).toBe("Not done: no messenger binary");
  const failure = await signInToNetwork({ network: "messenger" }, noop, {
    ensureBridgeAdded: () => Promise.reject(new Error(`Not done: ${PASSWORD}`)),
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Refused);
  expect(failure).toMatchObject({ kind: "not_done" });
  expect(failure).not.toHaveProperty(
    "message",
    expect.stringContaining(PASSWORD)
  );
});

test("a refused step says so in his words, never with what he typed", async (): Promise<void> => {
  refuseStep = true;
  const err = await signInToNetwork({
    answers: { email: "mia@example.com", password: PASSWORD },
    loginId: "L1",
    network: "line",
    stepId: "s1",
    type: "user_input",
  }).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  refuseStep = false;
  expect(err).toBe("Not done: LINE didn't accept that. Try again.");
  expect(err).not.toContain(PASSWORD);
});

test("signed out: loginFlow starts, display_and_wait holds across polls, then done turns source on", async (): Promise<void> => {
  const first = await signInToNetwork({ network: "line" });
  expect(seen.at(-1)?.path).toBe(
    "login/start/dev.highest.matrix.line.email_login"
  );
  expect(first).toMatchObject({
    status: "step",
    step: {
      fields: [
        { id: "email", name: "Email", type: "email" },
        { id: "password", name: "Password", type: "password" },
      ],
      instructions: "Sign in with your LINE email.",
      loginId: "L1",
      stepId: "s1",
      type: "user_input",
    },
  });

  const pin = await signInToNetwork({
    answers: { email: "mia@example.com", password: PASSWORD },
    loginId: "L1",
    network: "line",
    stepId: "s1",
    type: "user_input",
  });
  expect(JSON.parse(seen.at(-1)?.body ?? "")).toStrictEqual({
    email: "mia@example.com",
    password: PASSWORD,
  });
  expect(pin).toMatchObject({
    status: "step",
    step: {
      display: { data: "482913", type: "code" },
      type: "display_and_wait",
    },
  });

  const waitStep = {
    loginId: "L1",
    network: "line" as const,
    stepId: "s2",
    type: "display_and_wait" as const,
  };
  HOLD.ms = 0;
  expect(await signInToNetwork(waitStep)).toStrictEqual({
    loginId: "L1",
    status: "waiting",
    stepId: "s2",
  });
  expect((await signInToNetwork(waitStep)).status).toBe("waiting");
  HOLD.ms = WIDE_HOLD_MS;
  const release = await held.promise;
  expect(
    seen.filter((s) => s.path === "login/step/L1/s2/display_and_wait").length
  ).toBe(1);

  release();
  expect(await signInToNetwork(waitStep)).toStrictEqual({
    network: "line",
    status: "done",
  });
  expect(readSettings().sources).toContain("line");
  // Back after wait dropped, linked meanwhile: done.
  state = "CONNECTED";
  expect(await signInToNetwork(waitStep)).toStrictEqual({
    network: "line",
    status: "done",
  });
  state = "LOGGED_OUT";
});

test("QR refresh preserves fallbackFlow on display_and_wait steps", async (): Promise<void> => {
  const refreshed = await signInToNetwork(
    {
      loginId: "TG1",
      network: "telegram",
      stepId: "qr1",
      type: "display_and_wait",
    },
    noop,
    { pendingAppKeys: () => Promise.resolve([]) }
  );
  expect(refreshed).toStrictEqual({
    status: "step",
    step: {
      display: { data: "tg://login?token=refreshed", type: "qr" },
      fallbackFlow: "phone",
      instructions: "Scan the refreshed QR code.",
      loginId: "TG1",
      stepId: "qr2",
      type: "display_and_wait",
    },
  });
  // Life.app's LifeAppWireTests decode this step.
  expectWire("network_sign_in_step_display", refreshed);
});

test("a cookies step reaches the Mac app with its page, fields and their sources", async (): Promise<void> => {
  startWithCookies = true;
  let step: Awaited<ReturnType<typeof signInToNetwork>>;
  try {
    step = await signInToNetwork({ network: "line" });
  } finally {
    startWithCookies = false;
  }
  expect(step).toMatchObject({
    status: "step",
    step: { loginId: "C1", stepId: "c1", type: "cookies" },
  });
  // Life.app's LifeAppWireTests decode this step.
  expectWire("network_sign_in_step_cookies", step);
});

test('an unreadable whoami (a 200 that is not its JSON) is a failed read, never "no logins" (a false never-linked ask)', async (): Promise<void> => {
  unreadableWhoami = true;
  try {
    await expect(readLogins("line")).rejects.toThrow("200");
  } finally {
    unreadableWhoami = false;
  }
  expect(await readLogins("line")).toHaveLength(1);
});

test('a whoami JSON whose logins is not a list is a failed read, never "never linked"', async (): Promise<void> => {
  whoamiWithoutList = true;
  try {
    await expect(readLogins("line")).rejects.toThrow("no logins list");
  } finally {
    whoamiWithoutList = false;
  }
});

test("on Windows a sign-in is refused in one clear line, before any bridge is asked; on the Mac it goes on", (): void => {
  expect(() => refuseBridges(hostPlatformFor(true))).toThrow(
    "Not done: messaging bridges don't run on Windows yet."
  );
  expect(() => refuseBridges(hostPlatformFor(false))).not.toThrow();
});

test("Retry recovers when config already exists from an interrupted install before readiness finished", async (): Promise<void> => {
  // Simulate config.yaml already written (`isBridgeAdded("line") === true`), while whoami fails until ensureBridgeAdded runs.
  unreadableWhoami = true;
  let ensured = 0;
  const stages: string[] = [];
  try {
    const reply = await signInToNetwork(
      { network: "line" },
      noop,
      {
        ensureBridgeAdded: (_n, opts) => {
          ensured += 1;
          opts?.onStage?.("starting_server");
          opts?.onStage?.("waiting_bridge");
          unreadableWhoami = false;
          return Promise.resolve({ needsKeys: false });
        },
        pendingAppKeys: () => Promise.resolve([]),
      },
      {
        onStage: (s) => {
          stages.push(s);
        },
      }
    );
    expect(ensured).toBe(1);
    expect(stages).toStrictEqual([
      "starting_server",
      "waiting_bridge",
      "starting_login",
    ]);
    expect(reply).toMatchObject({
      status: "step",
      step: { loginId: "L1", stepId: "s1", type: "user_input" },
    });
  } finally {
    unreadableWhoami = false;
  }
});

test("caller AbortSignal propagates cleanly without being rewritten into a reachability refusal", async (): Promise<void> => {
  const ac = new AbortController();
  ac.abort();
  await expect(
    signInToNetwork({ network: "line" }, noop, {}, { signal: ac.signal })
  ).rejects.toSatisfy((e: unknown) => isAbortError(e));
});

test("Telegram Retry through signInToNetwork repairs missing registration before returning pending app_keys", async (): Promise<void> => {
  const savedHs = existsSync(HOMESERVER_YAML)
    ? readFileSync(HOMESERVER_YAML)
    : undefined;
  const savedTgConfig = existsSync(tgConfig)
    ? readFileSync(tgConfig, "utf8")
    : undefined;
  const savedTgReg = existsSync(tgReg)
    ? readFileSync(tgReg, "utf8")
    : undefined;

  const tmp = mkdtempSync(join(tmpdir(), "tg-reg-recover-"));
  const marker = join(tmp, "tg-gen-started");
  const fakeTg = join(tmp, "fake-tg-bridge");
  writeFileSync(
    fakeTg,
    `#!/bin/sh
mode=""
cfg=""
reg=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -e) mode="e"; shift ;;
    -g) mode="g"; shift ;;
    -c) cfg="$2"; shift 2 ;;
    -r) reg="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$mode" = "e" ]; then
  cat > "$cfg" <<'YAML'
appservice:
  port: ${bridge.port}
bridge: {}
database: {}
homeserver: {}
network:
  api_id: 12345
  api_hash: put your api_hash here
YAML
  exit 0
fi
if [ "$mode" = "g" ]; then
  if [ ! -f "${marker}" ]; then
    touch "${marker}"
    sleep 30
  fi
  printf 'id: telegram\\nas_token: tg-test-token\\n' > "$reg"
  exit 0
fi
exit 1
`
  );
  chmodSync(fakeTg, 0o755);

  rmSync(tgConfig, { force: true });
  rmSync(tgReg, { force: true });
  mkdirSync(join(HOMESERVER_YAML, ".."), { recursive: true });
  writeFileSync(HOMESERVER_YAML, "app_service_config_files: []\n");

  const realEnsure: typeof ensureBridgeAdded = (n, opts) =>
    ensureBridgeAdded(n, {
      ...opts,
      deps: {
        addHomeserver: () => Promise.resolve(),
        bundledBridge: () => fakeTg,
        needsAppKeys: () => Promise.resolve(true),
        readLogins: () => Promise.resolve([]),
        restartBridges: () => Promise.resolve(),
      },
    });
  const pendingAppKeys = () =>
    Promise.resolve([
      { isNumber: true, path: "network.api_id" },
      { isNumber: false, path: "network.api_hash" },
    ]);

  try {
    // 1. First Telegram sign-in attempt is cancelled during registration (-g), leaving config.yaml present without registration.yaml.
    const ac = new AbortController();
    const first = signInToNetwork(
      { network: "telegram" },
      noop,
      { ensureBridgeAdded: realEnsure, pendingAppKeys },
      { signal: ac.signal }
    );
    const deadline = Date.now() + 3000;
    while (!existsSync(marker) && Date.now() < deadline) {
      await Bun.sleep(20);
    }
    expect(existsSync(marker)).toBe(true);
    ac.abort();
    await expect(first).rejects.toSatisfy((e: unknown) => isAbortError(e));
    expect(existsSync(tgConfig)).toBe(true);
    expect(existsSync(tgReg)).toBe(false);

    // 2. Retry through signInToNetwork MUST repair registration.yaml + homeserver.yaml BEFORE returning app_keys.
    const retried = await signInToNetwork({ network: "telegram" }, noop, {
      ensureBridgeAdded: realEnsure,
      pendingAppKeys,
    });
    expect(retried).toMatchObject({
      status: "step",
      step: { loginId: "app_keys", stepId: "app_keys", type: "app_keys" },
    });
    expect(existsSync(tgReg)).toBe(true);
    expect(readYaml(HOMESERVER_YAML).app_service_config_files).toContain(tgReg);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
    if (savedTgConfig === undefined) {
      rmSync(tgConfig, { force: true });
    } else {
      writeFileSync(tgConfig, savedTgConfig);
    }
    if (savedTgReg === undefined) {
      rmSync(tgReg, { force: true });
    } else {
      writeFileSync(tgReg, savedTgReg);
    }
    if (savedHs === undefined) {
      rmSync(HOMESERVER_YAML, { force: true });
    } else {
      writeFileSync(HOMESERVER_YAML, savedHs);
    }
  }
});
