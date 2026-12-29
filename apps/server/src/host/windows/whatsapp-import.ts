import { isUtf8 } from "node:buffer";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

import { exportContextNow } from "../../memory/intake/imports";
import { openZipArchive } from "../../sources/assistants/assistants-unpack";
import { ExportRefused } from "../../sources/shared/contract";
import { enableWhatsapp, whatsappHere } from "./connect-whatsapp";

const LIMIT = 8 * 1024 * 1024;
const DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *\./iu;
const EXPORT_FILE = /^[^<>:"/\\|?*\p{Cc}\u2028\u2029]+\.(?:txt|zip)$/iu;

function uploadName(req: Request) {
  try {
    const name = decodeURIComponent(req.headers.get("X-File-Name") ?? "");
    return name.length <= 255 && EXPORT_FILE.test(name) && !DEVICE.test(name)
      ? name
      : undefined;
  } catch {
    return undefined;
  }
}

const refusal = (error: string, status = 400) =>
  Response.json({ error }, { status });
const tooLarge = () => refusal("Choose a WhatsApp export up to 8 MiB.", 413);
const unreadable = () =>
  refusal(
    "Export the chat without media in WhatsApp, then choose its .zip or .txt file."
  );

/** Setup checks origin and key. Only the archiver reads the kept copy into the archive. */
export async function importWhatsappUpload(req: Request): Promise<Response> {
  const name = uploadName(req);
  if (name === undefined || name === "" || req.body === null) {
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
  const isZip = extname(name).toLowerCase() === ".zip";
  if (!size || (!isZip && (bytes.includes(0) || !isUtf8(bytes)))) {
    return unreadable();
  }

  let imported: number | undefined;
  try {
    const ctx = await exportContextNow();
    const dir = mkdtempSync(join(tmpdir(), "life-wa-"));
    try {
      const staged = join(dir, name);
      writeFileSync(staged, bytes, { flag: "wx", mode: 0o600 });
      let file = staged;
      if (isZip) {
        const extracted =
          (await whatsappHere()?.exports?.extractZip?.(staged, dir, {
            maxBytes: LIMIT,
            openZip: openZipArchive,
          })) ?? null;
        if (extracted === null) {
          return unreadable();
        }
        const extractedBytes = readFileSync(extracted);
        if (
          extractedBytes.length === 0 ||
          extractedBytes.includes(0) ||
          !isUtf8(extractedBytes)
        ) {
          return unreadable();
        }
        file = extracted;
      }
      const count = whatsappHere()?.exports?.keep(file, ctx, {
        requireMessages: true,
      }).counts?.messages;
      imported = typeof count === "number" ? count : undefined;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    if (error instanceof ExportRefused) {
      return error.message.includes("too large") ? tooLarge() : unreadable();
    }
    return error instanceof RangeError
      ? unreadable()
      : refusal("Life couldn't save this chat. Try again.", 500);
  }
  if (imported === undefined || imported === 0) {
    return unreadable();
  }
  try {
    await enableWhatsapp();
    return Response.json({ imported });
  } catch {
    return refusal("Chat saved. Import it again to turn on WhatsApp.", 500);
  }
}
