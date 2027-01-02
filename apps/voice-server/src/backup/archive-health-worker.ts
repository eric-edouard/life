// The archive check reads most of the archive: here, on its own read-only connection, the server answers meanwhile.
import { connect } from "@voice/db";

import { closeArchive } from "../store/housekeeping/archive";
import { archiveHealth } from "./archive-health";

declare const self: Worker;
self.onmessage = ({ data }: MessageEvent<{ file: string }>) => {
  const db = connect(data.file, { readonly: true });
  try {
    postMessage(archiveHealth(db));
  } finally {
    closeArchive(db);
  }
};
