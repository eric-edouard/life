// Run the three dated-meeting prompt cases with Life's configured engine on a copy.
import assert from "node:assert/strict";
import { isOwnLife } from "@life/server/src/core/platform";
import {
  keptLinks,
  LINKS_PROMPT,
  linkInputOf,
} from "@life/server/src/memory/links";
import { begin, readsOf } from "@life/server/src/memory/run";
import { readEngine } from "@life/server/src/models/llm";

if (isOwnLife() || readEngine() !== "openrouter") {
  throw new Error(
    "Use a data copy and its OpenRouter settings for these cases."
  );
}
const meeting = {
  at: "2026-10-01T09:00:00Z",
  day: "2026-10-01",
  due: "2026-10-03",
  id: "obs_000000000001",
  quote: "I meet Iona at 1pm on October 3.",
  said_by: "me",
  text: "Meet Iona at 1pm on October 3",
  type: "to_do",
};
const cases = [
  ["ends", "My one o'clock meeting with Iona went fine. That's all sorted."],
  ["moved", "Iona and I moved our one o'clock meeting to October 8."],
  [
    "ended_with_followups",
    "I met Iona at one. Now I need to send the minutes and request the figures.",
  ],
] as const;
const evidence = {
  at: "2026-10-03T16:00:00Z",
  day: "2026-10-03",
  id: "obs_000000000002",
  said_by: "me",
  type: "news",
};
const reads = readsOf(
  [meeting, evidence].map((s) => ({ source: "memory", unit: s.id }))
);
const actions = ["send the minutes", "request the figures"];
const step = await begin("links-cases", "main", { prompt: LINKS_PROMPT });
await Promise.all(
  cases.map(async ([relation, quote]) => {
    const call = {
      later: [{ ...evidence, quote, text: quote }],
      open: [meeting],
    };
    await step.attempt(
      async () => {
        const reply = await step.ask({
          dir: `${step.dir}/${relation}`,
          input: linkInputOf(call, "Draft review with Iona", "2026-10-05"),
          prompt: LINKS_PROMPT,
          reads,
        });
        const links = keptLinks(reply, call);
        const [link] = links;
        assert.equal(links.length, 1);
        assert.equal(link?.relation, relation);
        if (relation === "moved") {
          assert.equal(link?.when, "2026-10-08");
        }
        if (relation === "ended_with_followups") {
          const matches = link?.followups?.map((task) =>
            actions.filter((action) => task.includes(action))
          );
          assert.deepEqual(
            matches?.sort(),
            actions.map((action) => [action]).sort()
          );
        }
        console.log(`${relation} passed`);
      },
      { page: relation }
    );
  })
);
const result = step.end({ cases: cases.length });
console.log(`${result.calls} replies, ${result.failed} failed cases`);
process.exitCode = Number(result.failed > 0);
