// The helper commands a host keeps running, and how often it restarts them and runs the nightly: the Mac app and the
// Windows host both read them from `life app`, so each host keeps no list of its own.

/** How often a host runs the nightly's due work. */
export const NIGHTLY_EVERY_MINUTES = 30;
/** How long a host waits before starting a helper command that stopped. */
export const RESTART_AFTER_SECONDS = 5;

/**
 * The helper commands a host keeps running: the archive, the gateway and the watcher always, the desk when it is on, the
 * payments backend's watcher while payments are on, and voice's server on Windows when its ElevenLabs key is set (on the
 * Mac, voice runs under launchd).
 */
export const supervisedOf = (host: {
  desk: boolean;
  hasVoiceKey: boolean;
  payments: boolean;
  windows: boolean;
}) => [
  ["archive"],
  ["gateway"],
  ["watch"],
  ...(host.desk ? [["desk"]] : []),
  ...(host.payments ? [["payments", "watch"]] : []),
  ...(host.windows && host.hasVoiceKey ? [["voice", "run", "server"]] : []),
];
