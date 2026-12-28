// What he keeps of what the pendant hears, read from the voice server, which holds it.
import { z } from "zod";

import { RecordingChoice } from "../core/settings";
import { call } from "./voice-server-call";

/** `choice` null: he never chose, and everything is kept. The other: what this computer lacks to keep only his conversations. */
export const RecordingChoiceNow = z.object({
  choice: RecordingChoice.nullable(),
  myConversationsNeeds: z.enum(["nothing", "local_speech", "owner_voice"]),
});

export const readRecordingChoice = async () =>
  RecordingChoiceNow.parse(await call("/recording-choice", { timeoutS: 10 }));

/** The same, `undefined` while the voice server doesn't answer: the screen says so. */
export async function readRecordingChoiceIfAnswered() {
  try {
    return await readRecordingChoice();
  } catch {
    return undefined;
  }
}
