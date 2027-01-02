import { z } from "zod";

import { call } from "./voice-server-call";

export const Stays = z.array(
  z.object({
    arrivedAt: z.string(),
    latitude: z.number(),
    leftAt: z.string().nullable(),
    longitude: z.number(),
    place: z.string().nullish(),
  })
);
export type Stay = z.infer<typeof Stays>[number];

/** Where the owner was at `at`, an ISO instant: 0 or 1 stay. A day's stays: `visits` with its bounds (`dayRange`). */
export async function whereAt(at: string) {
  return Stays.parse(await call(`/where?at=${encodeURIComponent(at)}`));
}

type VisitsQuery = Record<string, string | number | undefined>;
/** The owner's stays, newest first, at most 200, within `from`/`to` (the whole history without them): all, or by place name or coordinates (none when the voice server's 404 says no place the phone named matches); given up after `timeoutS` (`call`'s default without it). */
export async function visits(q: VisitsQuery, timeoutS?: number) {
  const query = new URLSearchParams(
    Object.entries(q).flatMap(([k, v]) =>
      v === undefined ? [] : [[k, `${v}`] as [string, string]]
    )
  );
  return Stays.parse(
    await call(`/visits?${query}`, { timeoutS }).catch((e: unknown) => {
      if (
        typeof e === "object" &&
        e !== null &&
        "status" in e &&
        e.status === 404
      ) {
        return [];
      }
      throw e;
    })
  );
}
