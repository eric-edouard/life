// The same queue/card/projection builders, on one read-only connection for this worker's lifetime.
// Each instance runs one job (`items` for GET /naming-queue, `projection` for GET /speakers/map, `likeness` for
// GET /turns/latest)
// so a heavy 3D PCA map build never blocks the phone's naming queue.
import { tendHeap } from "@life/server/src/core/tend-heap";
import { connect } from "@voice/db";

import { closeArchive } from "../store/housekeeping/archive";
import { readNamingSnapshot } from "../store/people/naming-rows";
import { namingQueue } from "./naming-queue";
import { readRecentLikeness } from "./sounds-like";

tendHeap("voice-map-worker");

interface WorkerInit {
  file: string;
  kind: "items" | "likeness" | "projection";
}

declare const self: Worker;
let db: ReturnType<typeof connect>;
let queue: ReturnType<typeof namingQueue>;
let kind: WorkerInit["kind"] = "projection";
self.onmessage = ({ data }: MessageEvent<WorkerInit | null>) => {
  if (data !== null) {
    db = connect(data.file, { readonly: true });
    queue = namingQueue(db);
    ({ kind } = data);
  }
  // Revision and rows belong to one SQLite snapshot; naming writes can proceed through WAL.
  const result = readNamingSnapshot(db, () => {
    if (kind === "likeness") {
      return readRecentLikeness(db);
    }
    return kind === "items" ? queue.items() : queue.projection();
  });
  self.postMessage(result, []);
};
process.on("exit", () => closeArchive(db));
