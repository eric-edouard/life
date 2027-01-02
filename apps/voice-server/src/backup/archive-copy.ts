// One-shot work on the archive file off the server's thread, and the first of it: one WAL-consistent copy for exports
// and both daily backup destinations.

import type { Db } from "@voice/db";

import { archiveFile } from "../store/index";

/** Starts `workerUrl` for one message on the archive's own file, and gives what it answers. */
export async function runArchiveWorker<T>(
  db: Db,
  workerUrl: string,
  message: object = {}
): Promise<T> {
  const file = archiveFile(db);
  if ((file ?? "") === "") {
    throw new Error("archive workers require a file-backed archive");
  }
  const worker = new Worker(workerUrl);
  try {
    return await new Promise<T>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<T>) => resolve(data);
      worker.onerror = (event) => reject(new Error(event.message));
      worker.addEventListener("close", () =>
        reject(new Error("archive worker exited"))
      );
      worker.postMessage({ file, ...message }, []);
    });
  } finally {
    worker.terminate();
  }
}

export const copyArchive = (db: Db, to: string, archiveWorkerUrl: string) =>
  runArchiveWorker<null>(db, archiveWorkerUrl, { to });
