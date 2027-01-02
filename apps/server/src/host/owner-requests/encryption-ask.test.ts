import { expect, test } from "bun:test";

import { z } from "zod";

import { realTime } from "../../core/clock";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { APP_ACTS } from "../open-requests/card-for-app";
import { offerEncryption } from "./encryption-ask";

const Reply = z.object({
  result: z.object({ content: z.tuple([z.object({ text: z.string() })]) }),
});
const Read = z.object({
  requestsForOwner: z
    .array(
      z.object({
        cardVersion: z.string(),
        context: z.string(),
        options: z.array(
          z.object({ id: z.string(), role: z.string().optional() })
        ),
      })
    )
    .optional(),
  unchanged: z.literal(true).optional(),
  version: z.string(),
});
const Whole = z.object({ requestsForOwner: z.array(z.unknown()) });
/** The open requests as his phone's app reads them, naming `carriesOut`. */
const readAsPhone = async (carriesOut?: unknown, ifNot?: string) => {
  const reply = await rpc(
    await token({ agent: undefined, client_id: "phone", phone: true }),
    "tools/call",
    {
      _meta: { "life/carriesOut": carriesOut },
      arguments: { ifNot },
      name: "read_pending_owner_requests",
    }
  );
  const [{ text }] = Reply.parse(reply.json).result.content;
  const read = Read.parse(JSON.parse(text));
  return { ...read, card: read.requestsForOwner?.[0], text };
};

test("a Mac encrypted from its first launch is asked once to stop its password window, only with a phone", async () => {
  const on = () => ({ state: "on", asksAtRestart: true });
  const room = () => Promise.reject(new Error("nothing is copied"));
  const cards = () =>
    [...readAll().values()].filter((card) =>
      card.options.some((o) => o.label === "Stop asking")
    );
  await offerEncryption(on, room, () => false);
  expect(cards()).toHaveLength(0);
  await offerEncryption(on, room, () => true);
  await offerEncryption(on, room, () => true);
  expect(cards()).toHaveLength(1);
  await offerEncryption(() => ({ state: "on" }));
  expect(cards()[0]?.withdrawn).toBeDefined();
});

test("the one offer opens settings only, and encryption settles it", async () => {
  const off = () => ({ state: "off", canEncrypt: true });
  const room = () => Promise.resolve(true);
  const noRoom = () => Promise.resolve(false);
  const cards = () =>
    [...readAll().values()].filter((card) =>
      card.options.some((o) => o.label === "Encrypt")
    );
  await offerEncryption(() => ({ state: "off" }));
  expect(cards()).toHaveLength(0);
  await offerEncryption(off, noRoom);
  expect(cards()).toHaveLength(0);
  await offerEncryption(off, room);
  await offerEncryption(off, room);
  expect(cards()).toHaveLength(1);
  const id = cards()[0]?.id;
  if (id === undefined) throw new Error("Missing offer");
  await expect(answerSubmittedRequest(id, ["open_encryption"])).rejects.toThrow(
    "newest Life app"
  );
  expect(cards()[0]?.answer).toBeUndefined();

  // An app older than the button: no Encrypt, the way to update, and Not now as a button of its own.
  const old = await readAsPhone();
  expect(old.card?.options).toEqual([{ id: "decline" }]);
  expect(old.card?.context).toStartWith("Update Life on this phone first.");
  expect((await readAsPhone("open_encryption")).version).toBe(old.version);
  expect((await readAsPhone(undefined, old.version)).unchanged).toBe(true);
  // Updated, it gets the whole card, never "unchanged", under the same card version.
  const updated = await readAsPhone(APP_ACTS, old.version);
  expect(updated.card?.options).toEqual([
    { id: "open_encryption" },
    { id: "decline" },
  ]);
  expect(updated.card?.cardVersion).toBe(old.card?.cardVersion);
  const { requestsForOwner } = Whole.parse(JSON.parse(updated.text));
  expectWire(
    "read_pending_owner_requests_encryption",
    { requestsForOwner },
    true
  );

  await offerEncryption(() => ({ state: "on" }));
  expect(cards()[0]?.withdrawn).toBeDefined();
  await offerEncryption(off, room);
  expect(cards()).toHaveLength(1);
});

test("an agent cannot make the offer", async () => {
  await expect(
    submitOwnerRequest("worker", {
      ask: "Open settings",
      title: "Open settings",
      question: "Open settings?",
      context: "Check the computer.",
      deadline: new Date(realTime() + 3600_000).toISOString(),
      onSilence: null,
      options: [
        { id: "open_encryption", label: "Encrypt" },
        { id: "decline", icon: "no", label: "Not now" },
      ],
      recommended: "open_encryption",
      push: "now",
    })
  ).rejects.toThrow("Only Life can offer Encryption");
});
