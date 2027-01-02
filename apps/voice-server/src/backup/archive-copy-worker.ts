// VACUUM INTO reads committed WAL data without holding the server's event loop. Only this
// disposable copy is edited: search is rebuilt by the normal index sweep after restore.

import { copyArchiveFile } from "../store/housekeeping/archive";

declare const self: Worker;
self.onmessage = ({ data }: MessageEvent<{ file: string; to: string }>) => {
  copyArchiveFile(data.file, data.to);
  self.postMessage(null, []);
};
