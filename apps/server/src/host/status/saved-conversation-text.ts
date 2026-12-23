import { OWNER } from "../../memory/identity/read-truth";
import { readPeople } from "../../memory/people/read-people";
import { UnitId } from "../../records/fields";
import type { ActivityText } from "../../wire/overview";
import { readActivityContent } from "./host-activity";
import { withoutDetails } from "./overview-words";

// What one saved conversation says, for reading in Life's window (`GET /status/overview/words`): the page `fetch` makes
// for a model (`readFetch`: what he deleted or hid is gone), without its ids, its notes and its file names.

/** `whatsapp 2026-12-22 "Title" (unit_…): 1–50 of 120`, the first line of a page. */
const HEAD = /"(.*)" \(unit_[^)]*\).*: \d+–\d+ of \d+$/;
const MORE = /^\(more: fetch \S+.* --from-turn (\d+)\)$/;
const SAID = /^(\d\d:\d\d) ((?:[a-z][a-z-]*:)?[^:\n]*): ?(.*)$/;
/** The bridges' names for a picture: `12345_6789_1011_n.jpg`. */
const PICTURE_NAME = /\b\d{5,}(?:_\d+)+_[a-z]\.(?:jpe?g|png|webp|gif|heic)\b/gi;
const FILE_KIND: Record<string, string> = {
  audio: "Audio",
  document: "File",
  pdf: "PDF",
  photo: "Photo",
  video: "Video",
};
const FILE =
  /\[(photo|video|audio|pdf|document)(?: [^\]\n]*?)??(?:, described by Life: ([^\]]*?))?(?: \| text: ([^\]]*))?(?:, not on this Mac)?\]/g;

const CANNOT_READ = "Life can’t read this right now.";

const withPlainFiles = (text: string) =>
  text
    .replace(FILE, (_all, kind: string, seen?: string, written?: string) =>
      [FILE_KIND[kind], seen ?? written]
        .filter((x) => x !== undefined && x !== "")
        .join(": ")
    )
    .replace(PICTURE_NAME, "a photo");

/** A page of `readFetch` as he reads it. `more`: where to read on from. Pure. */
export function cleanText(
  page: string,
  nameOf: (ref: string) => string
): Omit<ActivityText, "id"> {
  const speakerOf = (speaker: string) => {
    if (speaker === OWNER || speaker === "me") {
      return "You";
    }
    const name = speaker.startsWith("person:") ? nameOf(speaker) : speaker;
    // A number, an address or a ref: nobody Life can name.
    return withoutDetails(name) === name && !/^[a-z-]+:/.test(name)
      ? name
      : "Someone";
  };
  // The line that marks it as data for a model, and the empty one after it.
  const [head = "", ...rest] = page.split("\n").slice(2);
  const lines: string[] = [];
  let more: number | null = null;
  let isSaid = false;
  for (const line of rest) {
    const [, at, speaker, words] = SAID.exec(line) ?? [];
    const next = MORE.exec(line)?.[1];
    if (at !== undefined) {
      isSaid = true;
      lines.push(`${at} ${speakerOf(speaker ?? "")}: ${words ?? ""}`);
    } else if (next !== undefined) {
      more = Number(next);
    } else if (isSaid) {
      lines.push(line.trimStart());
    }
  }
  return {
    more,
    text: isSaid
      ? withPlainFiles(lines.join("\n"))
      : page.includes("transcript pending")
        ? "This recording is still being turned into text."
        : "There is nothing to show here any more.",
    title: withoutDetails(HEAD.exec(head)?.[1] ?? "") || null,
  };
}

/** The words of one saved conversation, a page at a time; undefined for any other id. */
export async function readActivityText(
  id: string,
  from?: number
): Promise<ActivityText | undefined> {
  if (!UnitId.safeParse(id).success) {
    return undefined;
  }
  // Its source may be unreadable now (no Full Disk Access): said in words, never a failed page.
  const found = await readActivityContent(id, from).catch(() => CANNOT_READ);
  if (found === CANNOT_READ) {
    return { id, more: null, text: CANNOT_READ, title: null };
  }
  return typeof found === "object" &&
    "text" in found &&
    found.text !== undefined
    ? { id, ...cleanText(found.text, (await readPeople()).nameOf) }
    : undefined;
}
