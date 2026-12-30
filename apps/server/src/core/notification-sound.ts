import { z } from "zod";

// A chosen notification sound as Life stores it (glossary); its files are `notification-sounds.ts`.

/** The phone's own sound, whatever the app or the kind has. */
export const DEFAULT_SOUND = "default";
export const SOUND_ID = /^snd_[0-9a-f]{16}$/;

/** An id, or `default`. */
export const NotificationSound = z.union([
  z.literal(DEFAULT_SOUND),
  z.string().regex(SOUND_ID),
]);
export type NotificationSound = z.infer<typeof NotificationSound>;

/** A sound as he or an agent gives it, before `keepSound` makes it one Life stores. */
export const SoundInput = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .describe(
    "The sound it plays: a name or id from `sounds` in `read_settings` (`phone.notificationSounds`), `default` (the phone's own), or, from an agent on Life's computer, the absolute path of any audio file under 30 seconds, found or made, which Life keeps under the file's name"
  );

const sound = NotificationSound.optional();
/** What each kind of notification plays (`phone.notificationSounds`): `draftReady` falls back to `request`, `failure` to `answer`. */
export const KindSounds = z.strictObject({
  answer: sound,
  calendar: sound,
  draftReady: sound,
  exactAlert: sound,
  failure: sound,
  message: sound,
  reminder: sound,
  request: sound,
  voiceWaiting: sound,
});
