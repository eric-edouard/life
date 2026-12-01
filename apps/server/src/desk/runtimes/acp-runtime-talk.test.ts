import { expect, setDefaultTimeout, test } from "bun:test";
import {
  agentIn,
  isGone,
  isRunning,
  kindsOf,
  logOf,
  made,
  rowFor,
} from "../../../fixtures/fake-acp-runtime-fixture";
import { RULES_HEADING } from "../../core/names";
import { untilAnswers } from "../../core/proc";
import { acpRuntime } from "./acp-runtime";
import { LAUNCH_WITHIN_MS } from "./session-runtime";

setDefaultTimeout(30_000);

test("talk: one process kept across prompts, its updates heard as they come, a new session listed in his app only once closed idle; keep resumes it, listed again never; stop closes it", async () => {
  const dir = made();
  const listed: string[] = [];
  const rt = acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), {
      listInApp: (_a, ref) => {
        listed.push(ref);
        return Promise.resolve();
      },
    }),
    LAUNCH_WITHIN_MS,
    300
  );
  const heard: unknown[] = [];
  const first = await rt.talk(agentIn(), null, "[answer]", (u) =>
    heard.push(u)
  );
  expect((await first.ended).ok).toBe(true);
  expect(heard).toEqual([{ kind: "words", text: "ok" }]);
  expect(await rt.state(first.ref)).toBe("running");
  await expect(rt.send(agentIn(), first.ref, "[answer]")).rejects.toThrow(
    "is running"
  );
  const again = await rt.talk(agentIn(), first.ref, "[door]", () => undefined);
  expect(again.ref).toBe(first.ref);
  expect((await again.ended).ok).toBe(true);
  expect(kindsOf(dir).filter((k) => k !== "asked" && k !== "config")).toEqual([
    "initialize",
    "made",
    "prompt",
    "prompt",
  ]);
  expect(new Set(logOf(dir).map((l) => l.pid)).size).toBe(1);
  expect(listed).toEqual([]);
  const pid = logOf(dir)[0]?.pid ?? 0;
  await untilAnswers(
    async () => isGone(pid) || undefined,
    "the adapter ending",
    20_000,
    50
  );
  expect(isGone(pid)).toBe(true);
  expect(await rt.state(first.ref)).toBe("idle");
  await untilAnswers(
    async () => listed.length > 0 || undefined,
    "the session listed",
    20_000,
    50
  );
  expect(listed).toEqual([first.ref]);
  await rt.keep(agentIn(), first.ref);
  expect(kindsOf(dir).at(-1)).toBe("config");
  expect(logOf(dir).filter((l) => l.resume)).toHaveLength(1);
  const kept = logOf(dir).at(-1)?.pid ?? 0;
  await rt.stop(first.ref);
  expect(isGone(kept)).toBe(true);
  expect(await rt.state(first.ref)).toBe("idle");
  expect(listed).toEqual([first.ref]);
});

test("an ask's session holds its rules as standing instructions on every open, new or resumed, read fresh; a turn's session never gets them", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), LAUNCH_WITHIN_MS, 300);
  const heldOf = (rules: string) => ({
    content: [{ text: `${RULES_HEADING}\n\n${rules}`, type: "text" }],
    mode: "append",
  });
  const first = await rt.talk(
    { ...agentIn(), rules: "Brief one." },
    null,
    "[answer]",
    () => undefined
  );
  await first.ended;
  await rt.stop(first.ref);
  await rt.keep({ ...agentIn(), rules: "Brief two." }, first.ref);
  await rt.stop(first.ref);
  const turn = await rt.start(
    { ...agentIn(), rules: "Brief one." },
    "[answer]"
  );
  await turn.ended;
  const opens = logOf(dir).flatMap(
    (l) => (l.new ?? l.resume ?? []) as object[]
  );
  expect(
    opens.map((o) => (o as { systemPrompt?: unknown }).systemPrompt)
  ).toEqual([heldOf("Brief one."), heldOf("Brief two."), undefined]);
});

test("talk and keep racing open one process; a stopped kept session's old timer never drops the next one mid-answer; a ref switch while answering is refused", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), LAUNCH_WITHIN_MS, 300);
  const first = await rt.talk(agentIn(), null, "[answer]", () => undefined);
  await first.ended;
  await rt.stop(first.ref);
  const [, run] = await Promise.all([
    rt.keep(agentIn(), first.ref),
    rt.talk(agentIn(), first.ref, "[hang]", () => undefined),
  ]);
  expect(logOf(dir).filter((l) => l.resume)).toHaveLength(1);
  await expect(rt.keep(agentIn(), "another-session")).rejects.toThrow(
    "is answering"
  );
  await Bun.sleep(600);
  expect(await rt.state(first.ref)).toBe("running");
  await rt.stop(first.ref);
  expect(await run.ended).toEqual({ ok: false, why: "cancelled" });
  expect(await rt.state(first.ref)).toBe("idle");
});

test("a stop while a send launches kills its adapter at once: the launch fails", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const launching = rt.send(agentIn("stall"), "fake-x", "[answer]");
  await untilAnswers(
    async () => isRunning(dir) || undefined,
    "the adapter starting",
    20_000,
    50
  );
  await rt.stop("fake-x");
  // Killed by the stop, not failed by the launch's own limit.
  await expect(launching).rejects.not.toThrow("did not answer within");
  await untilAnswers(
    async () => !isRunning(dir) || undefined,
    "the adapter ending",
    20_000,
    50
  );
});
