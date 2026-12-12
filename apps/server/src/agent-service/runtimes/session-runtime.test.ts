import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "./contract";
import { SessionLive } from "./contract";
import type { SessionState } from "./host-sessions";
import { providerPause } from "./provider-pause";
import type { ActiveTurnBase, Connection } from "./session-runtime";
import { sessionRuntime, turnSlot } from "./session-runtime";

// Warm processes (3 Dec 2026): an agent's process is kept across its agent service turns, and let go once another holds its session.

const agent: Agent = {
  agentToolConnection: { key: "k", url: "http://127.0.0.1:1" },
  effort: null,
  folder: "/tmp",
  id: "agt_test",
  model: null,
  title: "Test agent",
};

/** A runtime whose every open is counted, each run ending at once; `held` says what another process does with a session. */
function counted() {
  const opens: (string | undefined)[] = [];
  let closes = 0;
  const held: { state: SessionState } = { state: "idle" };
  const rt = sessionRuntime(
    {
      block: () => Promise.resolve(undefined),
      link: (ref) => `test://${ref}`,
      readExchanges: () => Promise.resolve([]),
      readSessionState: () => Promise.resolve(held.state),
    },
    (_, resume) => {
      opens.push(resume);
      const exited = Promise.withResolvers<void>();
      return Promise.resolve({
        close: () => {
          closes += 1;
          exited.resolve();
          return Promise.resolve();
        },
        exited: exited.promise,
        prompt: () => ({
          begun: Promise.resolve(),
          ended: Promise.resolve({ ok: true }),
        }),
        ref: resume ?? "sess_new",
        steer: () => Promise.resolve(false),
        stop: () => Promise.resolve(),
      } satisfies Connection);
    }
  );
  return { closes: () => closes, held, opens, rt };
}

test("an agent service turn's process stays warm: the next send on its session opens nothing", async () => {
  const { opens, rt } = counted();
  const one = await rt.start(agent, "Brief.");
  await one.ended;
  expect(await rt.state(one.ref)).toBe("idle");
  await (await rt.send(agent, one.ref, "A wake.")).ended;
  expect(opens).toEqual([undefined]);
  await rt.stop(one.ref);
});

test("a warm session his app opens is let go and reads running; the send is refused", async () => {
  const { closes, held, rt } = counted();
  const one = await rt.start(agent, "Brief.");
  await one.ended;
  held.state = "running";
  expect(await rt.state(one.ref)).toBe("running");
  expect(closes()).toBe(1);
  await expect(rt.send(agent, one.ref, "A wake.")).rejects.toThrow(SessionLive);
});

test("a warm process is opened again once its agent's model or effort changed", async () => {
  const { opens, rt } = counted();
  const one = await rt.start(agent, "Brief.");
  await one.ended;
  await (await rt.send({ ...agent, model: "other" }, one.ref, "A wake.")).ended;
  expect(opens).toEqual([undefined, one.ref]);
  await rt.stop(one.ref);
});

test("a stop lets the session go at the call: a new session opens at once, though its process never ends (Runtime.stop)", async () => {
  const opens: (string | undefined)[] = [];
  const rt = sessionRuntime(
    {
      block: () => Promise.resolve(undefined),
      link: (ref) => `test://${ref}`,
      readExchanges: () => Promise.resolve([]),
      readSessionState: () => Promise.resolve("idle"),
    },
    (_, resume) => {
      opens.push(resume);
      const never = new Promise<never>(() => undefined);
      return Promise.resolve({
        close: () => never,
        exited: never,
        prompt: () => ({ begun: Promise.resolve(), ended: never }),
        ref: resume ?? "sess_new",
        steer: () => Promise.resolve(false),
        stop: () => never,
      } satisfies Connection);
    }
  );
  await rt.talk(agent, "sess_old", "Hello", () => undefined);
  rt.stop("sess_old");
  const fresh = await rt.talk(agent, null, "Fresh", () => undefined);
  expect(fresh.ref).toBe("sess_new");
  expect(opens).toEqual(["sess_old", undefined]);
});

test("cancelled-turn-keeps-usage: a cancelled turn still ends with what it spent", async () => {
  const pause = providerPause(
    "test",
    join(mkdtempSync(join(tmpdir(), "pause-")), "provider-pause.json")
  );
  const slot = turnSlot<ActiveTurnBase>(agent, false, pause);
  const run = slot.begin(undefined, {});
  slot.cancel();
  const usage = {
    contextFirst: 10,
    contextLast: 20,
    tokensCached: 1,
    tokensIn: 100,
    tokensOut: 5,
  };
  run.turn.resolve({
    end: { ok: true, usage },
    isProviderError: false,
    logged: {},
  });
  expect(await run.ended).toEqual({ ok: false, usage, why: "cancelled" });
});
