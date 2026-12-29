import { join } from "node:path";

import thread from "../../fixtures/e2e/at1_thread.json" with { type: "json" };

const refOf = (n: number) => `dec_${String(n).padStart(12, "0")}`;
const atOf = (index: number) =>
  new Date(
    Date.parse("2026-11-18T09:50:00Z") - (500 - index) * 720_000
  ).toISOString();

// Repeat two made-up requests from the answer flow, with distinct identities and linked follow-ups.
const card = (i: number, at: string) => {
  const pos = i % 25;
  const draft =
    (pos >= 10 && pos <= 12) || i % 5 === 0 || (i >= 282 && i % 2 === 0);
  const template = thread.items[draft ? 1 : 0];
  if (!template) {
    throw new Error("Missing sample request");
  }
  const ref = refOf(i + 1);
  const open = i >= 282 || (pos === 12 && i >= 225);
  return {
    ...template,
    at,
    isOpen: open,
    ref,
    state: open ? "needs_you" : "settled",
    requestForOwner: {
      ...template.requestForOwner,
      answer: open
        ? undefined
        : { at, note: null, options: [draft ? "send" : "confirm"] },
      at,
      cardVersion: String(i + 1).padStart(16, "0"),
      isWaitingOnOwner: open,
      pushId: `push-${ref}`,
      ref,
      remainderOf: pos === 11 || pos === 12 ? refOf(i) : undefined,
      replacedBy: pos < 4 ? refOf(i + 2) : undefined,
    },
  };
};

const summary = (i: number) => `### House project ${i}

- **Monday** Check the revised estimate with Morgan and file the receipts.
- **Tuesday** Pick up the replacement tiles before the shop closes.
- **Friday** Meet Lena at the station and collect the photos.

> Keep the afternoon open until the delivery time is confirmed.`;

const turn = (i: number, at: string) => {
  const refs = i >= 184 && i % 2 === 0 ? [refOf(283 + i - 184)] : [];
  let answer = i >= 155 && i <= 196 ? `Earlier history milestone ${i}. ` : "";
  answer +=
    i % 3 === 0 || i === 194
      ? Array.from({ length: i === 194 ? 24 : 2 }, (_, n) =>
          summary(i + n)
        ).join("\n\n")
      : "Morgan confirmed the delivery for Thursday morning.";
  if (refs.length > 0) {
    answer += `\n\n\`\`\`life:items\n${JSON.stringify(refs)}\n\`\`\``;
  }
  return {
    answer,
    answeredAt: at,
    at,
    error: null,
    files: [],
    follows: null,
    handed: [],
    id: 1000 + i,
    kind: "entry",
    reactions: [],
    refs,
    timeZone: "UTC",
    words: `What changed on project ${i}?`,
  };
};

export async function writeHeavyChat(dir: string) {
  const items = Array.from({ length: 100 }, (_, i) => [
    card(i * 3, atOf(i * 5)),
    turn(i * 2, atOf(i * 5 + 1)),
    card(i * 3 + 1, atOf(i * 5 + 2)),
    turn(i * 2 + 1, atOf(i * 5 + 3)),
    card(i * 3 + 2, atOf(i * 5 + 4)),
  ]).flat();
  await Bun.write(
    join(dir, "chat.json"),
    JSON.stringify({
      deleted: [],
      earlier: null,
      items,
      version: "heavy-chat-1",
    })
  );
  await Bun.write(
    join(dir, "scenario.json"),
    JSON.stringify({
      answers: [],
      items: [],
      name: "Heavy chat",
      origins: { a: "ABC234" },
      pace: 0.04,
      steps: [{ reads: { read_life_conversation: "chat.json" } }],
      text: [...[1, 2, 3, 4].map(summary), "Quarterly summary complete."].join(
        "\n\n"
      ),
    })
  );
}
