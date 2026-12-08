import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BRIDGES } from "../sources/matrix-homeserver";

// A made-up homeserver database and room features, for the Matrix tests.

/** A made-up homeserver database holding the `com.beeper.room_features` event of each room given. */
export function synapseWith(
  features: Record<string, object>,
  events: [room: string, event: string, stream: number][] = []
) {
  const dir = join(BRIDGES, "..", `hs-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "homeserver.db");
  const db = new Database(file);
  db.run(
    "create table current_state_events (room_id text, type text, event_id text)"
  );
  db.run("create table event_json (event_id text, json text)");
  db.run(
    "create table events (event_id text, room_id text, stream_ordering integer)"
  );
  for (const [room, event, stream] of events) {
    db.run("insert into events values (?, ?, ?)", [event, room, stream]);
  }
  Object.entries(features).forEach(([room, content], i) => {
    db.run(
      "insert into current_state_events values (?, 'com.beeper.room_features', ?)",
      [room, `$f${i}`]
    );
    db.run("insert into event_json values (?, ?)", [
      `$f${i}`,
      JSON.stringify({ content }),
    ]);
  });
  db.close();
  return file;
}

const IMAGE = { caption: 1, max_size: 1000, mime_types: { "image/*": 2 } };
export const FULL = {
  allowed_reactions: ["👍", "❤️"],
  file: { "m.file": { mime_types: { "*/*": 1 } }, "m.image": IMAGE },
  formatting: { user_link: 1 },
  reaction: 1,
  reply: 1,
};
