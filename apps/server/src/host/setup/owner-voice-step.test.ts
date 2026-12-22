import { expect, test } from "bun:test";

import { MIN } from "../../core/clock";
import { Settings } from "../../core/settings";
import { isVoiceKeptHere, ownerVoiceNoticeOf } from "./owner-voice-step";

const JOB = "00000000-0000-4000-8000-000000000001";
type Given = Parameters<typeof ownerVoiceNoticeOf>[0];
const noticeOf = (
  found: Partial<Given["found"]>,
  given: Partial<Omit<Given, "found">> = {}
) =>
  ownerVoiceNoticeOf({
    checkingMs: 0,
    found: {
      candidates: [],
      checking: 0,
      state: "needed",
      unavailable: [],
      ...found,
    },
    isTranscriptionSet: true,
    recognition: { state: "ready" },
    waitedMs: 0,
    ...given,
  });
const refused = (reason: "overlap" | "too_short", turnIndex: number) => ({
  jobId: JOB,
  reason,
  turnIndex,
});

test("teach-voice-notice-order: the cause that explains the others is said first, and the newest turn's reason", () => {
  const down = { state: "down" } as const;
  expect(
    noticeOf(down, { isTranscriptionSet: false, recognition: { state: "off" } })
  ).toEqual({ id: "not_set_up" });
  expect(noticeOf(down, { recognition: { state: "off" } })).toEqual({
    id: "off",
  });
  expect(
    noticeOf(down, { recognition: { line: "120 MB", state: "downloading" } })
  ).toEqual({ id: "downloading", line: "120 MB" });
  expect(
    noticeOf(down, { recognition: { reason: "No space.", state: "failed" } })
  ).toEqual({ id: "failed", line: "No space." });
  expect(
    noticeOf(down, { recognition: { reason: "No space", state: "failed" } })
  ).toEqual({ id: "failed", line: "No space." });
  expect(noticeOf(down)).toEqual({ id: "down" });
  expect(
    noticeOf({ unavailable: [refused("overlap", 2), refused("too_short", 1)] })
  ).toEqual({ id: "overlap" });
});

test("teach-voice-while-installing: local speech being installed is said, never that transcription must be chosen first", () => {
  const isTranscriptionSet = false;
  const line = "Preparing local speech…";
  expect(
    noticeOf(
      {},
      { isTranscriptionSet, recognition: { line, state: "downloading" } }
    )
  ).toEqual({ id: "downloading", line });
  expect(
    noticeOf(
      {},
      {
        isTranscriptionSet,
        recognition: { reason: "No space.", state: "failed" },
      }
    )
  ).toEqual({ id: "failed", line: "No space." });
  expect(noticeOf({}, { isTranscriptionSet, recognition: null })).toEqual({
    id: "not_set_up",
  });
});

test("teach-voice-unread-is-not-down: a read that failed is tried again, and only a stopped voice server is said to be", () => {
  expect(noticeOf({ state: "unread" })).toEqual({ id: "unread" });
  expect(noticeOf({ state: "down" })).toEqual({ id: "down" });
});

test("teach-voice-model-unreachable: turns waiting on a speaker model that gives no answer are said, not checked for ever", () => {
  expect(noticeOf({ checking: 1, state: "unavailable" })).toEqual({
    id: "identity_unavailable",
  });
  expect(noticeOf({ checking: 1 }, { checkingMs: 5 * MIN - 1 })).toBeNull();
  expect(noticeOf({ checking: 1 }, { checkingMs: 5 * MIN })).toEqual({
    id: "identity_unavailable",
  });
  // A computer that only recognizes voices says `unavailable` until it knows his: nothing heard yet is still listening.
  expect(noticeOf({ state: "unavailable" })).toBeNull();
});

test("nothing is said while it listens, five minutes of nothing is, and a turn to play or a known voice needs no notice", () => {
  expect(noticeOf({}, { waitedMs: 5 * MIN - 1 })).toBeNull();
  expect(noticeOf({}, { waitedMs: 5 * MIN })).toEqual({ id: "nothing" });
  expect(noticeOf({ checking: 1 }, { waitedMs: 9 * MIN })).toBeNull();
  const turn = { end: 9, jobId: JOB, start: 1, text: "Hello", turnIndex: 0 };
  expect(
    noticeOf({ candidates: [turn], unavailable: [refused("too_short", 1)] })
  ).toBeNull();
  expect(
    noticeOf({ state: "ready" }, { isTranscriptionSet: false })
  ).toBeNull();
});

test.each([
  ["local", { transcriber: "local" }, true],
  ["no choice made", undefined, true],
  ["mixed", { transcriber: "hybrid" }, false],
  ["cloud", { transcriber: "mai" }, false],
  [
    "local, with Hey Life in the cloud",
    { heyLifeTranscriber: "mai", transcriber: "local" },
    false,
  ],
])(
  "teach-voice-stays-here: with %s, his voice is said to stay here only when it does",
  (_choice, voice, isKept) => {
    expect(isVoiceKeptHere(Settings.parse({ voice }))).toBe(isKept);
  }
);
