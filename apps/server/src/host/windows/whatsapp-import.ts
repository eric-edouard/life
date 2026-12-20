import { isUtf8 } from "node:buffer";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { settings } from "../../core/settings";
import { exportContextNow } from "../../memory/intake/imports";
import { whatsappExportDoor } from "../../sources/whatsapp/whatsapp-export";
import { changeSetting } from "../settings/settings-gate";

const LIMIT = 8 * 1024 * 1024;
const DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *\./iu;
const TEXT_FILE = /^[^<>:"/\\|?*\p{Cc}\u2028\u2029]+\.txt$/iu;

function uploadName(req: Request) {
  try {
    const name = decodeURIComponent(req.headers.get("X-File-Name") ?? "");
    return name.length <= 255 && TEXT_FILE.test(name) && !DEVICE.test(name)
      ? name
      : undefined;
  } catch {
    return;
  }
}

const refusal = (error: string, status = 400) =>
  Response.json({ error }, { status });
const tooLarge = () =>
  refusal("Choose a WhatsApp text export up to 8 MiB.", 413);
const unreadable = () =>
  refusal(
    "Export the chat without media in WhatsApp, then choose its .txt file."
  );

/** Setup checks origin and key. Only the archiver reads the kept copy into the archive. */
export async function importWhatsappUpload(req: Request): Promise<Response> {
  const name = uploadName(req);
  if (!name || !req.body) {
    return unreadable();
  }
  if (Number(req.headers.get("content-length")) > LIMIT) {
    return tooLarge();
  }
  const buffer = Buffer.alloc(LIMIT);
  let size = 0;

  try {
    for await (const chunk of req.body) {
      if (size + chunk.length > LIMIT) {
        return tooLarge();
      }
      buffer.set(chunk, size);
      size += chunk.length;
    }
  } catch {
    return unreadable();
  }
  const bytes = buffer.subarray(0, size);
  if (!size || bytes.includes(0) || !isUtf8(bytes)) {
    return unreadable();
  }

  let imported: number | undefined;
  try {
    const ctx = await exportContextNow();
    const dir = mkdtempSync(join(tmpdir(), "life-wa-"));
    try {
      const file = join(dir, name);
      writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
      imported = whatsappExportDoor.keep(file, ctx, { requireMessages: true })
        .counts?.messages;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    return error instanceof RangeError
      ? unreadable()
      : refusal("Life couldn't save this chat. Try again.", 500);
  }
  if (!imported) {
    return unreadable();
  }
  try {
    const { sources } = settings();
    if (!sources.includes("whatsapp")) {
      await changeSetting(
        [{ key: "sources", value: [...sources, "whatsapp"] }],
        "setup: imported WhatsApp chat",
        "setup",
        { by: "tap" }
      );
    }
    return Response.json({ imported });
  } catch {
    return refusal("Chat saved. Import it again to turn on WhatsApp.", 500);
  }
}
