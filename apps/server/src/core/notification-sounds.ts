import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join } from "node:path";

import { readJson, readJsonIfThere, writeJson, writeWhole } from "./files";
import { sha256Hex } from "./hash";
import { oneAtATimeAcross } from "./lock";
import type { NotificationSound } from "./notification-sound";
import { DEFAULT_SOUND, SOUND_ID } from "./notification-sound";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "./paths";
import { exec, resolveBinary } from "./proc";
import { notDone } from "./refused";

// Notification sounds (glossary): what a notification of Life's can play. Each is a 16-bit PCM wav named by its bytes, so
// an id never changes meaning and a phone keeps its copy for good. Life ships a few (`assets/notification-sounds`); an
// agent brings any other as an audio file, checked and copied here. Which one a notification plays is chosen elsewhere:
// chat marks, `phone.notificationSounds`, a card, a reminder.

const SHIPPED_DIR = join(LIFE_CODE_DIR, "assets", "notification-sounds");
export const NOTIFICATION_SOUNDS_DIR = join(
  LIFE_STATE_DIR,
  "notification-sounds"
);
const INDEX = join(NOTIFICATION_SOUNDS_DIR, "index.json");
const inSoundsTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "notification-sounds.lock")
);

/** iOS plays its default sound in place of one this long. */
const MAX_SECONDS = 30;
const MAX_BYTES = 10_000_000;
const CONVERT_MS = 20_000;
/** Under this share of full scale (-50 dB) nothing is heard. */
const SILENT_PEAK = 0.003;
const NAME_MAX = 60;

const idOf = (wav: Uint8Array) => `snd_${sha256Hex(wav).slice(0, 16)}`;

let shipped: { id: string; name: string; path: string }[] | undefined;
const shippedSounds = () =>
  (shipped ??= readdirSync(SHIPPED_DIR)
    .filter((f) => f.endsWith(".wav"))
    .sort()
    .map((f) => {
      const path = join(SHIPPED_DIR, f);
      return { id: idOf(readFileSync(path)), name: basename(f, ".wav"), path };
    }));

const keptPathOf = (id: string) => join(NOTIFICATION_SOUNDS_DIR, `${id}.wav`);
const readIndex = () => readJson<Record<string, string>>(INDEX) ?? {};

/** Every sound a notification can play, by id and name: Life's own, then those kept since. */
export const listNotificationSounds = (): { id: string; name: string }[] => [
  ...shippedSounds().map(({ id, name }) => ({ id, name })),
  ...Object.entries(readIndex()).map(([id, name]) => ({ id, name })),
];

/** The file of sound `id`; none when Life has no such sound. */
export function notificationSoundPathOf(id: string) {
  if (!SOUND_ID.test(id)) {
    return undefined;
  }
  const path = shippedSounds().find((s) => s.id === id)?.path ?? keptPathOf(id);
  return existsSync(path) ? path : undefined;
}

/** The samples of a 16-bit PCM wav with one or two channels; none for any other file. */
function readPcm(file: Buffer) {
  if (
    file.length < 12 ||
    file.toString("latin1", 0, 4) !== "RIFF" ||
    file.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return undefined;
  }
  let format: { channels: number; rate: number } | undefined;
  for (let at = 12; at + 8 <= file.length;) {
    const chunk = file.toString("latin1", at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const body = file.subarray(at + 8, at + 8 + size);
    if (chunk === "fmt ") {
      if (body.length < 16) {
        return undefined;
      }
      const channels = body.readUInt16LE(2);
      const rate = body.readUInt32LE(4);
      const isPlain =
        body.readUInt16LE(0) === 1 && body.readUInt16LE(14) === 16;
      if (
        !isPlain ||
        channels < 1 ||
        channels > 2 ||
        rate < 8000 ||
        rate > 48_000
      ) {
        return undefined;
      }
      format = { channels, rate };
    } else if (chunk === "data") {
      return (
        format && {
          ...format,
          data: body.subarray(
            0,
            body.length - (body.length % (2 * format.channels))
          ),
        }
      );
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** A wav of those samples and nothing else: no tag of the file it came from is kept. */
function wavOf({
  channels,
  data,
  rate,
}: NonNullable<ReturnType<typeof readPcm>>) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** Audio containers alone: a playlist would have ffmpeg open what it names. */
const CONTAINERS = "wav,w64,aiff,caf,mp3,aac,flac,ogg,mov,matroska,amr";

/** A converted file larger than this is too long: a second past the limit, with room for its header. */
const CONVERTED_MAX = (MAX_SECONDS + 1) * 44_100 * 2 + 65_536;

const tooLong = () =>
  notDone(
    `that sound lasts ${MAX_SECONDS} seconds or more, and a phone plays its default in place of one that long: make it shorter.`
  );

/** `bytes` as mono 16-bit PCM, by ffmpeg, else macOS's afconvert; none when it is no audio they read. */
async function convertToPcm(bytes: Uint8Array, extension: string) {
  const ffmpeg = resolveBinary("ffmpeg");
  const afconvert = resolveBinary("afconvert");
  if (ffmpeg === null && afconvert === null) {
    throw notDone(
      "this computer can't convert audio (no ffmpeg or afconvert): give a 16-bit PCM wav."
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "life-sound-"));
  try {
    const from = join(
      dir,
      `in${/^\.\w{1,5}$/.test(extension) ? extension : ""}`
    );
    const to = join(dir, "out.wav");
    writeFileSync(from, bytes);
    const command =
      ffmpeg === null
        ? [
            // afconvert can't be told to stop at a length: the shell stops it a few MB in (blocks of 512 or 1024 bytes).
            ...[
              "/bin/sh",
              "-c",
              'ulimit -f 8192; exec "$0" "$@"',
              afconvert ?? "",
            ],
            ...["-f", "WAVE", "-d", "LEI16@44100", "-c", "1", from, to],
          ]
        : [
            ...[ffmpeg, "-nostdin", "-loglevel", "error"],
            ...["-protocol_whitelist", "file", "-format_whitelist", CONTAINERS],
            // One second past the limit is enough to know it is too long.
            ...["-i", from, "-t", String(MAX_SECONDS + 1), "-vn", "-ac", "1"],
            ...["-ar", "44100", "-c:a", "pcm_s16le", "-f", "wav", to],
          ];
    const made = await exec(command, { timeout: CONVERT_MS });
    const size = statSync(to, { throwIfNoEntry: false })?.size ?? 0;
    if (size > CONVERTED_MAX) {
      throw tooLong();
    }
    return made.code === 0 && size > 0 ? readPcm(readFileSync(to)) : undefined;
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** The audio file at `path` as a wav a notification can play, refused with what was measured. */
async function readSoundFile(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  // Checked before it is opened: a pipe would hold the read for good.
  if (stat?.isFile() !== true) {
    throw notDone(`there is no file at ${path}.`);
  }
  if (stat.size > MAX_BYTES) {
    throw notDone(
      `that file is ${(stat.size / 1_000_000).toFixed(1)} MB; a sound's file is at most ${MAX_BYTES / 1_000_000} MB.`
    );
  }
  const bytes = readFileSync(path);
  const pcm = readPcm(bytes) ?? (await convertToPcm(bytes, extname(path)));
  if (!pcm) {
    throw notDone("that file holds no audio Life can read.");
  }
  const seconds = pcm.data.length / 2 / pcm.channels / pcm.rate;
  if (seconds >= MAX_SECONDS) {
    throw tooLong();
  }
  let peak = 0;
  for (let at = 0; at < pcm.data.length; at += 2) {
    peak = Math.max(peak, Math.abs(pcm.data.readInt16LE(at)));
  }
  if (peak / 32_768 < SILENT_PEAK) {
    throw notDone(
      `that sound is silent (${seconds.toFixed(1)} s, peak ${((100 * peak) / 32_768).toFixed(1)}% of full loudness).`
    );
  }
  return wavOf(pcm);
}

/** `wanted`, or with a number after it when another sound has that name. */
function freeNameOf(wanted: string) {
  const taken = new Set([
    DEFAULT_SOUND,
    ...listNotificationSounds().map((s) => s.name.toLowerCase()),
  ]);
  let name = wanted;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
    name = `${wanted} ${n}`;
  }
  return name;
}

/**
 * The sound `input` means (`SoundInput`), as Life stores it. `canReadFiles`: the caller works on this computer, so it may
 * bring an audio file by its path, which Life checks and copies; his apps and a connected assistant may not.
 */
export async function keepSound(
  input: string,
  { canReadFiles }: { canReadFiles: boolean }
): Promise<NotificationSound> {
  if (input === DEFAULT_SOUND) {
    return input;
  }
  const sounds = listNotificationSounds();
  const known =
    sounds.find((s) => s.id === input) ??
    sounds.find((s) => s.name.toLowerCase() === input.toLowerCase());
  if (known) {
    return known.id;
  }
  if (!canReadFiles || !isAbsolute(input)) {
    throw notDone(
      `no sound "${input}". Sounds: ${[DEFAULT_SOUND, ...sounds.map((s) => s.name)].join(", ")}${canReadFiles ? "; or give the absolute path of an audio file" : ". Only an agent on Life's computer can add one: `ask_life` for it"}.`
    );
  }
  const wav = await readSoundFile(input);
  const id = idOf(wav);
  return await inSoundsTurn(() => {
    if (notificationSoundPathOf(id) === undefined) {
      mkdirSync(NOTIFICATION_SOUNDS_DIR, { recursive: true });
      const wanted =
        basename(input, extname(input)).trim().slice(0, NAME_MAX) || "Sound";
      const name = freeNameOf(wanted);
      // An index that can't be read stops here, before a write would drop every name in it.
      const index = readJsonIfThere<Record<string, string>>(INDEX);
      writeWhole(keptPathOf(id), wav);
      writeJson(INDEX, { ...index, [id]: name });
    }
    return Promise.resolve(id);
  });
}
