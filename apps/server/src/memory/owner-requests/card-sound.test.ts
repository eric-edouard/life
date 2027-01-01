import { beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { listNotificationSounds } from "../../core/notification-sounds";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { submittedRequestOf } from "../needs-owner/submitted-request-summary";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const ask = (over = {}) => ({
  context: "The plumber has one slot left.",
  deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
  options: [
    { id: "yes", label: "Take it" },
    { id: "wait", label: "Wait" },
  ],
  question: "Take the last slot?",
  title: "Fix the boiler",
  ...over,
});
beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("an asker fits a sound to its card, which his phone reads with it", async () => {
  await submitOwnerRequest("planner", ask({ sound: "Knock" }), NOW);
  const [card] = agentQuestionsNow(NOW);
  const id = listNotificationSounds().find((s) => s.name === "Knock")?.id;
  expect(card && submittedRequestOf(card)).toMatchObject({ sound: id });
});

test("a card with none says none, and an unknown sound or an assistant's path asks nothing", async () => {
  await submitOwnerRequest("planner", ask(), NOW);
  const [card] = agentQuestionsNow(NOW);
  expect(card && submittedRequestOf(card)).not.toHaveProperty("sound");
  for (const sound of ["Trumpet", "/tmp/mine.wav"]) {
    await submitOwnerRequest("planner", ask({ sound }), NOW).then(
      () => expect.unreachable(),
      (error: unknown) => expect(String(error)).toContain("no sound")
    );
  }
  expect(agentQuestionsNow(NOW)).toHaveLength(1);
});
