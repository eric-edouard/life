// The helper commands a host keeps running, and how often it restarts them and runs the nightly: the Mac app and the
// Windows host both read them from `life app`, so each host keeps no list of its own.

/** How often a host runs the nightly's due work. */
export const NIGHTLY_EVERY_MINUTES = 30;
/** How long a host waits before starting a helper command that stopped. */
export const RESTART_AFTER_SECONDS = 5;

/**
 * The helper commands a host keeps running: the archive, the gateway and the watcher always, `chat-sync` on the Mac (no
 * chat.db, ChatStorage or homeserver on Windows), the desk when it is on, and voice's server on Windows when its
 * ElevenLabs key is set (on the Mac, voice runs under launchd).
 */
export const supervisedOf = (host: {
  desk: boolean;
  hasVoiceKey: boolean;
  windows: boolean;
}) => [
  ["archive"],
  ["gateway"],
  ["watch"],
  ...(host.windows ? [] : [["chat-sync"]]),
  ...(host.desk ? [["desk"]] : []),
  ...(host.windows && host.hasVoiceKey ? [["voice", "run", "server"]] : []),
];
