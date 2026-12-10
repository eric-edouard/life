import { z } from "zod";
import project from "../../ios/project.yml";

/** The app's bundle id (`apps/ios/project.yml`): APNs' topic, and the server's default (`APNS_TOPIC`). */
export const APP_TOPIC: string = project.settings.base.PHONE_BUNDLE_ID;

// A sha256 hex: a bearer token's hash (`bun run mint-token`, only the hash is in the env) or an audio hash, as sent.
export const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
// Instants on the wire: `OffsetInstant` where the phone or Mac sends its own zone, `Instant` (UTC `Z`) everywhere else.
export const Instant = z.iso.datetime();
export const OffsetInstant = z.iso.datetime({ offset: true });

const Env = z.object({
  // Archive alerts (alert.ts), through Resend: from ALERT_EMAIL_FROM (`Name <alerts@your.domain>`, a
  // domain verified there) to ALERT_EMAIL_TO. No alert email without both and RESEND_API_KEY.
  ALERT_EMAIL_FROM: z.string().min(1).optional(),
  ALERT_EMAIL_TO: z.email().optional(),
  // Pushes to the phone (apns.ts), with a token-based .p8 key: an install holding the app's own key (the
  // developer's) signs and sends its pushes itself, to APNS_ENVIRONMENT and with APNS_TOPIC; every other
  // install sends them through the push relay (PUSH_RELAY_URL), which holds that key. A token APNS_ENVIRONMENT
  // calls bad is tried on the other host (an Xcode build's token is sandbox, an Ad Hoc OTA build's production).
  APNS_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  APNS_KEY_ID: z.string().min(1).optional(),
  // The .p8 file's contents.
  APNS_PRIVATE_KEY: z.string().min(1).optional(),
  APNS_TEAM_ID: z.string().min(1).optional(),
  // The app's bundle id (`APP_TOPIC`, read from apps/ios/project.yml); set it for a development build under
  // another one.
  APNS_TOPIC: z.string().min(1).default(APP_TOPIC),
  // Where audio is kept without a bucket (audio-store.ts); the S3_* settings win when set.
  AUDIO_DIR: z.string().min(1).optional(),
  // The build's git commit, which Life.app's voice job passes; names the build in
  // server error reports.
  BUILD_SHA: z.string().optional(),
  // A reader's tokens (docs/voice-source.md), minted by `bun run mint-token read|corrections`:
  // `read` opens the contract's reads, `corrections` those and the owner's corrections.
  CORRECTIONS_TOKEN_HASH: Hex64.optional(),
  // The archive's SQLite file (@voice/db), created and migrated at boot.
  DATABASE_PATH: z.string().min(1),
  // sha256 hex of the owner's device token (`bun run mint-token`); the token itself is only in
  // the iPhone's Keychain.
  DEVICE_TOKEN_HASH: Hex64,
  // Optional when a local speech service handles all languages; required for ElevenLabs Scribe / realtime dictation.
  ELEVENLABS_API_KEY: z.string().min(1).optional(),
  ELEVENLABS_BASE_URL: z.url().default("https://api.elevenlabs.io"),
  // How many jobs this server has at ElevenLabs at once (the plan runs 20; a 5-minute block takes
  // one). The rest is headroom.
  ELEVENLABS_SLOTS: z.coerce.number().int().min(1).default(10),
  ELEVENLABS_WEBHOOK_ID: z.string().min(1).optional(),
  // From the ElevenLabs webhook ("Transcription completed") at ${PUBLIC_BASE_URL}/webhooks/elevenlabs;
  // ELEVENLABS_WEBHOOK_ID sends results to that webhook only. Without this secret, no webhook:
  // each send waits for its transcript in the answer, for a host the internet can't reach. A
  // restart during that wait leaves the send maybe billed and its block untranscribed.
  ELEVENLABS_WEBHOOK_SECRET: z.string().min(1).optional(),
  // The speaker embedding service (apps/identity), with the same IDENTITY_SECRET as that service.
  // Recognition is unavailable without it.
  IDENTITY_SECRET: z.string().min(16).optional(),
  IDENTITY_URL: z.url().optional(),
  // Life's own token (minted by `host/voice.ts`, or `bun run mint-token life`): opens only the
  // reads and writes Life needs (`LIFE` in app.ts), never phone upload/backup/heartbeat routes.
  LIFE_TOKEN_HASH: TokenHash.optional(),
  // The address the server listens on; every interface without it. The Mac host sets 127.0.0.1,
  // so only Tailscale Serve reaches it.
  LISTEN_HOST: z.string().min(1).optional(),
  // The Mac helper's token (apps/mac-quiet), minted by `bun run mint-token mac`. It opens only
  // the Mac's socket (mac-socket.ts); without it the socket refuses everyone.
  MAC_TOKEN_HASH: Hex64.optional(),
  // The voice map, its clips and naming answers only.
  MAP_TOKEN_HASH: Hex64.optional(),
  PORT: z.coerce.number().int().default(3000),
  PUBLIC_BASE_URL: z.url(),
  // Where an install without the app's own APNs key posts its pushes (apns.ts pushRelayPusher): the relay holds
  // that key and always sends to APNs production, so a development build's pushes need the key on this install.
  PUSH_RELAY_URL: z.url().default("https://life-push.fly.dev/push"),
  READ_TOKEN_HASH: Hex64.optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  // The daily restic backup (restic.ts), all three or none: the restic executable, the repository
  // (a path or URL) and its password. The Mac host sets them.
  RESTIC_BINARY: z.string().min(1).optional(),
  RESTIC_PASSWORD: z.string().min(1).optional(),
  RESTIC_REPOSITORY: z.string().min(1).optional(),
  // The bucket that keeps every job's audio (audio-store.ts): all five, or none and AUDIO_DIR.
  // Tests keep the audio in memory.
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
});

export type Config = z.infer<typeof Env>;

export const loadConfig = (env: Record<string, string | undefined>): Config =>
  Env.parse(env);
