import { briefText, readOwnerName } from "../../models/prompt-parts";
import {
  ANSWER_ICONS,
  isLifeActIcon,
  LIFE_ACT_ICONS,
} from "../../wire/answer-icon";
import { NEED_KINDS, NEED_KINDS_LINE, needPageOf } from "../asks/needs";
import { ASK_PAGE } from "../refs/ref-kinds";
import { CHANGES, DONE_SEEN_BY } from "./request-submission";

// How an agent learns to submit a request, a little at a time (the owner request contract): `DECISION_RULES`, the short rules every
// tool that asks one shows, names each part in one line; the details of each come from `fetch("ask/<name>")`
// (`readAskPage`), so an agent reads only what it uses. The pages here are the parts that are no need's kind (`needs.ts`
// holds those); the card's shape is `request-submission.ts`'s.

/** The self-check every asker runs on a card before asking it, in his voice (his word of 22 Nov 2026: put yourself in his shoes; what is surfaced must cut his load); `loadProblemOf` (`owner-request-problems.ts`) refuses what code can see of it. */
export const DECISION_SELF_CHECK = briefText("decision-self-check.v2", [], {
  owner: "{{owner}}",
});
/** Rendered only for a request, never while a connector's static tool catalog loads. */
export const readRequestSelfCheck = () => briefText("decision-self-check.v2");

/** The card's rules in words, for every tool that asks one (the connector's `submit_request_for_owner`, the agent tool server's). */
export const DECISION_RULES = briefText("decision-rules.v2", [], {
  changes: CHANGES.filter((c) => c !== "edit:hand").join(", "),
  doneSeenBy: DONE_SEEN_BY.map((b) => `\`${b}\``).join(", "),
  needKinds: NEED_KINDS_LINE,
  owner: "{{owner}}",
  selfCheck: DECISION_SELF_CHECK,
});

/** The current owner rendered for a page read, never a static tool description. */
export const readRequestRules = () =>
  DECISION_RULES.replaceAll("{{owner}}", readOwnerName());

/** Who a message goes to when a name fits several people (his direction of 27 Nov 2026): context first, his ask only when unsure. */
export const RECIPIENT_RULE =
  "when a name fits several people, pick the one the context makes certain (who the matter or ask is about, who he last wrote to about it: `read_chat_history` with `who`, `read_people_and_organizations`); only when it is not certain, ask him which one, the likeliest people as the answers, and nothing else";

/** The pages `fetch("ask/<name>")` opens (`prompts/ask-pages.v4.md`, one `## <name>` heading each: `draft`, `options`, `payment`, `plan`). */
const PAGES: Record<string, string> = Object.fromEntries(
  briefText("ask-pages.v4", [], {
    answerIcons: ANSWER_ICONS.filter((i) => !isLifeActIcon(i)).join(", "),
    lifeActIcons: LIFE_ACT_ICONS.join(", "),
    owner: "{{owner}}",
    recipientRule: RECIPIENT_RULE,
  })
    .split(/^## /m)
    .slice(1)
    .map((page) => {
      const [name = "", ...text] = page.split("\n");
      return [name, text.join("\n").trim()];
    })
);

/** All detail pages `fetch("ask/<name>")` opens (excluding `ask/decision` itself). */
export const ASK_DETAIL_PAGES = [...Object.keys(PAGES), ...NEED_KINDS].map(
  (p) => `ask/${p}`
);

/** The page `fetch("ask/<name>")` opens: `ask/decision` (the full owner request rules and page index), a part's rules, or a need kind's; none for another name. */
export function readAskPage(id: string) {
  const name = ASK_PAGE.exec(id)?.[1] ?? "";
  if (name === "decision") {
    return `${readRequestRules()}\n\nPages: ${ASK_DETAIL_PAGES.join(", ")}`;
  }
  const page = Object.hasOwn(PAGES, name) ? PAGES[name] : needPageOf(name);
  return page?.includes("{{owner}}")
    ? page.replaceAll("{{owner}}", readOwnerName())
    : page;
}

/** Why an ask page opens nothing: the pages there are, the calling server's tool pages (`tools`, by name) among them. */
export const noAskPageOf = (id: string, tools: readonly string[] = []) =>
  `no page ${id}: ${["ask/decision", ...ASK_DETAIL_PAGES, ...tools.map((t) => `ask/${t}`)].join(", ")}`;
