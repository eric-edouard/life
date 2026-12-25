import type { LifeCommand } from "../../core/life-processes";
import type { SpeechMode } from "../platform/computer-facts";
import { hostPlatformFor } from "../platform/host-platform";
// The helper commands a host keeps running, and how often it restarts them and runs the nightly: the Mac app and the
// Windows host both read them from `life app`, so each host keeps no list of its own.

/** How often a host runs the nightly's due work. */
export const NIGHTLY_EVERY_MINUTES = 30;
/** How long a host waits before starting a helper command that stopped. */
export const RESTART_AFTER_SECONDS = 5;
/** The gateway helper command the host restarts when connector settings change. */
export const GATEWAY_COMMAND: LifeCommand = ["gateway"];
/** The periodic nightly helper command the host ticks every `NIGHTLY_EVERY_MINUTES`. */
export const NIGHTLY_COMMAND: LifeCommand = ["memory", "nightly"];

/**
 * The helper commands a host keeps running: the archive, the gateway and the watcher always, `chat-sync` on the Mac and,
 * once messaging is set up, on Windows beside the bridges' runner (on the Mac, launchd's job), the agent service when it is on, and voice's server on Windows when
 * an archive exists or cloud transcription is authorized and configured, with the speech service once what `speechMode`
 * needs is installed (on the Mac, voice runs under launchd).
 */
export const supervisedOf = (host: {
  agentService: boolean;
  /** Calls are listened to, or some heard before still have to go (`wantsCallSound`). */
  callSound?: boolean;
  canRunEmbedder?: boolean;
  canRunVoiceServer: boolean;
  /** Messaging is set up here: its homeserver has a config. */
  hasHomeserver?: boolean;
  speechMode?: SpeechMode;
  windows: boolean;
}) => hostPlatformFor(host.windows).supervised(host);
