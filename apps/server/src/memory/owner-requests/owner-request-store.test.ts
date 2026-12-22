import { beforeEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { z } from "zod";

import { HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { openMemoryStore } from "../index/memory-store";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import {
  readRequestClosureEvents,
  readUnsettledRequestIds,
} from "./owner-request-store";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "./submitted-request-events";
import { CARD_FOLD } from "./submitted-request-state";
import { readOpenSubmittedRequests } from "./submitted-requests";

// The owner request index stores the one card fold's result and joins a chat's cards by its canonical key at read.

/** A scan of every card row, no index: the plan without `(channel, chat)`. */
const WHOLE_TABLE_SCAN = /\bSCAN owner_request_cards\b(?! USING)/;
const NOW = new Date("2026-11-18T09:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

const ask = (n: number) => ({
  context: `Quote ${n} came in.`,
  deadline: at(48 * HOUR),
  links: [],
  onSilence: "wait",
  options: [
    { id: "yes", label: "Yes" },
    { id: "wait", label: "Wait" },
  ],
  question: `Book job ${n}?`,
  title: `Job ${n}`,
});

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("inbox-settled-one-definition: a failed send's card settles in the index as the fold settles it", async () => {
  const { id } = await submitOwnerRequest("planner", ask(1), NOW);
  const line = {
    id,
    schemaVersion: OWNER_REQUESTS_VERSION as typeof OWNER_REQUESTS_VERSION,
  };
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      ...line,
      at: at(MIN),
      kind: "answered",
      options: ["yes"],
      via: "connector",
    },
    {
      ...line,
      at: at(2 * MIN),
      error: "the network refused it",
      kind: "send-failed",
    },
  ]);
  // The old SQL rule read `outcome`, which a failed send never stores: the card stayed unsettled for good.
  expect(readUnsettledRequestIds(CARD_FOLD)).toEqual([]);
  expect(readOpenSubmittedRequests(NOW).map((d) => d.id)).toEqual([]);
});

test("request-closure-lid-and-phone-jid-same-chat: a chat's cards join by the canonical key, even one learned later", () => {
  const draft = (chat: string) => ({ channel: "whatsapp", chat });
  const lines = [
    { chat: "111@lid", id: "dec_000000000001" },
    { chat: "66800000000@s.whatsapp.net", id: "dec_000000000002" },
  ].map(({ id, chat }) => ({
    asker: "planner",
    at: at(0),
    deadline: at(HOUR),
    draft: draft(chat),
    id,
    kind: "asked",
    schemaVersion: OWNER_REQUESTS_VERSION,
  }));
  // Raw rows: the index keeps structure only, so this test writes no full `Asked`.
  writeFileSync(
    OWNER_REQUESTS,
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`
  );
  const mapped = new Map<string, string>();
  const fold = {
    ...CARD_FOLD,
    cardOf: () => ({ acts: [], isSettled: false }),
    chatKeyOf: (channel: string, chat: string) =>
      `${channel} ${mapped.get(chat) ?? chat}`,
    schema: z.object({}).loose() as unknown as typeof CARD_FOLD.schema,
  };
  expect(
    readRequestClosureEvents(["dec_000000000001"], fold).orderedIds
  ).toEqual(["dec_000000000001"]);
  // The mapping learned after both cards were indexed: the same index joins them now.
  mapped.set("111@lid", "66800000000@s.whatsapp.net");
  expect(
    readRequestClosureEvents(["dec_000000000001"], fold).orderedIds
  ).toEqual(["dec_000000000001", "dec_000000000002"]);
});

test("request-closure-uses-channel-chat-index: the same-chat read seeks the (channel, chat) index", () => {
  const { db } = openMemoryStore();
  const plan = db
    .query<{ detail: string }, [string]>(
      "explain query plan select distinct chat from owner_request_cards where channel = ?"
    )
    .all("whatsapp")
    .map((r) => r.detail)
    .join(" ");
  db.close();
  expect(plan).toContain("idx_owner_request_cards_chat");
  expect(plan).not.toMatch(WHOLE_TABLE_SCAN);
});
