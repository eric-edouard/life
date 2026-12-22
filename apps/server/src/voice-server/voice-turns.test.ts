import { expect, test } from "bun:test";

import { parseTurnRef } from "./voice-turns";

// Re-homed case: mail-source-read-as-voice-turn: mail/message refs are never parsed as voice turn refs.
test("mail-source-read-as-voice-turn: parseTurnRef matches voice turns and rejects mail refs", () => {
  expect(parseTurnRef("msg:mail|123:45@example.com")).toBeNull();
  expect(parseTurnRef("msg:gmail|thread-1:msg@example.com")).toBeNull();
  expect(parseTurnRef("job_abc:7@2026-12-01T10:00:00Z")).toEqual({
    jobId: "job_abc",
    turnIndex: 7,
  });
});
