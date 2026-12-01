import { Database } from "bun:sqlite";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliEnv } from "@life/server/src/core/platform";
import { exec, execOk, untilAnswers } from "@life/server/src/core/proc";
import { removeClaudeTranscriptsOf } from "./claude-transcripts";
import { inHeavyLane } from "./heavy-lane";
import {
  APP_ID,
  boot,
  buildApp,
  createSimulator,
  install,
  remove,
  screenshot,
  shutdown,
} from "./simulator";

// The demo's stress test, `bun run e2e:demo [scenario]`: a made-up Life (`scripts/demo.ts`) runs as a second Life on this
// Mac (its own ports and machine folder), the phone app is built and paired in a fresh simulator, and a scenario's steps
// are driven with agent-device, a real Claude agent at the desk. Each step leaves a numbered screenshot and a PASS or
// FAIL line in the folder printed at the end; everything started is stopped and removed, on failure too. Out of
// `bun run check`: it takes minutes, the simulator and a real agent's turns (docs/operations.md, "Demo stress tests").

/**
 * One step: an action (tap a label, open the first row holding a text, type words and send them, go back, wait for the
 * agent's turns to end), then what must show (`until`) or be gone (`gone`). `refresh` reopens the app between looks, as
 * a push would.
 */
interface Step {
  /** After the tap, accept this many of the system's own prompts (a permission, then the one it brings). */
  alerts?: number;
  back?: boolean;
  gone?: string;
  name: string;
  open?: string;
  refresh?: boolean;
  /** Scrolls down once before the check: what it checks is below the fold. */
  scroll?: boolean;
  tap?: string;
  /** Taps the element with this accessibility id (a label several elements share). */
  tapId?: string;
  /** Wait until the agent has ended this many turns. */
  turnsEnded?: number;
  /** Types these words into the thread's field ("Ask Life or hold to talk", a label of its own), then taps its "Send". */
  type?: string;
  until?: string;
  waitS?: number;
}

/** The new matter the demo holds, found to closed: Start, the agent's work (no plan card since 25 Nov 2026), Mark as done. */
const FOUND_TO_CLOSED: Step[] = [
  // Nothing blocks yet, so the offer, which only improves, is the first ask.
  {
    name: "inbox: the offer",
    refresh: true,
    until: "Start an agent on this?",
  },
  {
    name: "Start: goal saved, runtime, session, first turn",
    tap: "Start an agent",
    until: "Its first turn has begun, done",
    waitS: 180,
  },
  { name: "back to the inbox", tap: "Done", until: "Inbox" },
  { name: "the agent's first turn ends", turnsEnded: 1, waitS: 600 },
  { name: "what the agent asked, if anything", refresh: true, until: "Inbox" },
  {
    name: "the matters list",
    tap: "Matters",
    until: "The leaking kitchen tap",
  },
  {
    name: "the matter's page",
    open: "The leaking kitchen tap",
    until: "Mark as done",
  },
  { name: "Mark as done", tap: "Mark as done", until: "Marked as done" },
  {
    back: true,
    gone: "The leaking kitchen tap",
    name: "the matter leaves the list",
    refresh: true,
  },
  {
    name: "its cards leave the inbox",
    refresh: true,
    until: "Nothing",
  },
];

/**
 * The phone's onboarding after a first pairing (docs/design/2026-11-28-onboarding/phone.html): each permission asked in
 * context, one allowed and one left for later, the pendant left, the messaging apps' sign-in sheet, the rows left, the
 * setup question answered with made-up words.
 */
const ONBOARDING: Step[] = [
  {
    name: "greeting, then notifications asked",
    until: "Can I tell you when something needs you?",
  },
  {
    alerts: 2,
    name: "notifications allowed, then Focus",
    tapId: "onboarding-Allow",
    until: "I only tell you when something needs you",
  },
  { name: "location asked", until: "Can I know where you are?" },
  {
    name: "location left for later",
    tapId: "onboarding-Later",
    until: "It waits with the rest",
  },
  // Bluetooth is never asked here: the simulator says it is already allowed.
  { name: "microphone asked", until: "Can I hear you when you hold to talk?" },
  {
    alerts: 1,
    name: "microphone allowed",
    tapId: "onboarding-Allow",
    until: "Can I read your Health?",
  },
  {
    name: "Health left, the pendant asked",
    tapId: "onboarding-Later",
    until: "Do you have one?",
  },
  {
    name: "the pendant left, the messaging apps",
    tapId: "onboarding-Not now",
    until: "which of these do you use?",
  },
  // The apps box's button carries the pills' id scheme: tap it by id, the label "Later" also matches his bubbles.
  {
    name: "the messaging apps left, the setup question",
    tapId: "onboarding-Later",
    until: "Tell me what’s going on",
  },
  {
    name: "the steps left, as rows",
    scroll: true,
    until: "Let Life know where you are",
  },
  {
    name: "his answer to the setup question: the main session's first answer",
    turnsEnded: 1,
    type: "I'm training for a half marathon in April, and I need to sort the lease renewal with Dupont before March",
    until: "Not now",
    waitS: 240,
  },
];

/** Every scenario, by name; add one here. */
const SCENARIOS: Record<string, Step[]> = {
  "found-to-closed": FOUND_TO_CLOSED,
  onboarding: ONBOARDING,
};

// A simulator job: in the heavy lane.
await inHeavyLane();
const name = process.argv[2] ?? "found-to-closed";
const steps = SCENARIOS[name];
if (!steps) {
  console.error(
    `usage: bun run e2e:demo [${Object.keys(SCENARIOS).join("|")}]`
  );
  process.exit(2);
}
const REPO = join(import.meta.dir, "..");
/** The demo's public port (its local and door ports follow); the demo's own `portOf` checks it. */
const PORT = Number(process.env.LIFE_E2E_PORT ?? 46_500);
// Its real path: Life and Claude name folders by it.
const root = realpathSync(mkdtempSync(join(tmpdir(), "life-e2e-")));
const shots = join(root, "screens");
mkdirSync(shots);
const demo = join(root, "demo");
// The demo's services and its agent get no secret of his: the variables a CLI needs and the demo's own.
const env = {
  ...cliEnv(),
  LIFE_DEMO_RUNTIME: process.env.LIFE_DEMO_RUNTIME ?? "claude",
  LIFE_MACHINE_DIR: join(demo, "machine"),
  LIFE_OWNER_DATA_DIR: join(demo, "data"),
  LIFE_PORT: String(PORT),
  LIFE_STATE_DIR: join(demo, "state"),
  NODE_ENV: "",
};
const session = `life-e2e-${process.pid}`;
const door = `127.0.0.1:${PORT + 2}/mcp`;
const life = (args: string[]) =>
  execOk(["bun", join(REPO, "apps/server/src/desk/life-entry.ts"), ...args], {
    env,
  });
const device = (args: string[], timeout = 120_000) =>
  execOk(["agent-device", ...args, "--session", session], { timeout });
const shown = () => device(["snapshot"]);
const services: Bun.Subprocess[] = [];
let sim = "";

async function setUp() {
  if (await fetch(`http://127.0.0.1:${PORT}/`).catch(() => null)) {
    throw new Error(`port ${PORT} is taken: set LIFE_PORT`);
  }
  await execOk(["bun", join(REPO, "scripts/demo.ts"), demo], { env });
  // A matter's Start goes to the agent that takes it: the demo's Personal agent stands first, its own first turn waiting.
  const src = join(REPO, "apps/server/src/desk");
  await execOk(
    [
      "bun",
      "-e",
      `import { register } from "${src}/agent-actions";
import { openDesk } from "${src}/desk-store";
const db = openDesk();
const id = register({ db, runtimes: {} }, { brief: "Demo: the Personal agent", name: "Personal", role: "personal", runtime: "${process.env.LIFE_DEMO_RUNTIME ?? "claude"}" });
db.run("update assignment set wait_until = '2099-01-01T00:00:00.000Z' where agent_id = ?", [id]);`,
    ],
    { env }
  );
  for (const service of ["gateway", "watch", "desk"]) {
    const log = openSync(join(root, `${service}.log`), "w");
    services.push(
      Bun.spawn(
        ["bun", join(REPO, "apps/server/src/desk/life-entry.ts"), service],
        { env, stderr: log, stdout: log }
      )
    );
  }
  await untilAnswers(
    () => fetch(`http://127.0.0.1:${PORT}/`).then(() => true),
    "the demo Life"
  );
  sim = await createSimulator(session);
  const app = await buildApp(sim, join(root, "dd"));
  await boot(sim);
  await install(sim, app);
  await device(
    ["open", APP_ID, "--platform", "ios", "--device", session],
    300_000
  );
  const link = (await life(["pair", "--link"])).trim();
  await execOk(["xcrun", "simctl", "openurl", sim, link]);
  await device(["wait", 'label="Open"', "30000"]);
  await device(["press", 'label="Open"']);
  await device(["wait", 'label="Pair this phone"', "30000"]);
  // A press while the sheet still slides up can miss: pressed again until the pairing answers.
  await untilAnswers(
    async () => {
      await device(["press", 'label="Pair this phone"']).catch(() => undefined);
      return await device(["wait", 'label="Done"', "40000"]).then(
        () => true as const,
        () => undefined
      );
    },
    "the pairing",
    // About three tries: each waits up to 40 s for the sheet.
    120_000
  );
  await device(["press", 'label="Done"']);
}

/** The desk's turns that ended, from its store. */
function turnsEnded() {
  const path = join(env.LIFE_STATE_DIR, "desk/desk.sqlite");
  if (!existsSync(path)) {
    return 0;
  }
  const db = new Database(path, { readonly: true });
  try {
    return (
      db
        .query<{ n: number }, []>(
          "select count(*) as n from turn where ended_at is not null"
        )
        .get()?.n ?? 0
    );
  } finally {
    db.close();
  }
}

async function run(step: Step) {
  if (step.tap) {
    await device(["press", `label="${step.tap}"`]);
  }
  if (step.tapId) {
    await device(["press", `id="${step.tapId}"`]);
  }
  if (step.type) {
    // The field and its Send are found by their labels, as they have no id of their own (`AccessibilityIDs`).
    await device(["fill", 'label="Ask Life or hold to talk"', step.type]);
    await device(["press", 'label="Send"']);
  }
  for (let i = 0; i < (step.alerts ?? 0); i += 1) {
    // Best effort: an accept can be refused while the next prompt slides in; the step's check says what showed.
    // biome-ignore lint/performance/noAwaitInLoops: one prompt after the other
    await device(["alert", "accept", "15000"]).catch(() => undefined);
  }

  const row = step.open;
  if (row) {
    // A row below a short screen (the iPhone Duo's) is scrolled to first.
    await device(["find", row, "click", "--first"]).catch(async () => {
      await device(["scroll", "down"]);
      await device(["find", row, "click", "--first"]);
    });
  }
  if (step.back) {
    // The system's back button by name: agent-device's `back` pressed the Pendant item on the iPhone Duo.
    await device(["find", "BackButton", "click"]);
  }
  if (step.scroll) {
    await device(["scroll", "down"]);
  }
  await untilAnswers(
    async () => {
      if (step.refresh) {
        // Another app in front sends the app to the background; Home doesn't on the iPhone Duo.
        await execOk([
          "xcrun",
          "simctl",
          "launch",
          sim,
          "com.apple.Preferences",
        ]);
        await device(["open", APP_ID]);
      }
      const ok =
        (step.turnsEnded === undefined || turnsEnded() >= step.turnsEnded) &&
        (!(step.until || step.gone) ||
          (await shown().then(
            (text) =>
              (!step.until || text.includes(step.until)) &&
              !(step.gone && text.includes(step.gone))
          )));
      if (!ok) {
        await Bun.sleep(4000);
      }
      return ok || undefined;
    },
    step.name,
    Math.ceil((step.waitS ?? 60) / 5)
  );
}

/**
 * Stops and removes everything the run started, once: the services first (so the desk starts no new turn), then the
 * agent, the simulator, the demo and its transcripts.
 */
let down: Promise<void> | undefined;
const tearDown = () => {
  down ??= stopAll();
  return down;
};
async function stopAll() {
  for (const s of services) {
    s.kill();
  }
  await Promise.all(services.map((s) => s.exited));
  await exec(["pkill", "-f", door]);
  await exec(["agent-device", "close", "--session", session]);
  if (sim) {
    await shutdown(sim);
    await remove(sim);
  }
  removeClaudeTranscriptsOf(env.LIFE_STATE_DIR);
  rmSync(demo, { force: true, recursive: true });
  rmSync(join(root, "dd"), { force: true, recursive: true });
}

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.on(signal, () => tearDown().then(() => process.exit(code)));
}
const results = join(root, "results.txt");
const say = (line: string) => {
  console.log(line);
  appendFileSync(results, `${line}\n`);
};
let failed = false;
try {
  const start = performance.now();
  await setUp();
  say(
    `PASS 00 set up: demo Life on ${PORT}, app built, paired (${Math.round((performance.now() - start) / 1000)} s)`
  );
  for (const [i, step] of steps.entries()) {
    const n = String(i + 1).padStart(2, "0");
    const t = performance.now();
    // biome-ignore lint/performance/noAwaitInLoops: the steps run in order
    const stepError = await run(step).then(
      () => null,
      (e: Error) => e.message
    );
    // A screenshot that fails is this step's failure, never the set-up's.
    const shotError = await screenshot(
      sim,
      "primary",
      join(shots, `${n}-${step.name.replace(/\W+/g, "-")}.png`)
    ).then(
      () => null,
      (e: Error) => `no screenshot: ${e.message}`
    );
    // Both, when both failed: neither hides the other.
    const error = [stepError, shotError].filter(Boolean).join("; ") || null;
    say(
      `${error ? "FAIL" : "PASS"} ${n} ${step.name} (${Math.round((performance.now() - t) / 1000)} s)${error ? `: ${error}` : ""}`
    );
    if (error) {
      failed = true;
      break;
    }
  }
} catch (e) {
  failed = true;
  say(`FAIL set up: ${(e as Error).message}`);
  // What the phone showed when it stopped, when there is a phone.
  if (sim) {
    await screenshot(sim, "primary", join(shots, "00-set-up.png")).catch(
      () => undefined
    );
  }
} finally {
  await tearDown();
}
console.log(
  `${failed ? "FAILED" : "PASSED"}: ${results}, screenshots in ${shots}`
);
process.exit(failed ? 1 : 0);
