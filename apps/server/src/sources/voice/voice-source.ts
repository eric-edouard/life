import { HOUR } from "../../core/clock";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import type { Descriptor } from "../shared/contract";

// The Pendant: expected to hear him between 08:00 and 01:00 only (`waking`, integration-health.ts).
export const voiceSource: Descriptor = {
  capturesOnItsOwn: true,
  integration: {
    privacy:
      "What the pendant hears goes to this computer through your phone. Speech is turned into text here, or sent to Microsoft Azure via OpenRouter with zero retention requested if you turn on cloud transcription, then the text goes to the AI you chose.",
    requirements: [
      { kind: "device", what: "phone" },
      { kind: "device", what: "pendant" },
    ],
    value: {
      answer: "Sam said he'd send the quote by Friday.",
      ask: "What did Sam and I agree on yesterday?",
    },
  },
  kind: "voice",
  label: "Recordings",
  onMap: {
    about: "Calls, voice notes, and recordings turned into text.",
    group: 2,
    icon: "waveform",
    noun: "conversation",
    order: 1,
  },
  activity: { name: "your recordings" },
  missing: voiceServerMissing,
  name: "voice",
  silentAfter: 6 * HOUR,
};
