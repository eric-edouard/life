import { expect, spyOn, test } from "bun:test";
import type { InboxRequestForOwner } from "../../memory/owner-requests/owner-request-model";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "./answer-result";

// The Messages fix ask's At my Mac, answered from his phone: its whole answer as the phone decodes it (`AnswerResult`).

test("fix-at-mac-answer-decodes: the Messages fix's At my Mac answers in the phone's AnswerResult shape: the check started, or Accessibility asked on his Mac with the card left open", async () => {
  const ref = "fix:messages-automation/0.26.6 25B200";
  const listed = spyOn(
    await import("../../memory/owner-requests/owner-request-model"),
    "readRequestsForOwner"
  ).mockResolvedValue([
    {
      about: [],
      cardVersion: "0000000000000000",
      group: "fix",
      matter: null,
      pushId: "",
      ref,
    } as never,
  ] as InboxRequestForOwner[]);
  const check = spyOn(
    await import("../setup/mac-access"),
    "checkMessagesAutomation"
  ).mockResolvedValueOnce({
    at: new Date().toISOString(),
    kind: "messages-check",
  });
  check.mockResolvedValueOnce({
    at: new Date().toISOString(),
    kind: "done-seen",
    line: "Asked on your Mac: allow Life under Accessibility, then tap again",
    state: "not_found",
  });
  const tap = (key: string) =>
    answerWithResult(
      ref,
      { cardVersion: "0000000000000000", options: ["mac"] },
      {
        answerKey: key,
        isHisPhone: true,
        reader: { clientId: "test", kind: "app" as const },
        report: () => undefined,
      }
    );
  try {
    // Every `done` line is an object (the phone's `AnswerResult.Line`): a plain sentence there failed his whole answer.
    const started = await tap("tap-mac-1");
    expect(started).toMatchObject({
      changed: { answer: "mac" },
      done: [{ kind: "messages-check" }],
      doneSeen: null,
      kind: "fix",
    });
    expectWire("answer_request_for_owner_fix_checking", started, true);
    const asked = await tap("tap-mac-2");
    expect(asked).toMatchObject({
      done: [{ kind: "done-seen" }],
      doneSeen: { state: "not_found" },
    });
    expectWire("answer_request_for_owner_fix_asked_on_mac", asked, true);
  } finally {
    check.mockRestore();
    listed.mockRestore();
  }
});
