/** A voice gets only the answer. Reject a chunk to stop its call. */
export type VoiceBackend = (
  words: string,
  signal: AbortSignal,
  sound: (pcm: string) => boolean
) => Promise<void>;

const voices = new Map<
  string,
  { speak: VoiceBackend; available: () => boolean }
>();

export function registerVoice(
  id: string,
  speak: VoiceBackend,
  available: () => boolean
) {
  if (voices.has(id)) throw new Error("voice already registered");
  voices.set(id, { speak, available });
  return () => {
    voices.delete(id);
  };
}

export function soleVoice() {
  const current = [...voices.values()].filter((v) => v.available());
  return current.length === 1 ? current[0]?.speak : undefined;
}
