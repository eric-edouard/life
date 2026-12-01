import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../core/clock";
import { OWNER_DATA_DIR } from "../core/paths";
import { ShapeReport, shapeOf } from "../core/shape-report";

/** The instant a wall clock in one zone reaches (`wallClockAt`, passed in: sources read no memory). */
export type AtWall = (day: string, hm: string) => string;

/** Where a WhatsApp export's copies are kept: `imports/whatsapp/`, beside the assistants' copies. */
export const whatsappCopiesDir = (data = OWNER_DATA_DIR) =>
  join(data, "imports", "whatsapp");

/** A copy's file name: the first 12 hex of its sha256 (the same bytes are kept once), then the chat's name if known. */
const COPY = /^([0-9a-f]{12})(?: (.+))?\.txt$/;

/** A copy's file name as `copyWhatsappExport` writes it: its hex and the chat's name, or none for another file. */
export const whatsappCopyOf = (file: string) => {
  const [, id, name] = COPY.exec(file) ?? [];
  return id ? { id, name } : undefined;
};
/** The lines as WhatsApp writes them: without its invisible marks, its BOM and its narrow no-break spaces. */
const MARKS = /[\u200e\u200f\ufeff]/g;
const NARROW = /[\u202f\u00a0]/g;
const LINES = /\r?\n/;
const linesOf = (text: string) =>
  text.replaceAll(MARKS, "").replaceAll(NARROW, " ").split(LINES);

const CLOCK = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?`;
/** An iPhone's line: `[10/03/2025, 09:05:03] Name: text`, its clock 12h or 24h. */
const IOS = new RegExp(
  String.raw`^\[(\d{1,2})([./])(\d{1,2})\2(\d{2,4}),\s*${CLOCK}\]\s?(.*)$`
);
/** Android's: `10/03/2025, 09:05 - Name: text`. */
const ANDROID = new RegExp(
  String.raw`^(\d{1,2})([./])(\d{1,2})\2(\d{2,4}),\s*${CLOCK}\s*[-–]\s?(.*)$`
);
/** An afternoon in a 12h clock. */
const PM = /p/i;
/** The rest of a line: the sender, then the words. A system line has no `Name: ` and is skipped. */
const SPOKEN = /^([^:\n]{1,120}): ?([\s\S]*)$/;

/** A line's stamp as both phones write it, with the rest of the line after it. */
function stampedOf(line: string) {
  const match = IOS.exec(line) ?? ANDROID.exec(line);
  if (!match) {
    return;
  }
  const [, a, , b, year, hh, mm, ss, ampm, rest] = match;
  return {
    a: Number(a),
    ampm,
    b: Number(b),
    hh: Number(hh),
    mm: Number(mm),
    rest: rest ?? "",
    ss: ss === undefined ? undefined : Number(ss),
    year: Number(year),
  };
}

const two = (n: number) => `${n}`.padStart(2, "0");
/** Numbered message lines as written, including their clock precision. */
export function parseWhatsappLines(text: string, atWall: AtWall) {
  const lines = linesOf(text);
  // WhatsApp ends its file with a line break: the empty line after the last message is no part of it.
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const stamped: NonNullable<ReturnType<typeof stampedOf>>[] = [];
  for (const line of lines) {
    const stamp = stampedOf(line);
    if (stamp) {
      stamped.push(stamp);
      continue;
    }
    const last = stamped.at(-1);
    if (!last) {
      if (line.trim()) {
        throw shapeOf("whatsapp-txt", { counts: { lines: lines.length } });
      }
      continue;
    }
    // A line with no stamp continues the message above it (its own blank lines too).
    last.rest += `\n${line}`;
  }
  if (stamped.length === 0) {
    throw shapeOf("whatsapp-txt", { counts: { lines: lines.length } });
  }
  const dayFirst =
    stamped.some((s) => s.a > 12) || !stamped.some((s) => s.b > 12);
  const at = (s: (typeof stamped)[number]) => {
    const [day, month] = dayFirst ? [s.a, s.b] : [s.b, s.a];
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return;
    }
    const hour = s.ampm ? (s.hh % 12) + (PM.test(s.ampm) ? 12 : 0) : s.hh;
    const year = s.year < 100 ? (s.year < 70 ? 2000 : 1900) + s.year : s.year;
    // The seconds the export writes too: two messages of one minute keep their order.
    const start = Date.parse(
      atWall(`${year}-${two(month)}-${two(day)}`, `${two(hour)}:${two(s.mm)}`)
    );
    return new Date(start + (s.ss ?? 0) * 1000).toISOString();
  };
  return stamped.flatMap((s) => {
    const when = at(s);
    const spoken = SPOKEN.exec(s.rest);
    return when && spoken
      ? [
          {
            at: when,
            minuteOnly: s.ss === undefined,
            senderName: (spoken[1] as string).trim(),
            text: spoken[2] ?? "",
          },
        ]
      : [];
  });
}

/** The immutable numbered copies, in the importer's stable traversal order. */
export function whatsappCopyFiles(copies: string) {
  return readdirSync(copies)
    .flatMap((f) => {
      const copy = whatsappCopyOf(f);
      return copy ? [{ ...copy, path: join(copies, f) }] : [];
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Read one immutable copy and classify only the failures an import can report without quoting its contents. */
export function readWhatsappCopy<T>(
  path: string,
  parse: (text: string, copiedAt: string) => T
): { value: T } | { at: string; report: ShapeReport; retry: boolean } {
  let at = clock().toISOString();
  let text: string;
  try {
    // Keep a dangling link's own time if its target cannot be read.
    const entry = lstatSync(path);
    at = entry.mtime.toISOString();
    if (entry.isSymbolicLink()) {
      at = statSync(path).mtime.toISOString();
    }
    text = readFileSync(path, "utf8");
  } catch {
    return {
      at,
      report: shapeOf("whatsapp-txt", { counts: { unreadable: 1 } }),
      retry: true,
    };
  }
  try {
    return { value: parse(text, at) };
  } catch (error) {
    if (error instanceof ShapeReport) {
      return { at, report: error, retry: false };
    }
    if (error instanceof RangeError) {
      return {
        at,
        report: shapeOf("whatsapp-txt", { counts: { invalidTime: 1 } }),
        retry: true,
      };
    }
    throw error;
  }
}

/** Lazy lookup of a numbered line's written precision. The archive supplies its actual instant and direction. */
export function whatsappWrittenLine(copies: string) {
  let files: Map<string, string> | undefined;
  const parsed = new Map<string, ReturnType<typeof parseWhatsappLines>>();
  return (id: string, index: number) => {
    let lines = parsed.get(id);
    if (!lines) {
      try {
        files ??= new Map(whatsappCopyFiles(copies).map((f) => [f.id, f.path]));
        const path = files.get(id);
        lines = path
          ? parseWhatsappLines(
              readFileSync(path, "utf8"),
              (day, hm) => `${day}T${hm}:00Z`
            )
          : [];
      } catch {
        // A missing original cannot prove minute precision.
        lines = [];
      }
      parsed.set(id, lines);
    }
    return lines[index];
  };
}
