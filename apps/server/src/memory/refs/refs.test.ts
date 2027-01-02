import { expect, test } from "bun:test";

import { parseSourcedRef } from "../../core/source-name";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  askDeepLinkOf,
  deepLinkOf,
  deletionRefusalOf,
  lifeLinksOf,
  lifeRefsOf,
  parseRef,
  parseThreadEntryRef,
  shownCardOf,
  threadEntryRefOf,
} from "./refs";

const REQUEST_LINK = "life://open?kind=requestForOwner&ref=";
test("parseRef: one grammar, each kind from its ref", () => {
  const kind = (id: string) => {
    const r = parseRef(id);
    return "error" in r ? r.error : r.kind;
  };
  expect(kind("ask/draft")).toBe("ask");
  expect(kind("person:test-ana/now")).toBe("person");
  expect(kind("matter_0123456789ab")).toBe("matter");
  // A lone to-do item's matter has the item's key.
  expect(kind("entry_0123456789ab")).toBe("matter");
  expect(kind("obs_0123456789ab")).toBe("observation");
  expect(kind("unit_0123456789ab")).toBe("unit");
  expect(kind("apt_0123456789ab")).toBe("appointment");
  expect(kind("file:whatsapp:120@g.us/S1")).toBe("file");
  expect(kind("job-1:3@2026-10-14T10:06:00.000Z")).toBe("turn");
  expect(kind("claude:w1")).toBe("conversation");
  // What a deletion may name: an episode, a decision.
  expect(kind("ep_0123456789ab")).toBe("episode");
  expect(kind("dec_0123456789ab")).toBe("requestForOwner");
  expect(kind("person:test-ana")).toContain("not a read part ref");
  expect(kind("msg:NOWHERE|x")).toContain("not a message ref");
  expect(kind("msg:whatsapp|")).toContain("not a message ref");
  // His payments of some days, as `read_payments` shows them: a table's `from`.
  expect(parseRef("payments-days:2026-11-01/2026-11-30")).toMatchObject({
    from: "2026-11-01",
    kind: "payments",
    to: "2026-11-30",
  });
  for (const bad of [
    "2026-11-01",
    "2026-11-30/2026-11-01",
    "2026-11/2026-12",
    "a/b/c",
    "2026-02-30/2026-03-01",
    "2025-01-01/2026-02-01",
  ]) {
    expect(kind(`payments-days:${bad}`)).toContain("not a payments ref");
  }
});

test("a matter's thread: a matter's or a step's id, then /thread, `before` a day", () => {
  expect(parseRef("matter_0123456789ab/thread/before/2026-10-03")).toEqual({
    id: "matter_0123456789ab/thread/before/2026-10-03",
    kind: "matter",
    thread: { before: "2026-10-03", matter: "matter_0123456789ab" },
  });
  expect(parseRef("obs_0123456789ab/thread")).toMatchObject({
    kind: "matter",
    thread: { matter: "obs_0123456789ab" },
  });
  // matters-bounded-passes: a moment exposes its episode id, but only matter, ledger and observation ids open threads.
  expect(parseRef("ep_0123456789ab")).toMatchObject({ kind: "episode" });
  expect(parseRef("ep_0123456789ab/thread")).toStrictEqual({
    error:
      '"ep_0123456789ab" in "ep_0123456789ab/thread" is not a matter\'s id',
  });
  expect(parseRef("entry_0123456789ab/thread")).toMatchObject({
    kind: "matter",
    thread: { matter: "entry_0123456789ab" },
  });
  expect(parseRef("unit_0123456789ab/thread")).toEqual({
    error:
      '"unit_0123456789ab" in "unit_0123456789ab/thread" is not a matter\'s id',
  });
  expect(parseRef("matter_0123456789ab/thread/before/oct")).toEqual({
    error:
      'before "oct" in "matter_0123456789ab/thread/before/oct" is not a day (YYYY-MM-DD)',
  });
});

test("a message ref splits at its first |: the message id may hold / and #", () => {
  expect(parseRef("msg:github|github:acme/tools#12/c9|x")).toEqual({
    id: "msg:github|github:acme/tools#12/c9|x",
    kind: "message",
    message: "github:acme/tools#12/c9|x",
    source: "github",
  });
  expect(parseSourcedRef("msg:whatsapp|m1")).toStrictEqual({
    id: "msg:whatsapp|m1",
    kind: "message",
    message: "m1",
    source: "whatsapp",
  });
  expect(parseSourcedRef("ep_0123456789ab")).toStrictEqual({
    error: '"ep_0123456789ab" is not a sourced ref',
  });
});

test("lifeRefsOf: link destinations as Markdown reads them, never in code, percent-decoded, each once", () => {
  const md = [
    "Kit [quoted](life:unit_0123456789ab) and [again](life:unit_0123456789ab).",
    "Her [message](<life:msg:github|github:acme/tools%2312/c9>), [a site](https://example.com) and [the plan][plan].",
    "Not this: `[x](life:unit_ffffffffffff)`",
    "",
    "    [nor this, indented](life:unit_eeeeeeeeeeee)",
    "",
    "```",
    "[nor this](life:obs_ffffffffffff)",
    "```",
    "",
    "[plan]: life:obs_0123456789ab",
  ].join("\n");
  expect(lifeRefsOf(md)).toEqual([
    "unit_0123456789ab",
    "msg:github|github:acme/tools#12/c9",
    "obs_0123456789ab",
  ]);
  // An observation is one, an owner step's too: no matter has its id.
  expect(lifeLinksOf(md)).toEqual([
    { kind: "unit", ref: "unit_0123456789ab" },
    { kind: "message", ref: "msg:github|github:acme/tools#12/c9" },
    { kind: "observation", ref: "obs_0123456789ab" },
  ]);
  expect(lifeLinksOf(null)).toEqual([]);
  // Only agents open an open question: no phone knows its kind.
  expect(lifeLinksOf("[Ask](life:question:12)")).toEqual([]);
  // Regression case answer-deep-link-no-ref: the app's own deep link is never read as a ref to resolve.
  expect(lifeRefsOf(`[Open it](${REQUEST_LINK}dec_0123456789ab)`)).toEqual([]);
  // An image's destination too: the phone opens it as a link.
  expect(lifeRefsOf("![a record](life:obs_0123456789ab)")).toEqual([
    "obs_0123456789ab",
  ]);
});

test("a deletion refuses a person, a project or an area: his directory has its own door", () => {
  expect(deletionRefusalOf("person:kit")).toContain("change_directory_entry");
  expect(deletionRefusalOf("project:cove")).toContain("change_directory_entry");
  expect(deletionRefusalOf("area:home")).toContain("change_directory_entry");
  expect(deletionRefusalOf("unit_0123456789ab")).toBeNull();
  expect(deletionRefusalOf("msg:whatsapp|m1")).toBeNull();
});

test("deepLinkOf derives kind from parseRef, accepts bare party refs, and refuses docs pages and malformed refs", () => {
  expect(deepLinkOf("dec_0123456789ab")).toBe(
    `${REQUEST_LINK}dec_0123456789ab`
  );
  expect(deepLinkOf("matter_0123456789ab")).toBe(
    "life://open?kind=matter&ref=matter_0123456789ab"
  );
  expect(deepLinkOf("person:test-ana")).toBe(
    "life://open?kind=person&ref=person%3Atest-ana"
  );
  expect(deepLinkOf("person:test-ana/now")).toBe(
    "life://open?kind=person&ref=person%3Atest-ana%2Fnow"
  );
  expect(deepLinkOf("obs_0123456789ab")).toBe(
    "life://open?kind=observation&ref=obs_0123456789ab"
  );
  expect(deepLinkOf("apt_0123456789ab")).toBe(
    "life://open?kind=appointment&ref=apt_0123456789ab"
  );
  expect(deepLinkOf("ep_0123456789ab")).toBe(
    "life://open?kind=episode&ref=ep_0123456789ab"
  );
  expect(deepLinkOf("ask/draft")).toBeNull();
  expect(deepLinkOf("question:12")).toBeNull();
  expect(deepLinkOf("msg:NOWHERE|x")).toBeNull();
  expect(deepLinkOf("")).toBeNull();
  expect(askDeepLinkOf("fix:signed-out/line")).toBe(
    `${REQUEST_LINK}fix%3Asigned-out%2Fline`
  );
  expect(askDeepLinkOf("dec_0123456789ab")).toBe(
    `${REQUEST_LINK}dec_0123456789ab`
  );
  expect(askDeepLinkOf("person:inf_kit")).toBe(
    `${REQUEST_LINK}person%3Ainf_kit`
  );
});

test("chat-ref-parses-as-chat: a chat ref is a chat, never a conversation, and a card's link to it is tagged chat", () => {
  expect(parseRef("chat:whatsapp|x")).toEqual({
    chat: "x",
    id: "chat:whatsapp|x",
    kind: "chat",
    source: "whatsapp",
  });
  // The chat key may hold anything after the first |.
  expect(parseRef("chat:line|!a|b:life.local")).toMatchObject({
    chat: "!a|b:life.local",
    kind: "chat",
  });
  const badChat = parseRef("chat:NOWHERE|x");
  expect("error" in badChat ? badChat.error : "").toContain("not a chat ref");
  expect(lifeLinksOf("[Ben](life:chat:whatsapp|x)")).toEqual([
    { kind: "chat", ref: "chat:whatsapp|x" },
  ]);
});

test("ref-kinds-are-the-servers: a ref of every kind and form, as the phone's `LifeRef` must read it", () => {
  const refs = [
    "dec_0123456789ab",
    "obs_0123456789ab",
    "matter_0123456789ab",
    "entry_0123456789ab",
    "ep_0123456789ab",
    "unit_0123456789ab",
    "apt_0123456789ab",
    "matter_0123456789ab/thread",
    "obs_0123456789ab/thread/before/2026-10-01",
    "person:test-ana/now",
    "person:test-ana/latest",
    "person:test-ana/latest/before/2026-12-05",
    "person:test-ana/reach",
    "person:test-ana/year/2024",
    "project:test-boat/now",
    "area:test-health/evidence",
    "msg:whatsapp|wa-1",
    "chat:whatsapp|155@s.whatsapp.net",
    "file:whatsapp:120@g.us/S1",
    "payments-days:2026-11-01/2026-11-30",
    "payment-slip:dec_0123456789ab",
    "ask/qr",
    "job-1:3@2026-10-14T10:06:00.000Z",
    "claude:w1",
    // Cards the grammar doesn't name: a fix's and a your move card's. The phone opens them as cards by their prefix.
    "fix:signed-out/whatsapp",
    "move:matter_0123456789ab/step-1",
  ];
  const parsed = refs.map((ref) => {
    const r = parseRef(ref);
    if ("error" in r) {
      throw new Error(r.error);
    }
    return {
      kind: r.kind,
      part: r.kind === "person" ? r.read.part : null,
      ref,
      thread: r.kind === "matter" && r.thread !== undefined,
    };
  });
  expect(parsed).toHaveLength(refs.length);
  expectWire("ref_kinds", parsed);
});

test("a thread entry ref is exactly threadEntryRefOf of a positive id", () => {
  expect(parseThreadEntryRef(threadEntryRefOf(42))).toBe(42);
  for (const ref of [
    "thread:0",
    "thread:01",
    "thread:",
    "thread:-1",
    "thread:1a",
  ]) {
    expect(parseThreadEntryRef(ref)).toBeUndefined();
  }
});

// Regression case recipient-shown-by-name: a draft's chat is shown by a name, never a bridge tag or an account id.
test("shownCardOf: a chat draft's recipient reads as a name or a grouped number; a mail's stays as written", () => {
  const card = (draft: { chat?: string; to: string }) =>
    shownCardOf({ context: null, draft, options: [] }).draft.to;
  expect(
    card({
      chat: "66812345678@s.whatsapp.net",
      to: "+66812345678 (WA) (66812345678@s.whatsapp.net)",
    })
  ).toBe("+66 81 234 5678");
  expect(
    card({ chat: "!stable:life.local", to: "Riverside Stables (WA)" })
  ).toBe("Riverside Stables");
  expect(card({ to: "ana@example.org" })).toBe("ana@example.org");
  // A local number has no country code to guess, and a real name keeps its own parentheses.
  expect(card({ chat: "!a:life.local", to: "0812345678" })).toBe("0812345678");
  expect(card({ chat: "!b:life.local", to: "Book club (line)" })).toBe(
    "Book club (line)"
  );
});
