// What the owner's devices hold now, for `tools/release-main.sh status`: the phone build on the install page (what he
// can download) apart from the build his phone last reported running (its newest heartbeat through the voice server).
// Reads only; an unreadable side says so instead of guessing.
import { join } from "node:path";

import { z } from "zod";

import { readVoiceServerStatus } from "../../apps/server/src/sources/voice-server/voice-server-status";
import { VOICE_SUPPORT_DIR } from "./ota-signing";

const PageBuild = z.object({
  build: z.string(),
  builtAt: z.string(),
  commit: z.string(),
});

const readPageBuild = async (): Promise<string> => {
  try {
    const page = PageBuild.parse(
      await Bun.file(join(VOICE_SUPPORT_DIR, "ota/public/build.json")).json()
    );
    return `${page.build} (${page.commit}, built ${page.builtAt})`;
  } catch {
    return "nothing readable";
  }
};

const readPhoneBuild = async (): Promise<string> => {
  try {
    const beat = (await readVoiceServerStatus()).phoneHeartbeat;
    const build = beat?.build?.appBuild;
    return build === undefined || build === null
      ? "no heartbeat yet"
      : `${build} (last heartbeat ${beat?.observedAt ?? "at an unknown time"})`;
  } catch {
    return "voice server unreadable";
  }
};

process.stdout.write(
  `phone install page: ${await readPageBuild()}\nphone running: ${await readPhoneBuild()}\n`
);
