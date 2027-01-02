import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import { clock, DAY, SECOND } from "../../core/clock";
import { releasePath, takeOwned } from "../../core/lock";
import { redact } from "../../core/redact";
import { readSettings, setSettings } from "../../core/settings";
import { StoredDraft } from "../../memory/asks/draft";
import { deleteFromMemory } from "../../memory/delete-from-memory";
import * as book from "../../memory/matters/matters";
import * as ownerRequestModel from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionCheckOf } from "../../memory/needs-owner/submitted-request-summary";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import * as identity from "../../memory/people/network-identity";
import { shownCardOf } from "../../memory/refs/refs";
import { LOCK } from "../../memory/store/memory-lock";
import { hasReader, sourceOf } from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// A stored card's chat lines through each connector read that shows one, from the door's token to the message's store.

const MATTER = "matter_aaaaaaaaaaaa";
const CHAT = "!ana:life.local";
const WORDS = "Le code de la porte est 4821, à demain";
const OTHER = "The Wi-Fi password is tulip42";

const Draft = z.object({
  quoted: z.object({ text: z.string() }),
  recent: z.array(z.object({ text: z.string() })),
});
const Answer = z.object({
  result: z.object({ content: z.tuple([z.object({ text: z.string() })]) }),
});
/** The one card's draft, wherever the read holds it. */
function draftIn(value: unknown): z.infer<typeof Draft> | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const draft = Draft.safeParse(Reflect.get(value, "draft"));
  if (draft.success) {
    return draft.data;
  }
  for (const inner of Object.values(value)) {
    const found = draftIn(inner);
    if (found) {
      return found;
    }
  }
  return undefined;
}

test("own-chat-words: every read that shows a card gives his phone and Mac app the chat's own words, and any other client on his token the stored ones", async () => {
  const now = new Date(clock().getTime() - 60 * SECOND);
  const eventOf = (id: string, text: string): SourceEvent => ({
    at: now.toISOString(),
    chat: CHAT,
    chatName: "Test Ana",
    fromMe: false,
    id,
    sender: "Test Ana",
    source: "line",
    text,
  });
  const events = [eventOf("line:1", WORDS), eventOf("line:2", OTHER)];
  const line = sourceOf("line");
  if (!hasReader(line)) {
    throw new Error("missing reader");
  }
  const old = {
    messageAt: line.messageAt,
    missing: line.missing,
    read: line.read,
  };
  const settings = readSettings().sources;
  Object.assign(line, {
    messageAt: (id: string) =>
      events.some((e) => e.id === id)
        ? { first: now.toISOString(), last: now.toISOString() }
        : undefined,
    missing: () => undefined,
    read: () => events,
  });
  setSettings({ sources: ["line"] });
  rmSync(OWNER_REQUESTS, { force: true });
  const sender = {
    kind: "person",
    name: "Test Ana",
    ref: "person:test-ana",
  } as const;
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      context: "A made-up reply.",
      deadline: new Date(now.getTime() + DAY).toISOString(),
      draft: {
        channel: "line",
        onMessage: "line:1",
        styleDigest: "none",
        text: "Merci",
        to: "Test Ana",
      },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Reply?",
      title: "Reply to Ana",
    },
    now,
    (draft) =>
      Promise.resolve(
        StoredDraft.parse({
          ...draft,
          chat: CHAT,
          files: undefined,
          quoted: { sender: "Test Ana", text: redact(WORDS) },
          recent: events.map((e) => ({
            at: e.at,
            id: e.id,
            sender,
            text: redact(e.text),
          })),
        })
      )
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, now);
  const asked = agentQuestionsNow().find((q) => q.id === id);
  if (!asked) {
    throw new Error("missing card");
  }
  const matter: book.MatterView = {
    areas: [],
    hasOwnOpenStep: false,
    id: MATTER,
    important: false,
    lifecycle: "open",
    name: "See Ana",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving",
    steps: [],
    waitingOn: [],
    with: [],
  };
  const spies = [
    spyOn(ownerRequestModel, "ownerRequestsAndKeyNow").mockImplementation(() =>
      Promise.resolve({
        generation: 0,
        key: "one card",
        requestsForOwner: ownerRequestModel
          .openRequestsForOwnerOf(
            [
              {
                ...shownCardOf(agentQuestionCheckOf(asked, { statuses: {} })),
                confirm: [],
                matter: null,
              },
            ],
            "0".repeat(64)
          )
          .map((c) => ({
            ...c,
            ridesOn: { ...c.ridesOn, matterIds: [MATTER] },
          })),
      })
    ),
    spyOn(identity, "withNetworkIdentities").mockImplementation((cards) =>
      Promise.resolve(cards)
    ),
    spyOn(book, "readMatterBook").mockResolvedValue([matter]),
    spyOn(book, "readThreadBook").mockResolvedValue({
      book: [matter],
      records: {
        episodeOf: new Map(),
        episodes: [],
        isMailer: () => false,
        ledger: [],
        observations: [],
        refOf: (ref: string) => ref,
        retired: new Map(),
        todoItems: [],
      },
    }),
  ];
  const reads = [
    ["read_pending_owner_requests", {}],
    ["read_life_conversation", {}],
    ["read_matter", { id: MATTER }],
    ["fetch", { id }],
  ] as const;
  const read = async (
    claims: Record<string, unknown>,
    name: string,
    arguments_: object
  ) =>
    Answer.parse(
      (
        await rpc(await token({ agent: undefined, ...claims }), "tools/call", {
          arguments: arguments_,
          name,
        })
      ).json
    ).result.content[0].text;
  const wordsOf = async (
    claims: Record<string, unknown>,
    [name, arguments_]: (typeof reads)[number]
  ) => {
    const text = await read(claims, name, arguments_);
    const draft = draftIn(JSON.parse(text));
    return [
      name,
      draft?.quoted.text,
      ...(draft?.recent ?? []).map((m) => m.text),
    ];
  };
  const owner = takeOwned(LOCK, "own-chat-words-test");
  if (typeof owner !== "string" || owner === "") {
    throw new Error("missing test lock");
  }
  try {
    for (const one of reads) {
      for (const app of [{ phone: true }, { macApp: true }]) {
        expect(await wordsOf(app, one)).toEqual([one[0], WORDS, WORDS, OTHER]);
      }
      const others = await wordsOf({}, one);
      expect(others).toEqual([
        one[0],
        redact(WORDS),
        redact(WORDS),
        redact(OTHER),
      ]);
      expect(others.join(" ")).not.toMatch(/4821|tulip42/);
      expect(await read({ agent: "Orbit" }, one[0], one[1])).not.toMatch(
        /4821|tulip42/
      );
    }
    // An app holding the page reads it again once the words it shows changed.
    const Versioned = z.object({
      unchanged: z.boolean().optional(),
      version: z.string(),
    });
    const held = new Map<string, string>();
    for (const [name] of reads.slice(0, 2)) {
      const { version } = Versioned.parse(
        JSON.parse(await read({ phone: true }, name, {}))
      );
      const again = await read({ phone: true }, name, { ifNot: version });
      expect(Versioned.parse(JSON.parse(again)).unchanged).toBe(true);
      held.set(name, version);
    }
    const noAddOns = { addOnShownDerivedOf: () => Promise.resolve([]) };
    const request = { refs: ["msg:line|line:2"], said: "Delete this message" };
    const preview = await deleteFromMemory(request, noAddOns);
    if (!("confirm" in preview)) {
      throw new Error("expected deletion preview");
    }
    await deleteFromMemory({ ...request, confirm: preview.confirm }, noAddOns);
    for (const one of reads) {
      expect((await wordsOf({ phone: true }, one)).join(" ")).not.toContain(
        "tulip42"
      );
    }
    for (const [name, version] of held) {
      const after = await read({ phone: true }, name, { ifNot: version });
      expect(Versioned.parse(JSON.parse(after)).unchanged).toBeUndefined();
    }
  } finally {
    releasePath(LOCK, owner);
    for (const s of spies) {
      s.mockRestore();
    }
    Object.assign(line, old);
    setSettings({ sources: settings });
    rmSync(OWNER_REQUESTS, { force: true });
  }
});
