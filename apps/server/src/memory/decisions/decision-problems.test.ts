import { expect, spyOn, test } from "bun:test";
import type { Matter } from "../../records/matter-version";
// biome-ignore lint/performance/noNamespaceImport: the test spies on its stored matter
import * as matterStore from "../matters/matter-store";
import { agentDecisionOf } from "./decision-problems";

const FIELDS = {
  ask: "Reply to her",
  options: [
    { id: "go", label: "Send it", outgoing: true },
    { id: "no", label: "Not now" },
  ],
  recommended: "go",
};
const owed = {
  id: "matter_aaaaaaaaaaaa",
  sources: [],
  wait: {
    ends: true,
    events: [{ chat: "!chat-dana", from_me: true }],
    expects: "He answers",
  },
} as unknown as Matter;

test("case reply-owed-5-handed-out-by-default: a draft on a reply he owes goes only to its own chat", () => {
  const find = spyOn(matterStore, "findMatter").mockReturnValue(owed);
  const problemOf = (to: string) =>
    agentDecisionOf(
      {
        ...FIELDS,
        draft: { channel: "whatsapp", text: "Yes, Sunday works", to },
      } as Parameters<typeof agentDecisionOf>[0],
      [],
      { matter: owed.id }
    ).problem;
  try {
    expect(problemOf("!chat-dana")).toBe(false);
    // Another chat, or a person in place of its chat key, is refused with the key to use.
    expect(problemOf("!chat-other")).toContain("!chat-dana");
    expect(problemOf("person:test-dana")).toContain("!chat-dana");
  } finally {
    find.mockRestore();
  }
});
