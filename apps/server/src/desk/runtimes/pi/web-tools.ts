import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { WebSearchProviderName } from "../../../core/web-search-provider";
import { webSearch } from "../../../web-search/backend";
import type { WebResult } from "../../../web-search/contract";
import { webFetch } from "../web-fetch";

// `web_fetch` and `web_search` for an agent of his own Life on pi (Claude Code has its own), given by Life's pi
// extension (`pi-extension.ts`). The web is free to his own agents (SECURITY.md, "Agents"). Search is Life's web search
// (`web-search/`) over the providers his `desk.webSearch` names; never OpenRouter's web plugin, which its
// zero-retention routing does not cover. Each paid search comes back as a call's usage of no tokens, added to the
// turn's billed dollars (`pi-runtime.ts`).

/** The most `web_fetch` gives back as text. */
const FETCH_CHARS = 100_000;

const answer = (t: string) => ({
  content: [{ text: t.slice(0, FETCH_CHARS), type: "text" as const }],
  details: {},
});

/** Registers `web_fetch`. */
export function registerWebFetch(pi: ExtensionAPI) {
  pi.registerTool({
    description:
      "Fetch a web page (http or https) and return its text, or a JSON or text body as it is.",
    execute: async (_id, params: { url: string }, signal) =>
      answer(await webFetch(params.url, signal)),
    label: "Web fetch",
    name: "web_fetch",
    parameters: {
      properties: {
        url: { description: "The page's address", type: "string" },
      },
      required: ["url"],
      type: "object",
    } as never,
  });
}

/** The tool's name: its result's `searchUsd` is a spend (`SPENDING_TOOLS`). */
export const WEB_SEARCH = "web_search";

/** The most of a result's snippet the agent reads. */
const SNIPPET_CHARS = 500;

const resultLine = (r: WebResult, i: number) =>
  `${i + 1}. ${r.title}\n${r.url}\n${r.snippet.slice(0, SNIPPET_CHARS)}`;

/** `web_search`'s answer: the results and who gave them, or why none did; each paid search's price (undefined when unknown: the turn's search dollars null, never guessed). */
export async function searchAnswerOf(
  query: string,
  order: WebSearchProviderName[],
  signal?: AbortSignal
) {
  const { answered, spends, whys } = await webSearch(query, order, signal);
  return {
    searchUsd: spends,
    text: answered
      ? `${answered.provider}\n\n${answered.results.map(resultLine).join("\n\n")}`
      : `No search answered. ${whys.join("; ")}`,
  };
}

/** Registers `web_search` over `order`. */
export function registerWebSearch(
  pi: ExtensionAPI,
  order: WebSearchProviderName[]
) {
  pi.registerTool({
    description:
      "Search the web; returns the top results, each with its title, address and snippet. Read a result with web_fetch.",
    async execute(_id, params: { query: string }, signal) {
      if (!params.query.trim()) {
        throw new Error("an empty query");
      }
      const { searchUsd, text } = await searchAnswerOf(
        params.query,
        order,
        signal
      );
      return { ...answer(text), details: { searchUsd } };
    },
    label: "Web search",
    name: WEB_SEARCH,
    parameters: {
      properties: {
        query: { description: "What to search for", type: "string" },
      },
      required: ["query"],
      type: "object",
    } as never,
  });
}
