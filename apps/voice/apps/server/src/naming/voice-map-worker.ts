// The same queue/card/projection builders, on one read-only connection for this worker's lifetime.
// Each instance runs one job (`items` for GET /naming-queue, `projection` for GET /speakers/map)
// so a heavy 3D PCA map build never blocks the phone's naming queue.
import { connect } from "@voice/db";
import { latestSeqOf, VOICE_CHANGE_KINDS } from "../store/change-log";
import { namingQueue } from "./naming-queue";

interface WorkerInit {
  file: string;
  kind: "items" | "projection";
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
  const result = db.transaction(() => {
    const seen = latestSeqOf(db, VOICE_CHANGE_KINDS);
    return {
      seen,
      value: kind === "items" ? queue.items() : queue.projection(),
    };
  });
  self.postMessage(result);
};
process.on("exit", () => db?.$client.close(true));
