import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { isScreenOnPhone, setSettings } from "../../core/settings";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { storedCardVersionNow } from "../../test-data/card-version";
import { changeSetting } from "../settings/settings-gate";
import { answerWithResult } from "./answer-result";

// "See my computer" on an agent's card (`showsComputer`): it opens his computer's screen on his phone and answers nothing.

beforeEach(() => {
  setSettings({ host: { screenOnPhone: true } });
});
afterEach(() => {
  setSettings({ host: null });
  rmSync(OWNER_REQUESTS, { force: true });
});

const SEE = { id: "see", label: "See my computer", showsComputer: true };
const DONE = { id: "done", label: "Done" };
const ask = (over: Record<string, unknown> = {}) =>
  submitOwnerRequest("planner", {
    context: "The booking page asks if you are human.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    onSilence: null,
    options: [SEE, DONE],
    question: "Solve the check so the booking can go on?",
    title: "Your computer needs you",
    ...over,
  });
const tap = (id: string, option: string) =>
  answerWithResult(
    id,
    { cardVersion: storedCardVersionNow(id), options: [option] },
    {
      answerKey: `tap-${option}`,
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );

test("shows-computer-answers-nothing: an older phone that sends it as an answer is told why, and the card stays open for his real one", async () => {
  const { id } = await ask();
  await expect(tap(id, "see")).rejects.toThrow("only opens your computer");
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("open");
  await tap(id, "done");
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("answered");
});

test("shows-computer-rules: one at most, with no other mark, no icon, no draft, and never what silence picks", async () => {
  for (const [over, why] of [
    [
      { options: [SEE, { ...SEE, id: "again" }, DONE] },
      "one `showsComputer` option at most",
    ],
    [{ onSilence: "see" }, "never takes a `showsComputer`"],
    [{ options: [{ ...SEE, outgoing: true }, DONE] }, "no other mark"],
    [{ options: [{ ...SEE, icon: "open" }, DONE] }, "has no `icon`"],
  ] as const) {
    await expect(ask(over)).rejects.toThrow(why);
  }
});

test("shows-computer-off: until he turns his computer's screen on, no card offers it and no view opens, turned off or never set", async () => {
  for (const host of [{ screenOnPhone: false }, null]) {
    setSettings({ host });
    expect(isScreenOnPhone()).toBe(false);
    await expect(ask()).rejects.toThrow("is off: no `showsComputer`");
  }
  // "Turn it on" on his phone, on a computer that never had the setting.
  await changeSetting(
    [{ key: "host.screenOnPhone", value: true }],
    "phone",
    "tap"
  );
  expect(isScreenOnPhone()).toBe(true);
  await ask();
});
