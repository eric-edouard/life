import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  // Timestamped file names: the journal index ran one behind the numbered files, so `db:generate` kept
  // reusing an existing number and overwriting its snapshot.
  migrations: { prefix: "timestamp" },
  out: "./src/migrations",
  // The index re-exports every table but voice notes' (its own subpath): the folder would meet each twice.
  schema: ["./src/schema/index.ts", "./src/schema/voice-note-hearings.ts"],
});
