import { expect, spyOn, test } from "bun:test";

import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "./answer-result";

// The Messages fix ask's At my Mac, answered from his phone: its whole answer as the phone decodes it (`AnswerResult`).

for (const isMacApp of [false, true]) {
  test(`${isMacApp ? "Mac" : "phone"} fix-at-mac-answer-decodes: the Messages fix's Check Messages again (run-check) and Show on my computer answer in the phone's AnswerResult shape`, async () => {
    const ref = "fix:messages-automation/0.26.6 25B200";
    const fixCard: OpenRequestForOwner = {
      about: [],
      asker: "life",
      at: null,
      cardVersion: "0000000000000000",
      clips: [],
      confirm: [],
      context: null,
      deadline: null,
      draft: null,
      goal: null,
      group: "fix",
      isWaitingOnOwner: true,
      kind: "fix",
      lifeLinks: [],
      likelyPeople: [],
      links: [],
      matter: null,
      notSent: null,
      onMatters: [],
      onSilence: null,
      options: [
        {
          icon: "done",
          id: "run-check",
          label: "Check Messages again",
          looks: true,
          role: "run-check",
          takes: null,
        },
        {
          id: "show-on-computer",
          label: "Show on my computer",
          looks: true,
          role: "show-on-computer",
          takes: null,
        },
      ],
      pushId: "",
      question: "Fix Messages automation?",
      ref,
      ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
      said: null,
      since: null,
      subject: null,
      title: "Fix Messages automation",
    };
    const listed = spyOn(
      await import("../../memory/needs-owner/owner-request-model"),
      "readSingleOpenRequestForOwner"
    ).mockImplementation((lookupRef) =>
      Promise.resolve(lookupRef === ref ? fixCard : undefined)
    );
    const macAccess = await import("../platform/mac-access");
    const check = spyOn(
      macAccess,
      "checkMessagesAutomation"
    ).mockResolvedValueOnce({
      at: new Date().toISOString(),
      kind: "messages-check",
    });
    const show = spyOn(
      macAccess,
      "showMessagesAutomationOnComputer"
    ).mockResolvedValueOnce({
      at: new Date().toISOString(),
      computerHandoff: {
        acknowledgedAt: "2026-12-18T14:00:01.000Z",
        id: ref,
        nextStep: "Allow Life under Accessibility, then check Messages again",
        requestedAt: "2026-12-18T14:00:00.000Z",
        state: "shown",
        title: "Let Life react and reply in Messages again",
      },
      kind: "done-seen",
      line: "Shown in Life's menu bar on your computer: allow Life under Accessibility, then tap again.",
      state: "not_found",
    });
    const tap = (key: string, option: "run-check" | "show-on-computer") =>
      answerWithResult(
        ref,
        { cardVersion: "0000000000000000", options: [option] },
        {
          answerKey: `${isMacApp}-${key}`,
          isHisPhone: !isMacApp,
          isMacApp,
          reader: { clientId: "test", kind: "app" as const },
          report: () => undefined,
        }
      );
    try {
      // Every `done` line is an object (the phone's `AnswerResult.Line`): a plain sentence there failed his whole answer.
      const started = await tap("tap-mac-1", "run-check");
      expect(started).toMatchObject({
        changed: { answer: "run-check" },
        done: [{ kind: "messages-check" }],
        doneSeen: null,
        kind: "fix",
      });
      expectWire("answer_request_for_owner_fix_checking", started, true);
      const asked = await tap("tap-mac-2", "show-on-computer");
      expect(asked).toMatchObject({
        computerHandoff: { id: ref, state: "shown" },
        done: [{ kind: "done-seen" }],
        doneSeen: { state: "not_found" },
      });
      expect(check).toHaveBeenCalledTimes(1);
      expect(show).toHaveBeenCalledTimes(1);
      expectWire("answer_request_for_owner_fix_shown_on_computer", asked, true);
    } finally {
      show.mockRestore();
      check.mockRestore();
      listed.mockRestore();
    }
  });
}
