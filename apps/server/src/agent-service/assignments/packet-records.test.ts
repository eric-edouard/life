import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../core/jsonl";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { visibleCardsOf } from "./packet-records";

const AT = "2026-10-14T10:00:00.000Z";

const cardOf = (
  overrides: Partial<SubmittedRequestForOwner>
): SubmittedRequestForOwner => ({
  agent: "agent-a",
  asker: "agent-a",
  at: AT,
  context: "",
  deadline: "2026-10-15T10:00:00.000Z",
  id: "dec_000000000001",
  kind: "asked",
  links: [],
  onSilence: null,
  options: [{ id: "send", label: "Send", outgoing: true }],
  question: "Send reply?",
  schemaVersion: OWNER_REQUESTS_VERSION,
  state: "open",
  title: "Send reply?",
  ...overrides,
});

const deleteMsg = (ref: string) =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: AT,
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [ref],
      said: "delete it",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
});

test("answered reply card whose target message was deleted leaves visibleCardsOf", () => {
  deleteMsg("msg:whatsapp|m-target");
  const card = cardOf({
    answer: {
      at: AT,
      id: "dec_000000000001",
      kind: "answered",
      options: ["send"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      via: "ask",
    },
    draft: {
      channel: "whatsapp",
      chat: "123@s.whatsapp.net",
      onMessage: "m-target",
      text: "Sure",
      to: "Ana",
    },
    state: "answered",
  });
  expect(visibleCardsOf([card])).toEqual([]);
});

test("reply card whose replacesMessage was deleted leaves visibleCardsOf", () => {
  deleteMsg("msg:whatsapp|m-old");
  const card = cardOf({
    draft: {
      channel: "whatsapp",
      chat: "123@s.whatsapp.net",
      replacesMessage: "m-old",
      text: "Updated",
      to: "Ana",
    },
  });
  expect(visibleCardsOf([card])).toEqual([]);
});

test("owner-composed card whose target or replaced message was deleted stays in visibleCardsOf", () => {
  deleteMsg("msg:whatsapp|m-target");
  deleteMsg("msg:whatsapp|m-old");
  const card = cardOf({
    draft: {
      channel: "whatsapp",
      chat: "123@s.whatsapp.net",
      onMessage: "m-target",
      replacesMessage: "m-old",
      text: "My own words",
      to: "Ana",
    },
    origin: "typed",
  });
  expect(visibleCardsOf([card])).toEqual([card]);
});
