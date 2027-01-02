import { expect, test } from "bun:test";

import { realTime } from "../../core/clock";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { offerEncryption } from "./encryption-ask";

test("the one offer opens settings only, and encryption settles it", async () => {
  const off = () => ({ state: "off", canEncrypt: true });
  const room = () => Promise.resolve(true);
  const noRoom = () => Promise.resolve(false);
  const cards = () =>
    [...readAll().values()].filter((card) =>
      card.options.some((o) => o.id === "open_encryption")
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
