import { within } from "../../core/lists";
import type { Photo } from "../../records/source";

// How recorded activity reads as text, shared by the sources that write it and the day's summary: website stints, the
// words found in photos, a photo's address.

/** How a Screen Time website stint is named: `web: <domain>`, beside app bundle ids. */
export const WEB = "web: ";

/** The words found in photos, as shown, in characters at most. */
const OCR_MAX = 300;

/** The words found in photos as shown: the first that fit `OCR_MAX` characters. */
export const ocrText = (words: string[]) =>
  within(words, OCR_MAX, (w) => w.length + 1).join(" ");

const PHOTO_ADDRESS_WORDS = /[\s,]+/;

/** The address of a photo when it says more than its place: not when the place holds it, or all its words. */
export function addressBeyond({
  address,
  place,
}: Pick<Photo, "address" | "place">) {
  const known = place?.toLowerCase() ?? "";
  const saysMore =
    address
      ?.split(PHOTO_ADDRESS_WORDS)
      .some((w) => w !== "" && !known.includes(w.toLowerCase())) ?? false;
  return saysMore ? address : undefined;
}
