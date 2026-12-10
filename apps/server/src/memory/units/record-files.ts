import { appendJsonl } from "../../core/jsonl";
import { FileEntry } from "../../records/file-entry";
import { FILES } from "../store/memory-paths";

/** Appends file lines, in one synchronous write (outside the lock: `message-files.ts` reads what is kept just before). */
export const recordFiles = (entries: FileEntry[]) =>
  appendJsonl(FILES, FileEntry, entries);
