import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeWhole } from "../../core/files";
import { digest } from "../../core/hash";
import {
  chatFileOf,
  exportChatNameOf,
  whatsappCopiesDir,
  whatsappCopyOf,
} from "./whatsapp-export-files";

/**
 * An export kept as it came at `imports/whatsapp/<12 hex of its sha256> <chat's name>.txt` (the name only the file or
 * folder gave, so the copy keeps it): never rewritten, the same bytes being one copy.
 */
export function copyWhatsappExport(from: string, copies = whatsappCopiesDir()) {
  const text = chatFileOf(from);
  const bytes = readFileSync(text);
  const hex = digest("sha256", bytes, 12);
  const name = exportChatNameOf(text) ?? exportChatNameOf(from);
  const path = join(
    copies,
    `${hex}${name !== undefined && name !== "" ? ` ${name}` : ""}.txt`
  );
  const isNew = !(
    existsSync(copies) &&
    readdirSync(copies).some((f) => whatsappCopyOf(f)?.id === hex)
  );
  if (isNew) {
    mkdirSync(copies, { recursive: true });
    writeWhole(path, bytes);
  }
  return { hex, isNew, path };
}
