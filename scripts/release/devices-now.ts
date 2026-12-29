// What the owner's devices hold now, for `tools/release-main.sh status`: the phone build on the install page (what he
// can download) apart from the build each of his iPhones last reported running (their heartbeats, through the voice
// server's `phones`), one line per phone.
// Reads only; an unreadable side says so instead of guessing.
import { join } from "node:path";

import { z } from "zod";

import { readVoiceServerStatus } from "../../apps/server/src/voice-server/voice-server-status";
import { readInstalledPhoneOffer } from "./ota-feeds";
import { VOICE_SUPPORT_DIR } from "./ota-signing";
import { phoneNameOf } from "./ota-view";

const PageBuild = z.object({
  build: z.string(),
  builtAt: z.string(),
  commit: z.string(),
});

const readPageBuild = async (): Promise<string> => {
  try {
    const { latest, host } = await readInstalledPhoneOffer(
      join(VOICE_SUPPORT_DIR, "ota")
    );
    const page = PageBuild.parse(latest);
    const held =
      host && host.state !== "compatible" ? ", waiting for computer" : "";
    return `${page.build} (${page.commit}, built ${page.builtAt}${held})`;
  } catch {
    return "nothing readable";
  }
};

const readPhoneBuilds = async (): Promise<string[]> => {
  try {
    const phones = (await readVoiceServerStatus()).phones ?? [];
    return phones.length === 0
      ? ["phone running: no heartbeat yet"]
      : phones.map((p) => {
          const model = p.model ?? "";
          const name = phoneNameOf(model);
          const named = name === model ? name : `${name} (${model})`;
          return `phone running: ${p.build ?? "?"} on ${named}, last heartbeat ${p.seenAt ?? "at an unknown time"}`;
        });
  } catch {
    return ["phone running: voice server unreadable"];
  }
};

process.stdout.write(
  `${[`phone install page: ${await readPageBuild()}`, ...(await readPhoneBuilds())].join("\n")}\n`
);
