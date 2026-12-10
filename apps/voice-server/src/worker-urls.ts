// Every Bun Worker's entrypoint, resolved from here: the compiled server gives all its modules
// this folder's URL, so a worker started from a subfolder would miss its file. Each is also an
// entrypoint of the compiled server (scripts/build-server.ts).
export const VAD_WORKER_URL = new URL(
  "./thin-phone/vad-worker.ts",
  import.meta.url
).href;
export const VOICE_MAP_WORKER_URL = new URL(
  "./naming/voice-map-worker.ts",
  import.meta.url
).href;

export const ARCHIVE_COPY_WORKER_URL = new URL(
  "./backup/archive-copy-worker.ts",
  import.meta.url
).href;
