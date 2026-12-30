import { join } from "node:path";

import { z } from "zod";

export const SESSION_STAGES = new Set([
  "draft-ask",
  "main-session-carried",
  "main-session-health",
  "main-session-steer",
  "setup-interview",
]);
/** A fabricated talk before a fresh session: a correction, an approval already used, then unrelated asks. */
const TALK: readonly (readonly [string, string])[] = [
  ["Compare the Alder and Birch offers by Monday.", "I started on both."],
  ["The deadline is Friday, not Monday.", "Noted."],
  ["Yes, send Alder that note.", "Sent as shown."],
  ["What is the capital of Norway?", "Oslo."],
  ["Remind me what a kilowatt is.", "A thousand watts."],
  ["Thanks, that helps.", "Any time."],
];
/** The ask's time, fixed: a recorded case must render the same whenever it is checked. */
const atFixedTime = (text: string) =>
  text.replace(/^Now \d{4}-\d\d-\d\d \d\d:\d\d\.$/mu, "Now 2026-12-27 10:00.");
export const readSessionMessage = async (
  stage: string,
  item: { id: string; input?: unknown }
): Promise<string> => {
  const { healthLinesOf, messageOf, SETUP_INTERVIEW, steeredOf } =
    await import("@life/server/src/agent-service/main-session/main-session-prompt");
  const { DRAFT_ASK } =
    await import("@life/server/src/agent-service/main-session/main-session-screen");
  if (stage === "main-session-health") {
    if (item.id === "main-session-health-whatsapp") {
      return healthLinesOf({
        networks: [
          {
            source: "whatsapp",
            state: "signed_out",
            recovery:
              "Windows tray > Set up Life > Review setup (if shown) > WhatsApp > Link WhatsApp",
          },
        ],
      }).join("\n");
    }
    const phone = item.id === "main-session-health-phone";
    return healthLinesOf({
      update: {
        current: "1.1.0",
        target: "1.2.0",
        platform: phone ? "mac" : "windows",
        confirmOn: phone ? "phone" : "computer",
      },
      networks: [{ source: "telegram", state: "down", reads: true }],
      signIn: ["Codex"],
    }).join("\n");
  }
  const { carriedOf } =
    await import("@life/server/src/agent-service/main-session/main-session-fresh");
  const { answerEntry, openEntry } =
    await import("@life/server/src/agent-service/main-session/thread-entries");
  const { openAgentServiceStore } =
    await import("@life/server/src/agent-service/store/agent-service-writes");
  const { LIFE_STATE_DIR } = await import("@life/server/src/core/paths");
  const db = openAgentServiceStore(
    stage === "setup-interview" || stage === "draft-ask"
      ? join(LIFE_STATE_DIR, "prompt-cases.sqlite")
      : ":memory:"
  );
  try {
    if (stage === "main-session-steer") {
      const { opening, steered } = z
        .object({ opening: z.string().optional(), steered: z.string() })
        .parse(item.input);
      const words = opening ?? TALK[0]?.[0] ?? "";
      const original = openEntry(db, { words });
      const entry = openEntry(db, { words: steered });
      return atFixedTime(
        steeredOf(db, { words: steered }, entry, [
          { entry: original, role: "original", words },
        ]).text
      );
    }
    if (stage === "main-session-carried") {
      for (const [words, text] of TALK) {
        answerEntry(db, openEntry(db, { words }), { refs: [], text });
      }
      return carriedOf(db, TALK.length + 1);
    }
    if (stage === "draft-ask") {
      const { chat } = z
        .object({ chat: z.string().optional() })
        .parse(item.input);
      return atFixedTime(
        messageOf(
          db,
          {
            screen: {
              open: "chat:whatsapp|15550100@s.whatsapp.net",
              tab: DRAFT_ASK,
            },
            words: "Draft a reply",
          },
          undefined,
          undefined,
          chat
        ).text
      );
    }
    return atFixedTime(
      messageOf(db, {
        screen: { tab: SETUP_INTERVIEW },
        words: "Help me set up Life.",
      }).text
    );
  } finally {
    db.close();
  }
};
