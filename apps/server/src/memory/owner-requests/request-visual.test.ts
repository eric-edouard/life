import { describe, expect, test } from "bun:test";

import { readRequestRefsProblem, readsOnce } from "../lookups/find-refs";
import {
  agentQuestionVersionOf,
  submittedRequestOf,
} from "../needs-owner/submitted-request-summary";
import { readAskPage } from "./owner-request-pages";
import { pageHintOf } from "./owner-request-problems";
import { Ask } from "./request-submission";
import { SubmittedRequestDetails } from "./submitted-request-events";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

const parseErrorOf = (result: ReturnType<typeof Ask.safeParse>) => {
  if (result.success) throw new Error("expected parse to fail");
  return result.error;
};

const baseAsk = {
  ask: "Review the bonus form",
  context: "Four employees at €150 each. Two issues found before signing.",
  deadline: "2027-01-10T10:00:00.000Z",
  options: [
    { id: "send", label: "Send reply" },
    { icon: "drop" as const, id: "drop", label: "Drop it" },
  ],
  question: "Send this correction before signing?",
  recommended: "send",
  title: "Check Christmas bonus before signing",
};

describe("Ask.visual (Phase 2)", () => {
  test("accepts valid visual, normalizes refs, refuses oversized payloads with ask/visual hint", () => {
    const ok = Ask.parse({
      ...baseAsk,
      visual: {
        fallback: "4 x €150 = €600. SIRET mislabelled as SIREN.",
        html: '<div class="card"><span class="num">€600</span></div>',
        refs: ["msg:whatsapp|ok", "life:matter_aaaaaaaaaaaa"],
        title: "Bonus check",
      },
    });
    expect(ok.visual?.refs).toEqual([
      "life:msg:whatsapp|ok",
      "life:matter_aaaaaaaaaaaa",
    ]);

    const tooBig = Ask.safeParse({
      ...baseAsk,
      visual: {
        fallback: "Summary",
        html: "x".repeat(64_001),
      },
    });
    expect(tooBig.success).toBe(false);
    expect(pageHintOf({}, parseErrorOf(tooBig))).toBe(
      ' Read fetch("ask/visual").'
    );
  });

  test("refuses unverified visual.refs via readRequestRefsProblem", async () => {
    const parsed = Ask.parse({
      ...baseAsk,
      visual: {
        fallback: "Summary",
        html: '<a href="life:msg:whatsapp|does-not-exist">Open</a>',
        refs: ["life:msg:whatsapp|does-not-exist"],
      },
    });
    const problem = await readRequestRefsProblem(parsed, readsOnce());
    expect(problem).toContain("the visual's `refs` entry");
    expect(problem).toContain("opens nothing");
  });

  test("surfaces visual on submittedRequestOf and excludes it from cardVersionOf", () => {
    const stored: Omit<SubmittedRequestForOwner, "state"> =
      SubmittedRequestDetails.parse({
        ...baseAsk,
        visual: {
          fallback: "4 x €150 = €600.",
          html: '<div class="card">€600</div>',
        },
        asker: "agent",
        at: "2026-12-21T10:00:00.000Z",
        id: "dec_aaaaaaaaaaaa",
        kind: "asked",
        schemaVersion: 3,
      });
    const withoutVisual: Omit<SubmittedRequestForOwner, "state"> = {
      ...stored,
      visual: undefined,
    };
    expect(submittedRequestOf(stored).visual).toEqual(stored.visual ?? null);
    expect(submittedRequestOf(withoutVisual).visual).toBeNull();
    expect(agentQuestionVersionOf(stored)).toBe(
      agentQuestionVersionOf(withoutVisual)
    );
  });

  test("exposes ask/visual page via readAskPage", () => {
    const index = readAskPage("ask/owner_request");
    expect(index).toContain("ask/visual");
    const page = readAskPage("ask/visual");
    expect(page).toContain("It must earn its place");
    expect(page).toContain("Separation of powers");
  });
});
