import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

const TelegramApp = z.strictObject({
  api_hash: z.string().regex(/^[0-9a-f]{32}$/u),
  api_id: z.int().positive(),
});

/**
 * Life's own registration with Telegram (my.telegram.org), for every copy of this build: `{"api_id", "api_hash"}`, no
 * person's session. Without it a build asks each person for keys of their own (`carriedAppKeys`).
 */
export async function copyTelegramApp(
  dir: string,
  raw = process.env.LIFE_TELEGRAM_APP_JSON ?? ""
) {
  if (raw === "") {
    process.stdout.write("no Telegram registration in this build\n");
    return;
  }
  let app: z.infer<typeof TelegramApp>;
  try {
    app = TelegramApp.parse(JSON.parse(raw));
  } catch {
    // Its own message would print the secret into the build's log.
    throw new Error(
      "Expected Telegram's registration: a whole api_id and a 32 character api_hash, nothing else"
    );
  }
  // Readable by every account of the computer: it is no secret from who runs the app.
  await writeFile(join(dir, "telegram-app.json"), JSON.stringify(app));
}
