import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { extname, join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

import { Hono } from "hono";

import type { ChatFileNamed } from "../../core/chat-file-token";
import { CHAT_FILES, parseChatFileToken } from "../../core/chat-file-token";
import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { H264_ENCODER } from "../../core/platform";
import { binaryPathOf } from "../../core/proc";
import { chatFileShownOf } from "../../memory/corrections/chat-deletions";
import { firstFrameInto, toJpeg } from "../../memory/units/message-files";
import { ffmpegInto } from "../../voice-server/voice-notes";
import type { ChatFile } from "../../wire/chat-message";
import { text } from "../connector/connector-http";
import { chatReadDepsNow } from "../messaging/chat-fold";
import type { Admitted } from "./auth";

// A chat message's file for Messaging (`GET /chat-files/<token>?form=…`, glossary "chat file token"), his app's token
// only (`isHis`), never a paired agent's. The token is the only key: it is opened, its source reads the file now, and
// what he deleted is applied now (`chatFileShownOf`), never when the token was issued. Forms: `full` the bytes, `thumb`
// a `THUMB_PX` JPEG (`toJpeg`; a video's first frame, `posterInto`), `playable` an AAC m4a or a looping H.264 mp4 (ffmpeg), `lottie` a Lottie sticker's JSON.
// These files were sent by other people, so each converter is capped (see the constants); a failure is a 404 (the
// phone shows the sticker's alt), never a 500 nor a partial file. No answer names a Mac path. Converted forms are cached
// in `chat-files/`, rebuildable, least recently served evicted past the cap, never exported (`KEPT_OUT`).

const MB = 1024 * 1024;
/** A thumb's long side: the phone's 260 pt tile at 3x is 780 px. */
const THUMB_PX = 780;
/** A Lottie unpacked: at most this much JSON, a `.was` at most `WAS_ENTRIES` entries. */
const LOTTIE_MAX = 10 * MB;
const WAS_ENTRIES = 20;
/** ffmpeg's caps: its input, its output (`-fs`, then checked) and its time (killed past it). */
const FFMPEG_IN_MAX = 100 * MB;
const FFMPEG_OUT_MAX = 50 * MB;
const FFMPEG_MS = 30_000;
/** Types the phone plays as they are. */
const PLAYS_AS_IS = new Set([
  "audio/aac",
  "audio/mp4",
  "audio/mpeg",
  "audio/x-m4a",
  "video/mp4",
  "video/quicktime",
]);
const ICLOUD = "On iCloud, not on this Mac";
const SEPARATOR = /[\\/]/;

/** What the route reads beside the token, each injectable for tests. */
export interface ChatFilesDeps {
  cacheDir: string;
  cacheMax: number;
  deletions: typeof chatReadDepsNow.deletions;
  ffmpeg: string;
  /** ffmpeg's input cap, in bytes. */
  ffmpegInMax: number;
  ffmpegMs: number;
  /** A converted form's cap, in bytes (ffmpeg's `-fs`, then checked for every form). */
  ffmpegOutMax: number;
  /** The chat file key (by default its secret). */
  key?: string;
  sources: typeof chatReadDepsNow.sources;
  toJpeg: typeof toJpeg;
}

export const chatFilesDepsNow: ChatFilesDeps = {
  cacheDir: CHAT_FILES,
  cacheMax: 2048 * MB,
  deletions: chatReadDepsNow.deletions,
  ffmpeg: binaryPathOf("ffmpeg"),
  ffmpegInMax: FFMPEG_IN_MAX,
  ffmpegMs: FFMPEG_MS,
  ffmpegOutMax: FFMPEG_OUT_MAX,
  sources: chatReadDepsNow.sources,
  toJpeg,
};

const notFound = () => text("not found", 404);

/** The file `named` names, as he may see it now; none when its source, message or file is gone. */
function fileNow(named: ChatFileNamed, deps: ChatFilesDeps) {
  const source = deps.sources().find((s) => s.name === named.s);
  const file = source?.messaging.fileOf(named.c, named.i, named.p);
  return (
    file && chatFileShownOf(named.s, named.i, file, named.p, deps.deletions())
  );
}

/** Removes the least recently served files until `incoming` more bytes fit under `max`. */
function evict(dir: string, max: number, incoming: number) {
  const files = readdirSync(dir)
    .filter((n) => !n.includes(".tmp-"))
    .map((n) => {
      const s = statSync(join(dir, n));
      return { at: s.mtimeMs, path: join(dir, n), size: s.size };
    })
    .sort((a, b) => a.at - b.at);
  let total = files.reduce((n, f) => n + f.size, incoming);
  for (const f of files) {
    if (total <= max) {
      return;
    }
    rmSync(f.path, { force: true });
    total -= f.size;
  }
}

/**
 * `named`'s `form` from the cache, else made by `make` into a file of its own and kept (whole or not at all); none when
 * `make` failed or its output is past `ffmpegOutMax`. A file served is touched, so the least recently served goes first.
 */
async function readCachedFile(
  deps: ChatFilesDeps,
  named: ChatFileNamed,
  form: string,
  ext: string,
  make: (out: string) => Promise<boolean>
) {
  const name = digest("sha256", JSON.stringify([named, form]), 64);
  const out = join(deps.cacheDir, `${name}.${ext}`);
  if (existsSync(out)) {
    const now = clock();
    utimesSync(out, now, now);
    return out;
  }
  mkdirSync(deps.cacheDir, { recursive: true });
  const tmp = join(
    deps.cacheDir,
    `${name}.tmp-${randomBytes(4).toString("hex")}.${ext}`
  );
  try {
    const size = (await make(tmp)) && existsSync(tmp) ? statSync(tmp).size : 0;
    if (!size || size > deps.ffmpegOutMax) {
      return undefined;
    }
    evict(deps.cacheDir, deps.cacheMax, size);
    renameSync(tmp, out);
    return out;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** ffmpeg on `path` into `out`, capped: false when the input is too big, it failed or it ran past its time. */
async function ffmpegCapped(
  deps: ChatFilesDeps,
  path: string,
  args: string[],
  out: string
) {
  if (statSync(path).size > deps.ffmpegInMax) {
    return false;
  }
  const made = await ffmpegInto(
    path,
    [...args, "-fs", String(deps.ffmpegOutMax)],
    out,
    deps.ffmpegMs,
    deps.ffmpeg
  );
  return made.code === 0 && made.killed === null;
}

/**
 * A video's first frame as a JPEG at `out`, its long side at most `THUMB_PX` (never enlarged): false when ffmpeg failed, ran
 * past `ms` or is missing (a checkout without it: the tile keeps its play mark). One frame, so no input cap.
 */
export async function posterInto(
  path: string,
  out: string,
  ms: number,
  ffmpeg = binaryPathOf("ffmpeg")
) {
  const made = await firstFrameInto(path, out, THUMB_PX, ms, ffmpeg);
  return made.code === 0 && made.killed === null;
}

/** How other audio and video become playable: AAC m4a, or a looping H.264 mp4 (even sides, as H.264 needs). */
const AUDIO = {
  args: ["-vn", "-c:a", "aac", "-b:a", "64k", "-f", "mp4"],
  ext: "m4a",
  type: "audio/mp4",
};
const VIDEO = {
  args: [
    ...["-an", "-c:v", ...H264_ENCODER, "-pix_fmt", "yuv420p"],
    ...["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"],
    ...["-movflags", "+faststart", "-f", "mp4"],
  ],
  ext: "mp4",
  type: "video/mp4",
};

/** The form the phone plays: as it is, an AAC m4a for other audio, an H.264 mp4 loop for other video; none else. */
async function preparePlayableFile(
  deps: ChatFilesDeps,
  named: ChatFileNamed,
  f: ChatFile,
  path: string
) {
  if (PLAYS_AS_IS.has(f.mime)) {
    return { path, type: f.mime };
  }
  let to: typeof AUDIO | undefined;
  if (f.mime.startsWith("audio/")) {
    to = AUDIO;
  } else if (f.mime.startsWith("video/") || f.mime === "image/gif") {
    to = VIDEO;
  }
  if (!to) {
    return undefined;
  }
  const { args, ext, type } = to;
  const made = await readCachedFile(deps, named, "playable", ext, (out) =>
    ffmpegCapped(deps, path, args, out)
  );
  return made !== undefined ? { path: made, type } : undefined;
}

/**
 * The Lottie JSON entry of a `.was` (a zip), read in memory only: none past `WAS_ENTRIES` entries or `LOTTIE_MAX` bytes
 * unpacked, or with an entry name that climbs (`..`) or is absolute. No entry name is ever used as a path.
 */
function wasJsonOf(zip: Buffer): Buffer | undefined {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) {
    return undefined;
  }
  const count = zip.readUInt16LE(end + 10);
  if (count > WAS_ENTRIES) {
    return undefined;
  }
  let at = zip.readUInt32LE(end + 16);
  let total = 0;
  let picked: { method: number; offset: number; size: number } | undefined;
  for (let n = 0; n < count; n += 1) {
    if (zip.readUInt32LE(at) !== 0x02_01_4b_50) {
      return undefined;
    }
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (name.startsWith("/") || name.split(SEPARATOR).includes("..")) {
      return undefined;
    }
    total += zip.readUInt32LE(at + 24);
    if (!picked && name.endsWith(".json") && !name.endsWith("manifest.json")) {
      picked = {
        method: zip.readUInt16LE(at + 10),
        offset: zip.readUInt32LE(at + 42),
        size: zip.readUInt32LE(at + 20),
      };
    }
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (!picked || total > LOTTIE_MAX) {
    return undefined;
  }
  const local = picked.offset;
  const start =
    local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  const data = zip.subarray(start, start + picked.size);
  if (picked.method === 0) {
    return data.length <= LOTTIE_MAX ? data : undefined;
  }
  return picked.method === 8
    ? inflateRawSync(data, { maxOutputLength: LOTTIE_MAX })
    : undefined;
}

/** A Lottie sticker's JSON: a `.tgs` gunzipped, a `.was` unzipped, a `.lottie` as it is, each within its caps (the file itself too); none when it isn't a Lottie. */
async function readLottie(
  f: ChatFile,
  path: string
): Promise<string | undefined> {
  if (statSync(path).size > LOTTIE_MAX) {
    return undefined;
  }
  const ext = extname(f.name ?? path).toLowerCase();
  const bytes = Buffer.from(await Bun.file(path).bytes());
  try {
    const json =
      ext === ".was"
        ? wasJsonOf(bytes)
        : ext === ".lottie"
          ? bytes
          : gunzipSync(bytes, { maxOutputLength: LOTTIE_MAX });
    const lottie: unknown =
      json === undefined ? undefined : JSON.parse(json.toString("utf8"));
    return lottie !== null &&
      typeof lottie === "object" &&
      "layers" in lottie &&
      Array.isArray(lottie.layers)
      ? JSON.stringify(lottie)
      : undefined;
  } catch {
    // Not a Lottie, or past a cap: the phone shows the sticker's alt.
  }
  return undefined;
}

/** One served form of the file, as a path and its type; none when it can't be made. */
async function readServedChatFileForm(
  deps: ChatFilesDeps,
  named: ChatFileNamed,
  f: ChatFile,
  path: string,
  form: string
): Promise<{ path: string; type: string } | undefined> {
  if (form === "full") {
    return { path, type: f.mime || "application/octet-stream" };
  }
  if (form === "thumb") {
    const made = await readCachedFile(
      deps,
      named,
      `thumb-${THUMB_PX}`,
      "jpg",
      (out) =>
        f.mime.startsWith("video/")
          ? posterInto(path, out, deps.ffmpegMs, deps.ffmpeg)
          : deps.toJpeg(path, out, THUMB_PX)
    );
    return made !== undefined ? { path: made, type: "image/jpeg" } : undefined;
  }
  if (form === "playable") {
    return await preparePlayableFile(deps, named, f, path);
  }
  const made =
    form === "lottie"
      ? await readCachedFile(deps, named, "lottie", "json", async (out) => {
          const json = await readLottie(f, path);
          return json !== undefined && (await Bun.write(out, json)) > 0;
        })
      : undefined;
  return made !== undefined
    ? { path: made, type: "application/json" }
    : undefined;
}

/** `/chat-files/<token>`, his own app's token only (`PUBLIC_PORT_ROUTES`). */
export function chatFileRoutes(deps: ChatFilesDeps = chatFilesDepsNow) {
  return new Hono<Admitted>().get("/chat-files/:token", async (c) => {
    const named = parseChatFileToken(c.req.param("token"), deps.key);
    const file = named && fileNow(named, deps);
    if (!(named && file)) {
      return notFound();
    }
    if (!file.present) {
      return Response.json({ reason: ICLOUD }, { status: 410 });
    }
    if (file.path === undefined || file.path === "" || !existsSync(file.path)) {
      return notFound();
    }
    const served = await readServedChatFileForm(
      deps,
      named,
      file,
      file.path,
      c.req.query("form") ?? "full"
    );
    return served
      ? new Response(Bun.file(served.path), {
          headers: {
            "cache-control": "private, max-age=604800, immutable",
            "content-type": served.type,
          },
        })
      : notFound();
  });
}
