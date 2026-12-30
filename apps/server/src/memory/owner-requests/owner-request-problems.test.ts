import { expect, test } from "bun:test";

import {
  agentRequestOf,
  requiresProofReviewOf,
  reviewOptionRoleOf,
} from "./owner-request-problems";

// Regression drop-answer-refuses-reask (#2544): he dropped a card and an agent asked the same thing again at once; only
// his silence held a repeat back. Made-up subject.

const SUBJECT = "obs_000000000c01";
// Its Drop as Life adds it, or an asker's with its drop icon: an id alone is never a Drop.
const OPTIONS = [
  { id: "go", label: "Go" },
  { id: "cancel", label: "Cancel it" },
  { icon: "drop", id: "drop", label: "Drop" },
];
type Changed = Parameters<typeof agentRequestOf>[0]["changed"];
const ask = (changed?: Changed) => ({
  ask: "Decide it",
  options: OPTIONS,
  push: "none",
  recommended: "go",
  subject: SUBJECT,
  ...(changed ? { changed } : {}),
});
const card = (answer: string) =>
  ({
    answer: { options: [answer] },
    at: "2026-12-01T10:00:00.000Z",
    options: OPTIONS,
    state: "answered",
    subject: SUBJECT,
  }) as unknown as Parameters<typeof agentRequestOf>[1][number];

test("drop-answer-refuses-reask: after his Drop the same subject is refused, his edit no way past it; a real change is accepted", () => {
  const problemOf = (changed: Changed, answer = "drop") =>
    agentRequestOf(ask(changed), [card(answer)], {}).problem;
  expect(problemOf(undefined)).toContain("he dropped a card on this subject");
  expect(problemOf(["edit:words"])).toContain("he dropped a card");
  expect(problemOf(["deadline"])).toBe(false);
  // His Go is an answer, not a Drop: asking again is the agent's call.
  expect(problemOf(undefined, "go")).toBe(false);
  // An act whose id is `cancel` ("Cancel the gym membership?") is his yes to it, not his Drop: new cards on it go.
  expect(problemOf(undefined, "cancel")).toBe(false);
});

test("requiresProofReviewOf: table over every option shape, acting marks, plan decline, put-offs, and per-option bindings", () => {
  const cardWide = [{ optionId: undefined }];
  const perOptionA = [{ optionId: "opt_a" }];
  type OptionInput = Parameters<typeof requiresProofReviewOf>[0];
  const check = (
    label: string,
    option: OptionInput,
    {
      plan,
      reviewFiles,
    }: {
      plan?: unknown;
      reviewFiles: readonly { optionId?: string }[] | undefined;
    }
  ) => [
    label,
    requiresProofReviewOf(
      option,
      reviewOptionRoleOf({ plan }, option),
      reviewFiles
    ),
  ];

  const rows: {
    expected: boolean;
    label: string;
    option: OptionInput;
    plan?: unknown;
    reviewFiles?: readonly { optionId?: string }[] | undefined;
  }[] = [
    // No review files: never needs proof.
    {
      expected: false,
      label: "no reviewFiles on approve",
      option: { id: "approve", label: "Approve" },
      reviewFiles: [],
    },
    {
      expected: false,
      label: "undefined reviewFiles on send",
      option: { id: "send", label: "Send", outgoing: true },
      reviewFiles: undefined,
    },
    // Put-offs without icon (disagreement #1: previously refused by server, exempt on phone).
    {
      expected: false,
      label: "id: not-now without icon",
      option: { id: "not-now", label: "Not now" },
    },
    {
      expected: false,
      label: "id: later without icon",
      option: { id: "later", label: "Later" },
    },
    {
      expected: false,
      label: "id: wait without icon",
      option: { id: "wait", label: "Wait" },
    },
    {
      expected: false,
      label: "label: Not yet without icon",
      option: { id: "defer", label: "Not yet" },
    },
    {
      expected: false,
      label: "label: Later without icon",
      option: { id: "defer", label: "Later" },
    },
    {
      expected: false,
      label: "label: Not now without icon",
      option: { id: "defer", label: "Not now" },
    },
    // Put-off with icon.
    {
      expected: false,
      label: "icon: later",
      option: { icon: "later", id: "tmr", label: "Tomorrow" },
    },
    // Plan card decline vs non-plan card decline.
    {
      expected: false,
      label: "plan card decline without icon",
      option: { id: "decline", label: "Decline" },
      plan: [{ text: "Step" }],
    },
    {
      expected: true,
      label: "non-plan card id: decline without icon",
      option: { id: "decline", label: "Decline" },
    },
    // Declines, discards, no-reply, showsComputer.
    {
      expected: false,
      label: "icon: drop",
      option: { icon: "drop", id: "skip", label: "Skip" },
    },
    {
      expected: false,
      label: "icon: no",
      option: { icon: "no", id: "nope", label: "No" },
    },
    {
      expected: false,
      label: "discards: true",
      option: { discards: true, id: "discard", label: "Discard" },
    },
    {
      expected: false,
      label: "closesReply: true",
      option: { closesReply: true, id: "nr", label: "No reply needed" },
    },
    {
      expected: false,
      label: "showsComputer: true",
      option: { id: "pc", label: "See my computer", showsComputer: true },
    },
    {
      expected: false,
      label: "drop with ends: matter",
      option: { ends: "matter", icon: "drop", id: "drop", label: "Drop it" },
    },
    // Approvals and acting marks (never exempt even with misleading icon or label).
    {
      expected: true,
      label: "plain approve",
      option: { id: "approve", label: "Approve" },
    },
    {
      expected: true,
      label: "outgoing send",
      option: { id: "send", label: "Send", outgoing: true },
    },
    {
      expected: true,
      label: "outgoing with icon: later",
      option: { icon: "later", id: "send", label: "Send", outgoing: true },
    },
    {
      expected: true,
      label: "adds with icon: no",
      option: { adds: true, icon: "no", id: "add", label: "Add event" },
    },
    {
      expected: true,
      label: "looks with icon: drop",
      option: { icon: "drop", id: "look", label: "Check", looks: true },
    },
    {
      expected: true,
      label: "runs with icon: later",
      option: { icon: "later", id: "run", label: "Run", runs: true },
    },
    {
      expected: true,
      label: "runsAdmin with icon: drop",
      option: { icon: "drop", id: "admin", label: "Run", runsAdmin: true },
    },
    {
      expected: true,
      label: "signsIn with icon: later",
      option: { icon: "later", id: "signin", label: "Sign in", signsIn: true },
    },
    {
      expected: true,
      label: "verifiesOwner with icon: no",
      option: {
        icon: "no",
        id: "verify",
        label: "Verify",
        verifiesOwner: true,
      },
    },
    {
      expected: true,
      label: "unlocksHost with icon: no",
      option: { icon: "no", id: "unlock", label: "Unlock", unlocksHost: true },
    },
    {
      expected: true,
      label: "ends: matter with label Not now (no drop icon)",
      option: { ends: "matter", id: "end-later", label: "Not now" },
    },
    {
      expected: true,
      label: "ends: step with icon: later",
      option: { ends: "step", icon: "later", id: "end-step", label: "Later" },
    },
    // Per-option binding.
    {
      expected: true,
      label: "per-option bound opt_a",
      option: { id: "opt_a", label: "Option A" },
      reviewFiles: perOptionA,
    },
    {
      expected: false,
      label: "per-option unbound opt_b",
      option: { id: "opt_b", label: "Option B" },
      reviewFiles: perOptionA,
    },
    {
      expected: false,
      label: "per-option bound decline/put-off",
      option: { id: "not-now", label: "Not now" },
      reviewFiles: [{ optionId: "not-now" }],
    },
  ];

  expect(
    rows.map((r) =>
      check(r.label, r.option, {
        plan: r.plan,
        reviewFiles: "reviewFiles" in r ? r.reviewFiles : cardWide,
      })
    )
  ).toEqual(rows.map((r) => [r.label, r.expected]));
});
