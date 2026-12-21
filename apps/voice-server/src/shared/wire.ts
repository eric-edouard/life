import { z } from "zod";

export const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
export const Instant = z.iso.datetime();
export const OffsetInstant = z.iso.datetime({ offset: true });
