// One off-thread, WAL-consistent copy for exports and both daily backup destinations.
import type { Db } from "@voice/db";
import { sql } from "drizzle-orm";
import { ARCHIVE_COPY_WORKER_URL } from "../worker-urls";

export async function copyArchive(db: Db, to: string) {
  const file = db.all<{ file: string }>(sql`pragma database_list`)[0]?.file;
  if (!file) {
    throw new Error("archive copy requires a file-backed archive");
  }
  const worker = new Worker(ARCHIVE_COPY_WORKER_URL);
  try {
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = () => resolve();
      worker.onerror = (event) => reject(new Error(event.message));
      worker.addEventListener("close", () =>
        reject(new Error("archive copy worker exited"))
      );
      worker.postMessage({ file, to });
    });
  } finally {
    await worker.terminate();
  }
}
