// Run the three dated-meeting prompt cases with Life's configured engine on a copy.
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
const step = await begin("links-cases", "main", { prompt: LINKS_PROMPT });
await Promise.all(
  cases.map(async ([relation, quote]) => {
    const later = {
      at: "2026-10-03T16:00:00Z",
      day: "2026-10-03",
      id: "obs_000000000002",
      quote,
      said_by: "me",
      text: quote,
      type: "news",
    };
    const call = { later: [later], open: [meeting] };
    await step.attempt(
      async () => {
        const reply = await step.ask({
          dir: `${step.dir}/${relation}`,
          input: linkInputOf(call, "Draft review with Iona", "2026-10-05"),
          prompt: LINKS_PROMPT,
          reads: readsOf(
            [meeting, later].map((s) => ({ source: "memory", unit: s.id }))
          ),
        });
        const found = keptLinks(reply, call);
        if (
          found.length !== 1 ||
          found[0]?.relation !== relation ||
          (relation === "moved" && found[0].when !== "2026-10-08")
        ) {
          throw new Error("Incorrect meeting outcome");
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
