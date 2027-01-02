import { LIVE_VOICE_SAMPLE_RATE_HZ } from "../../../wire/live-voice";

/** Two soft falling notes: heard with the phone in a pocket, they say the conversation is closed. */
const NOTES_HZ = [523.25, 392];
const NOTE_MS = 160;
const PEAK = 0.09;

/** The sound that ends a conversation after a goodbye, as the stream carries sound: base64 of 16-bit mono PCM. */
export function closingSoundPcm(): string {
  const perNote = Math.floor((LIVE_VOICE_SAMPLE_RATE_HZ * NOTE_MS) / 1000);
  const pcm = Buffer.alloc(NOTES_HZ.length * perNote * 2);
  for (const [note, hz] of NOTES_HZ.entries()) {
    for (let i = 0; i < perNote; i += 1) {
      // Fades in and out to silence, so no note clicks.
      const fade = Math.sin((Math.PI * i) / (perNote - 1)) ** 2;
      const wave = Math.sin((2 * Math.PI * hz * i) / LIVE_VOICE_SAMPLE_RATE_HZ);
      pcm.writeInt16LE(
        Math.round(32_767 * PEAK * fade * wave),
        (note * perNote + i) * 2
      );
    }
  }
  return pcm.toString("base64");
}
