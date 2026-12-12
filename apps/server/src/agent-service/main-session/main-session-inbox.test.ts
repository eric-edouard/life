import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { agentInRole } from "../../agent-service-reads/agent-service-read";
import { clock, DAY } from "../../core/clock";
import { setSettings } from "../../core/settings";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as inbox from "../../host/owner-requests/inbox";
import { readCorrections } from "../../memory/corrections/corrections";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  reply,
  setup,
} from "../test-support/test-agent-service";

// His words through Ask Life on a card or question of his inbox: Life puts it off (his Later) or dismisses it for good,
// itself, never telling him to tap Later. Made-up words.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

const main = () => agentInRole(t.agentService.db, "main");
const asked = (words: string, play: (ref: string) => unknown) =>
  askedOf(t, words, play);
/** A turn that calls registered agent tool `name` with `args`, then answers "**On it**.". */
const simulateAgentToolServer =
  (name: string, args: Record<string, unknown>) => async (r: string) => {
    await callAgentToolOf(t, main()?.id ?? "", name, args);
    t.fake.hear(r, { kind: "words", text: "**On it**." });
  };

// Regression case main-session-later-check: his "ask me tomorrow" on a question of his inbox is his Later on it,
// written by Life, never "tap Later".
test("`correct_memory` `deferred` on a question of his inbox writes his Later on it, his words its note", async () => {
  const open = spyOn(inbox, "readOpenRequestForOwner").mockResolvedValue({
    group: "guessed person",
    kind: "guessed person",
    ref: "check:guessed-test",
  } as never);
  try {
    const later = await asked(
      "About Who's messaging you about the test matter?: ask me tomorrow",
      simulateAgentToolServer("correct_memory", {
        correction: { kind: "deferred", ref: "check:guessed-test" },
        said: "ask me tomorrow",
      })
    );
    expect(later.answer).toEqual(
      reply("**On it**.", { acts: [{ kind: "done" }] })
    );
    expect(open).toHaveBeenCalledWith("check:guessed-test");
    expect(readCorrections().at(-1)).toMatchObject({
      kind: "deferred",
      note: "ask me tomorrow",
      ref: "check:guessed-test",
    });
    // A `until` not a time to come is refused, nothing written; one to come is his Later's own time.
    const before = readCorrections().length;
    for (const until of [
      1_900_000_000_000,
      null,
      "2020-01-01T00:00:00+00:00",
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: one ask at a time, as his phone sends them
      await asked(
        "About Who's messaging you about the test matter?: not until next week",
        simulateAgentToolServer("correct_memory", {
          correction: { kind: "deferred", ref: "check:guessed-test", until },
          said: "not until next week",
        })
      );
    }
    expect(readCorrections()).toHaveLength(before);
    const until = new Date(clock().getTime() + 7 * DAY).toISOString();
    await asked(
      "About Who's messaging you about the test matter?: not until next week",
      simulateAgentToolServer("correct_memory", {
        correction: { kind: "deferred", ref: "check:guessed-test", until },
        said: "not until next week",
      })
    );
    expect(readCorrections().at(-1)).toMatchObject({ kind: "deferred", until });
  } finally {
    open.mockRestore();
  }
});

// Regression case main-session-dismiss-check: his "I don't care" answering one of Life's own questions dismisses it
// for good; an agent's card is answered with its own options, never dismissed.
test("`correct_memory` `decision-dismissed` on one of Life's own questions writes it never asked again; an agent's card is refused", async () => {
  const open = spyOn(inbox, "readOpenRequestForOwner").mockResolvedValue({
    group: "guessed person",
    kind: "guessed person",
    ref: "check:guessed-test",
  } as never);
  try {
    await asked(
      "About Who's messaging you about the test matter?: I don't care",
      simulateAgentToolServer("correct_memory", {
        correction: { kind: "decision-dismissed", ref: "check:guessed-test" },
        said: "I don't care",
      })
    );
    expect(readCorrections().at(-1)).toMatchObject({
      kind: "decision-dismissed",
      note: "I don't care",
      ref: "check:guessed-test",
    });
    const before = readCorrections().length;
    open.mockResolvedValue({
      group: "agent question",
      kind: "agent question",
      ref: "dec_000000000001",
    } as never);
    await asked(
      "About Pay the test plumber?: I don't care",
      simulateAgentToolServer("correct_memory", {
        correction: { kind: "decision-dismissed", ref: "dec_000000000001" },
        said: "I don't care",
      })
    );
    expect(readCorrections()).toHaveLength(before);
  } finally {
    open.mockRestore();
  }
});
