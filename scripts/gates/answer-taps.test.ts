import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The one in-app path (spec 2026-12-08-chats-tab §8.3, case offline-send-never-queued): every answer a screen sends goes
// through `LifeStore.answerTapped`, which refuses a chat draft's answer out of reach instead of queuing it. A new
// screen's Send that skips it fails here, not his trust.

const IOS = join(import.meta.dir, "../../apps/voice/apps/ios");
const ACTIONS = "Life/Connector/LifeStore+Actions.swift";
const CALLS_ANSWER = /\blife\.answer\(/;

const files = [
  ...new Glob("{Life,NotificationContent,Shared}/**/*.swift").scanSync(IOS),
].sort();
const code = (file: string) =>
  readFileSync(join(IOS, file), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

test("only LifeStore's own actions and the notification's background answer call answer", () => {
  expect(files.filter((file) => CALLS_ANSWER.test(code(file)))).toEqual([
    "Life/Root/LifeApp.swift",
  ]);
  expect(code(ACTIONS)).toContain(
    "await answer(request, for: target, queueIfOutOfReach: mayQueue)"
  );
});
