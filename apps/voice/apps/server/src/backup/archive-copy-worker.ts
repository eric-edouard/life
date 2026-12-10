// VACUUM INTO reads committed WAL data without holding the server's event loop. Only this
// disposable copy is edited: search is rebuilt by the normal index sweep after restore.

import { Database } from "bun:sqlite";
import { openReadOnly } from "@life/server/src/core/sqlite";
import { clearCopiedSearch } from "../store/passages";

declare const self: Worker;
self.onmessage = ({ data }: MessageEvent<{ file: string; to: string }>) => {
  const source = openReadOnly(data.file);
  try {
    source.run("vacuum into ?", [data.to]);
  } finally {
    source.close(true);
  }
  const copy = new Database(data.to);
  try {
    clearCopiedSearch(copy);
  } finally {
    copy.close(true);
  }
  self.postMessage(null);
};
