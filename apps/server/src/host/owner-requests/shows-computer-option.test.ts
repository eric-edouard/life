import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { storedCardVersionNow } from "../../test-data/card-version";
import { answerWithResult } from "./answer-result";

// "See my computer" on an agent's card (`showsComputer`): it opens his computer's screen on his phone and answers nothing.

afterEach(() => {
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

test("shows-computer-off: with his computer's screen turned off, no card offers it", async () => {
  const before = readSettings();
  try {
    writeSettings(SETTINGS, {
      ...before,
      host: { ...before.host, screenOnPhone: false },
    });
    await expect(ask()).rejects.toThrow("turned off his computer's screen");
  } finally {
    writeSettings(SETTINGS, before);
  }
});
