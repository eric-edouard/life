import { join } from "node:path";

import { held } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";

/** Held by the gateway for a whole live voice conversation: an update waits for its end. */
export const LIVE_VOICE_LOCK = join(LIFE_STATE_DIR, "live-voice.lock");

/** Whether a live voice conversation runs now, asked from any process. */
export const isLiveVoiceRunning = () => held(LIVE_VOICE_LOCK) !== null;
