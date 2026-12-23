// Every Bun Worker's entrypoint, resolved from here: dev runs `.ts` directly, while the packaged
// `Resources/voice-server/` bundle (`scripts/build-server.ts`) emits `.js` entrypoints beside `index.js`.
const EXT = import.meta.url.endsWith(".js") ? "js" : "ts";

export const VAD_WORKER_URL = new URL(
  `thin-phone/vad-worker.${EXT}`,
  import.meta.url
).href;
export const VOICE_MAP_WORKER_URL = new URL(
  `naming/voice-map-worker.${EXT}`,
  import.meta.url
).href;

export const ARCHIVE_HEALTH_WORKER_URL = new URL(
  `backup/archive-health-worker.${EXT}`,
  import.meta.url
).href;
export const ARCHIVE_COPY_WORKER_URL = new URL(
  `backup/archive-copy-worker.${EXT}`,
  import.meta.url
).href;
