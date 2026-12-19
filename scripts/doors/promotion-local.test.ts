import { describe, expect, it, setDefaultTimeout } from "bun:test";

import { INTERRUPTED_CHECK } from "../gates/check-interruption";
import { stepPromotion } from "./promotion";
import { commandOf, localResultOf } from "./promotion-io";
import {
  advance,
  CASE_TIMEOUT_MS,
  finishRun,
  ioOf,
  landReviewed,
  rehearsalOf,
  step,
  tip,
} from "./promotion-rehearsal-fixture";

setDefaultTimeout(CASE_TIMEOUT_MS);

const interrupted = localResultOf({
  code: INTERRUPTED_CHECK,
  stdout: "",
  stderr: "preflight interrupted",
});
describe("private check interruption", () => {
  it("distinguishes an outer signal from output, a numeric exit or install failure", () => {
    const signal = commandOf(["/bin/sh", "-c", "kill -TERM $$"]);
    expect(localResultOf(signal).isInterrupted).toBe(true);
    expect(localResultOf({ ...signal, stdout: "finding" }).isInterrupted).toBe(
      false
    );
    expect(
      localResultOf(commandOf(["/bin/sh", "-c", "exit 143"])).isInterrupted
    ).toBe(false);
    expect(localResultOf(signal, true)).toMatchObject({
      isInfra: true,
      isInterrupted: false,
    });
  });
});
describe("local promotion retry", () => {
  it.each([
    { outcome: "recover", phase: "idle", fixes: 0, agents: 0, mail: 0 },
    { outcome: "repeat", phase: "escalated", fixes: 0, agents: 0, mail: 1 },
    { outcome: "finding", phase: "repairing", fixes: 1, agents: 1, mail: 0 },
  ])("retries the same local phase once before $outcome", async (scenario) => {
    await using r = await rehearsalOf();
    const before = tip(r, "production");
    const candidate = await landReviewed(r, "sample.md", "fixture");
    advance(r);
    await step(r);
    finishRun(r, "success");
    const io = ioOf(r);
    let fixes = 0;
    const local = {
      ...io,
      autofix: () => {
        fixes += 1;
        return Promise.resolve({ landed: "", patch: "" });
      },
      localCheck: () => Promise.resolve(interrupted),
    };
    expect(await stepPromotion(local)).toMatchObject({
      phase: "local",
      candidate,
      localRetried: true,
    });
    expect(fixes).toBe(0);
    expect(r.agents).toHaveLength(0);
    expect(tip(r, "production")).toBe(before);
    const next =
      scenario.outcome === "finding"
        ? localResultOf({ code: 1, stdout: "finding", stderr: "SIGTERM" })
        : interrupted;
    const result =
      scenario.outcome === "recover"
        ? await step(r)
        : await stepPromotion({
            ...local,
            localCheck: () => Promise.resolve(next),
          });
    expect(result.phase).toBe(scenario.phase);
    expect(fixes).toBe(scenario.fixes);
    expect(r.agents).toHaveLength(scenario.agents);
    expect(r.mails).toHaveLength(scenario.mail);
    expect(tip(r, "production")).toBe(
      scenario.outcome === "recover" ? candidate : before
    );
    expect(r.runs).toHaveLength(1);
  });
});
