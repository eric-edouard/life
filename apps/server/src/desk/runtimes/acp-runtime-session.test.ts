import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import {
  agentIn,
  isGone,
  isRunning,
  kindsOf,
  logOf,
  made,
  rowFor,
} from "../../../fixtures/fake-acp-runtime-fixture";
import { acpRuntime } from "./acp-runtime";
import { LAUNCH_WITHIN_MS } from "./session-runtime";

setDefaultTimeout(30_000);

test("a fresh session is listed in his app once, after its adapter is gone and before its turn ends; a resumed one never (his ask of 26 Nov 2026)", async () => {
  const dir = made();
  const listed: { gone: boolean; ref: string }[] = [];
  const rt = acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), {
      listInApp: (_a, ref) => {
        listed.push({
          gone: logOf(dir).every((l) => isGone(Number(l.pid))),
          ref,
        });
        return Promise.resolve();
      },
    })
  );
  const first = await rt.start(agentIn(), "[answer]");
  expect(listed).toEqual([]);
  await first.ended;
  expect(listed).toEqual([{ gone: true, ref: first.ref }]);
  await (await rt.send(agentIn(), first.ref, "[answer]")).ended;
  expect(listed).toHaveLength(1);
});

test("send: resume, then model and effort again, then the prompt", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const first = await rt.start(agentIn(), "[answer]");
  await first.ended;
  const run = await rt.send(agentIn(), first.ref, "[answer]");
  await run.begun;
  expect((await run.ended).ok).toBe(true);
  expect(kindsOf(dir).slice(5)).toEqual([
    "initialize",
    "resume",
    "config",
    "config",
    "prompt",
  ]);
});

test("a rejected prompt ends the run failed with the error, and its begun rejects", async () => {
  const dir = made();
  const run = await acpRuntime(rowFor(dir)).start(agentIn(), "[fail]");
  await expect(run.begun).rejects.toThrow();
  const end = await run.ended;
  expect(end.ok).toBe(false);
  expect(end.why).toContain("boom");
  expect(end.usage).toBeUndefined();
});

test("a background turn the adapter answers with an error pauses the runtime's background turns, a good run lifts it; his ask's error never does (the spend limit loop of 26 Nov 2026)", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), LAUNCH_WITHIN_MS, 300);
  const ask = await rt.talk(agentIn(), null, "[fail]", () => undefined);
  expect((await ask.ended).ok).toBe(false);
  expect(rt.paused?.()).toBeUndefined();
  await (await rt.start(agentIn(), "[fail]")).ended;
  expect(rt.paused?.()).toContain("the model provider is failing");
  await (await rt.start(agentIn(), "[answer]")).ended;
  expect(rt.paused?.()).toBeUndefined();
});

test("stop ends a hung run cancelled and failed, its adapter gone, its session no longer running", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const run = await rt.start(agentIn(), "[hang]");
  expect(await rt.state(run.ref)).toBe("running");
  await rt.stop(run.ref);
  expect(await run.ended).toEqual({ ok: false, why: "cancelled" });
  expect(isGone(logOf(dir)[0]?.pid ?? 0)).toBe(true);
  expect(await rt.state(run.ref)).toBe("idle");
});

test("a run that ends with no update never began, though a resume replayed one; its end is ok", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const first = await rt.start(agentIn(), "[answer]");
  await first.ended;
  const run = await rt.send(agentIn(), first.ref, "[silent]");
  await expect(run.begun).rejects.toThrow("before the turn began");
  expect((await run.ended).ok).toBe(true);
});

test("a live run reads running and refuses a second send; two sends racing across the state read launch one; after its end a send works", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const first = await rt.start(agentIn(), "[hang]");
  expect(await rt.state(first.ref)).toBe("running");
  await expect(rt.send(agentIn(), first.ref, "[answer]")).rejects.toThrow(
    "is running"
  );
  await rt.stop(first.ref);
  await first.ended;
  const sends = await Promise.allSettled([
    rt.send(agentIn(), first.ref, "[hang]"),
    rt.send(agentIn(), first.ref, "[hang]"),
  ]);
  expect(sends.map((s) => s.status).toSorted()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(logOf(dir).filter((l) => l.resume)).toHaveLength(1);
  await rt.stop(first.ref);
  await Promise.all(
    sends.flatMap((s) => (s.status === "fulfilled" ? [s.value.ended] : []))
  );
  const again = await rt.send(agentIn(), first.ref, "[answer]");
  expect((await again.ended).ok).toBe(true);
});

test("an adapter killed mid-turn (a desk restart) ends the run failed; a new runtime reads the session from its row", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const run = await rt.start(agentIn(), "[hang]");
  process.kill(logOf(dir)[0]?.pid ?? 0, "SIGKILL");
  expect(await run.ended).toEqual({ ok: false, why: "ACP connection closed" });
  // A closed connection is no provider error: it pauses nothing.
  expect(rt.paused?.()).toBeUndefined();
  const after = acpRuntime(rowFor(dir, () => Promise.resolve("gone")));
  expect(await after.state(run.ref)).toBe("gone");
});

test("an adapter that never answers fails the launch within the limit, and is killed", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), 3000);
  await expect(rt.start(agentIn("stall"), "[answer]")).rejects.toThrow(
    "did not answer within"
  );
  expect(isRunning(dir)).toBe(false);
});

test("a spawn that fails (a missing folder) fails the start; it never hangs", async () => {
  const dir = made();
  await expect(
    acpRuntime(rowFor(dir)).start(
      { ...agentIn(), folder: join(dir, "missing") },
      "[answer]"
    )
  ).rejects.toThrow();
});
