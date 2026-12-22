// The words of setup's "Teach Life your voice" step, once for Life.app and Windows' setup page (`SETUP_CATALOG`): the
// owner approves each. `{computer}` is `PC` or `Mac`, `{line}` what the notice carries (`readOwnerVoiceStep`).

/** Why a turn can't teach Life a voice, as the voice server says it (`OWNER_VOICE_REFUSAL_REASONS`). */
export const OWNER_VOICE_REASONS = [
  "too_short",
  "overlap",
  "media",
  "someone_else",
  "quiet",
  "no_audio",
  "answered",
  "model_unavailable",
  "identity_unavailable",
] as const;

/** What setup's voice step can say instead of plainly listening: a turn's reason, or why nothing can be heard. */
export type OwnerVoiceNoticeId =
  | (typeof OWNER_VOICE_REASONS)[number]
  | "down"
  | "downloading"
  | "failed"
  | "not_set_up"
  | "nothing"
  | "off"
  | "unread";

interface Notice {
  /** The cream answer, on a notice that opens voice setup. */
  button?: string;
  /** Whether Life still listens for the sentence: then it shows again, with "Listening again…". */
  isListening: boolean;
  lead: string;
  title: string;
}

const NOTICES: Record<OwnerVoiceNoticeId, Notice> = {
  answered: {
    isListening: true,
    lead: "Read the sentence again.",
    title: "You already answered for that one",
  },
  down: {
    isListening: false,
    lead: "Life starts it by itself. If it takes more than a few minutes, quit Life and open it again.",
    title: "Voice isn’t running yet",
  },
  downloading: {
    isListening: false,
    lead: "{line}",
    title: "Getting ready to recognize you",
  },
  failed: {
    button: "Set up voice",
    isListening: false,
    lead: "{line} Open voice setup to try again.",
    title: "Life can’t recognize voices yet",
  },
  identity_unavailable: {
    isListening: true,
    lead: "Wait a minute, then read the sentence again.",
    title: "Life couldn’t check that one",
  },
  media: {
    isListening: true,
    lead: "Turn off the TV or the music, then read the sentence again.",
    title: "Something else was playing",
  },
  model_unavailable: {
    isListening: true,
    lead: "Wait a minute, then read the sentence again.",
    title: "Life couldn’t check that one",
  },
  no_audio: {
    isListening: true,
    lead: "Read the sentence again.",
    title: "That recording can’t be played",
  },
  not_set_up: {
    button: "Set up voice",
    isListening: false,
    lead: "Choose how Life transcribes your pendant, then teach it your voice.",
    title: "Set up voice transcription first",
  },
  nothing: {
    isListening: true,
    lead: "Check that your pendant is on, not paused, and connected to your phone, then read the sentence again.",
    title: "Nothing has arrived yet",
  },
  off: {
    isListening: false,
    lead: "Turn on Speaker recognition in Life’s settings on your phone.",
    title: "Speaker recognition is off",
  },
  overlap: {
    isListening: true,
    lead: "Read the sentence again when nobody else is talking.",
    title: "Someone else was talking",
  },
  quiet: {
    isListening: true,
    lead: "If you paused your pendant, resume it. Then read the sentence again.",
    title: "Life wasn’t listening then",
  },
  someone_else: {
    isListening: true,
    lead: "Read the sentence again, on your own.",
    title: "That sounded like someone else",
  },
  too_short: {
    isListening: true,
    lead: "Read the whole sentence, without a pause.",
    title: "That one was too short",
  },
  unread: {
    isListening: true,
    lead: "Trying again.",
    title: "Life couldn’t check",
  },
};

export const TEACH_VOICE_WORDS = {
  confirm: {
    heard: "Heard just now by your pendant",
    lead: "Play it, then tell Life.",
    no: "Not me",
    play: "Play",
    title: "Is this you?",
    yes: "That’s me",
  },
  known: {
    answer: "Done",
    label: "Your voice",
    lead: "Say “Hey Life” to your pendant and ask anything.",
    title: "Life knows your voice",
    value: "Saved on this {computer}",
  },
  listen: {
    again: "Listening again…",
    hint: "Read this aloud, near your pendant, on your own",
    lead: "So “Hey Life” answers you and nobody else.",
    /** After `wait`, only while every recording is transcribed on this computer. */
    privacy: "Your voice stays on it.",
    skip: "Skip for now",
    title: "Teach Life your voice",
    wait: "It can take a minute to reach this {computer}.",
    waiting: "Listening for it…",
  },
  notices: NOTICES,
  notSaved: "Life couldn’t save that. Try again.",
  sentence:
    "Today I’m teaching Life my voice, so it knows when I’m the one asking. It can ignore the radio, the neighbours and everyone else in the room.",
};
