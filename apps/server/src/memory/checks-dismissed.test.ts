import { expect, test } from "bun:test";
import {
  checksOf,
  dismissedSubjectsOf,
  noMatterChecksByPartyOf,
} from "./checks";
import { about, inputs, voice } from "./checks-test-inputs";
import { cardSubjectOf } from "./voice-guesses";

const ID = "inf_kit";
const REF = `person:${ID}`;

// Regression case main-session-dismiss-check: a question he dismissed ("I don't care") is never asked again.
test("a question he dismissed (`check-dismissed`, by its ref) is never asked again", () => {
  const lines = [about(REF), about(REF)];
  expect(checksOf(inputs(lines, { inferred: [ID] })).map((c) => c.ref)).toEqual(
    [REF]
  );
  expect(
    checksOf({
      ...inputs(lines, { inferred: [ID] }),
      dismissedChecks: new Set([REF]),
    })
  ).toEqual([]);
});

// Regression case main-session-dismiss-check: a voice group's ref changes with each new recording; dismissed, it stays
// dismissed.
test("a voice question he dismissed is not asked again once its group gains a recording", () => {
  const first = checksOf(inputs([], { voices: [voice("v1")] }))[0]?.ref ?? "";
  const grown = voice("v1", {
    voices: [
      { conversationId: "c1", jobId: "job-1", speakerLabel: "A" },
      { conversationId: "c2", jobId: "job-2", speakerLabel: "B" },
    ],
  });
  expect(checksOf(inputs([], { voices: [grown] }))[0]?.ref).not.toBe(first);
  expect(
    checksOf({
      ...inputs([], { voices: [grown] }),
      dismissedChecks: new Set([cardSubjectOf(first)]),
    })
  ).toEqual([]);
});

// A guessed person's suggestions (`suggestedPeople`, its matter's people) are who it may be instead, never who it is
// about: it is listed under its own ref alone.
test("a guess on no matter is about itself, not its suggestions", () => {
  const bo = { kind: "person" as const, name: "Bo", ref: "person:bo" };
  const guessed = {
    likelyPeople: [],
    matter: null,
    ref: "person:inf_lou",
    subject: null,
    suggestedPeople: [bo],
  };
  expect([...noMatterChecksByPartyOf([guessed], (r) => r).keys()]).toEqual([
    "person:inf_lou",
  ]);
});

test("his older I don't care on a name still hides that name's question until it is migrated", () => {
  const at = "2026-11-01T09:00:00.000Z";
  expect(
    dismissedSubjectsOf([
      {
        at,
        kind: "not-worth-naming",
        nameOrHandle: "Bastien",
        schemaVersion: 1,
      },
      { at, kind: "check-dismissed", ref: "person:inf_kit", schemaVersion: 1 },
    ])
  ).toEqual(
    new Set([cardSubjectOf("name:bastien"), cardSubjectOf("person:inf_kit")])
  );
});
