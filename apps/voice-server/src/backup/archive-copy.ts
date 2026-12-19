// One off-thread, WAL-consistent copy for exports and both daily backup destinations.

import type { Db } from "@voice/db";

import { archiveFile } from "../store/index";

export async function copyArchive(
  db: Db,
  to: string,
  archiveWorkerUrl: string
) {
  const file = archiveFile(db);
  if (!file) {
    throw new Error("archive copy requires a file-backed archive");
  }
  const worker = new Worker(archiveWorkerUrl);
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
