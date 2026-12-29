import { expect, test } from "bun:test";

import { z } from "zod";

import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { expectWire } from "../../test-data/connector/wire-fixture";
import type { ReplyAboutReads } from "./reply-about";
import { replyOf, titleOnScreenOf } from "./reply-about";

// Made-up requests, matters and words throughout.

const DEC = "dec_0000000000a1";
const MATTER = "matter_0000000000a1";
const TITLE = "Send the garden plan to Nora";
const screen = (open: string, title: string | undefined = TITLE) =>
  JSON.stringify({ open, tab: "thread", title });
const card = (more: Record<string, unknown> = {}) =>
  z.custom<SubmittedRequestForOwner>().parse({
    draft: { channel: "gmail", text: "Here it is", to: "nora@example.com" },
    id: DEC,
    options: [],
    state: "open",
    ...more,
  });
const reads = (
  d?: SubmittedRequestForOwner,
  gone: string[] = [],
  hides?: Partial<ReplyAboutReads["visibility"]>
): ReplyAboutReads => ({
  gone: new Set(gone),
  requests: new Map(d ? [[d.id, d]] : []),
  visibility: hides && {
    isMatterIdHidden: () => false,
    isRefHidden: () => false,
    isRequestHidden: () => false,
    ...hides,
  },
});
const words = `About ${TITLE}: Send it to Sam instead`;

test("a reply names what it was about, by what it is and how it stands now", () => {
  const e = { screen: screen(DEC), words };
  const about = (d?: SubmittedRequestForOwner) => replyOf(e, reads(d)).about;
  expect(replyOf(e, reads(card()))).toEqual({
    about: { kind: "mail", line: "Draft mail", ref: DEC, title: TITLE },
    words,
  });
  expect(about(card({ draft: { channel: "whatsapp" } }))).toMatchObject({
    kind: "message",
    line: "Draft message",
  });
  expect(about(card({ draft: undefined }))).toMatchObject({
    kind: "request",
    line: "Request",
  });
  expect(about(card({ state: "withdrawn" }))?.line).toBe("No longer needed");
  expect(
    about(
      card({
        answer: { options: ["yes"] },
        draft: undefined,
        state: "answered",
      })
    )?.line
  ).toBe("Answered");
  const answered = (options: string[]) =>
    about(
      card({
        answer: { options },
        options: [{ discards: true, id: "discard" }, { id: "no-reply" }],
        state: "answered",
      })
    )?.line;
  expect(answered(["discard"])).toBe("Discarded");
  expect(answered(["no-reply"])).toBe("Answered");
  const doneSeen = { state: "seen" };
  expect(about(card({ doneSeen, state: "seen" }))?.line).toBe("Done");
  // He said he paid, and Life saw it: his answer stands, and it is done.
  expect(
    about(card({ answer: { options: ["paid"] }, doneSeen, state: "answered" }))
      ?.line
  ).toBe("Done");
  expect(
    about(
      card({
        answer: { options: ["send"] },
        options: [{ id: "send", outgoing: true }],
        send: { at: "2026-11-18T10:00:00.000Z", kind: "sent" },
        state: "answered",
      })
    )?.line
  ).toBe("Sent");
  // One of Life's own checks, answered since: still what he replied about.
  expect(
    replyOf({ screen: screen("voice:7"), words }, reads()).about
  ).toMatchObject({ kind: "request", ref: "voice:7" });
});

test("words on a matter carry no About: what was open names it, with files alone too", () => {
  for (const said of ["Ask Sam too", ""]) {
    expect(
      replyOf({ screen: screen(MATTER), words: said }, reads())
    ).toMatchObject({ about: { kind: "matter", ref: MATTER }, words: said });
  }
});

test("what he deleted or hid is not named, in the header or in his words", () => {
  const e = { screen: screen(DEC), words };
  const bare = { words: "Send it to Sam instead" };
  expect(replyOf(e, reads(card(), [DEC]))).toEqual(bare);
  const step = "obs_0000000000c7";
  expect(replyOf(e, reads(card({ subject: step }), [step]))).toEqual(bare);
  expect(
    replyOf(e, reads(card(), [], { isRequestHidden: () => true }))
  ).toEqual(bare);
  expect(
    replyOf(
      { screen: screen(MATTER), words: "Ask Sam too" },
      reads(undefined, [], { isMatterIdHidden: (id) => id === MATTER })
    )
  ).toEqual({ words: "Ask Sam too" });
});

test("a plain ask stays as he wrote it, whatever was open or stored", () => {
  for (const stored of [
    null,
    JSON.stringify({ tab: "thread" }),
    JSON.stringify({ open: DEC }),
    JSON.stringify({ old: "shape" }),
    // A reply to an answer of Life's names that answer, not what was open.
    screen("chat:made-up", "Your question"),
  ]) {
    expect(replyOf({ screen: stored, words: "Hello" }, reads())).toEqual({
      words: "Hello",
    });
  }
  expect(titleOnScreenOf(JSON.stringify({ old: "shape" }))).toBeNull();
});

test("the phones read each kind of header as Life writes it", () => {
  const about = (ref: string, d?: SubmittedRequestForOwner) =>
    replyOf({ screen: screen(ref), words }, reads(d)).about;
  const abouts = [
    about(DEC, card()),
    about(DEC, card({ draft: { channel: "whatsapp" } })),
    about(DEC, card({ draft: undefined })),
    about(MATTER),
    about("person:test-nora"),
  ];
  expect(abouts).not.toContain(undefined);
  expectWire("reply_about", abouts);
});
