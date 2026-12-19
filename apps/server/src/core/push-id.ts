import { createHmac } from "node:crypto";

import { secretIn } from "./secret";

// The push id Life gives a card or an appointment. Kept out of `push.ts`, the wire schema the push relay builds from
// alone (its Dockerfile copies only that file and clock.ts): this one reads a Mac secret.

/** A card's or an appointment's push id from its ref, which the phone reads back from the connector (`read_pending_owner_requests`, `read_life_calendar_appointment`), never the ref. */
export const pushIdOf = (ref: string, key = secretIn("pushIdKey")) =>
  createHmac("sha256", key).update(ref).digest("hex").slice(0, 16);
