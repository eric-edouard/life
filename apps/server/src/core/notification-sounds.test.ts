import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  keepSound,
  listNotificationSounds,
  notificationSoundPathOf,
} from "./notification-sounds";

const DIR = mkdtempSync(join(tmpdir(), "life-sounds-test-"));
const HERE = { canReadFiles: true };
const AWAY = { canReadFiles: false };

function file(name: string, bytes: Uint8Array | string) {
  const path = join(DIR, name);
  writeFileSync(path, bytes);
  return path;
}

/** A mono 16-bit wav: `seconds` of a tone, `peak` its loudness. */
function wav(name: string, seconds: number, peak = 8000, rate = 8000) {
  const data = Buffer.alloc(Math.round(seconds * rate) * 2);
  for (let i = 0; i < data.length / 2; i += 1) {
    data.writeInt16LE(Math.round(peak * Math.sin(i / 3)), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return file(name, Buffer.concat([head, data]));
}

const refusalOf = (input: string, may = HERE): Promise<string> =>
  keepSound(input, may).then(() => "kept", String);

test("Life ships sounds, found by name in any case or by id", async () => {
  const names = new Set(listNotificationSounds().map((s) => s.name));
  for (const shipped of ["Chime", "Drop", "Glass", "Knock", "Marimba"]) {
    expect(names.has(shipped)).toBe(true);
  }
  const id = await keepSound("marimba", AWAY);
  expect(id).toMatch(/^snd_[0-9a-f]{16}$/);
  expect(await keepSound(id, AWAY)).toBe(id);
  expect(notificationSoundPathOf(id)).toEndWith("Marimba.wav");
  expect(await keepSound("default", AWAY)).toBe("default");
});

test("an agent on this computer brings a file, kept once under its name", async () => {
  const path = wav("Cat meow.wav", 1);
  const id = await keepSound(path, HERE);
  expect(await keepSound(path, HERE)).toBe(id);
  expect(listNotificationSounds().filter((s) => s.id === id)).toEqual([
    { id, name: "Cat meow" },
  ]);
  expect(readFileSync(notificationSoundPathOf(id) ?? "")).toEqual(
    readFileSync(path)
  );
  // Another sound under a taken name gets a number, so a name always means one sound.
  mkdirSync(join(DIR, "again"), { recursive: true });
  const other = await keepSound(wav("again/cat meow.wav", 2), HERE);
  expect(listNotificationSounds().find((s) => s.id === other)?.name).toBe(
    "cat meow 2"
  );
});

test("an app or a connected assistant names a sound, never a file", async () => {
  // An assistant elsewhere learns who can add one, and never tries the file again.
  expect(await refusalOf(wav("mine.wav", 1), AWAY)).toMatch(
    /no sound ".*mine\.wav"\. Sounds: default, .*Marimba.*ask_life/
  );
  expect(await refusalOf("Trumpet")).toMatch(
    /no sound "Trumpet"\. Sounds: default, .*Marimba.*absolute path/
  );
  expect(await refusalOf("relative.wav")).toContain("no sound");
});

test("a file no phone could play is refused with what was measured", async () => {
  expect(await refusalOf(wav("long.wav", 30))).toContain("30 seconds or more");
  expect(await refusalOf(wav("silent.wav", 1.5, 20))).toContain(
    "silent (1.5 s"
  );
  expect(await refusalOf(wav("empty.wav", 0))).toContain("silent");
  expect(await refusalOf(join(DIR, "none.wav"))).toContain("no file");
  expect(await refusalOf(DIR)).toContain("no file");
  expect(await refusalOf(file("big.wav", Buffer.alloc(10_000_001)))).toContain(
    "10.0 MB"
  );
  expect(await refusalOf(wav("almost.wav", 29.9))).toBe("kept");
});

test.skipIf(process.platform === "win32")(
  "a pipe is refused, never waited on",
  async () => {
    const pipe = join(DIR, "pipe.wav");
    Bun.spawnSync(["mkfifo", pipe]);
    expect(await refusalOf(pipe)).toContain("no file");
  }
);

test.skipIf((Bun.which("ffmpeg") ?? Bun.which("afconvert")) === null)(
  "other audio is converted; text and a playlist naming a real sound are no audio",
  async () => {
    const id = await keepSound(wav("fast.wav", 1, 8000, 96_000), HERE);
    const kept = readFileSync(notificationSoundPathOf(id) ?? "");
    expect(kept.readUInt32LE(24)).toBe(44_100);
    const real = wav("real.wav", 1);
    for (const path of [
      file("words.wav", "not audio at all"),
      file("list.m3u8", `#EXTM3U\n#EXTINF:1,\n${real}\n`),
      file("concat.txt", `ffconcat version 1.0\nfile '${real}'\n`),
    ]) {
      expect(await refusalOf(path)).toContain("no audio");
    }
    // A small file that converts to a large one: ten minutes of 8-bit audio are stopped early and called too long.
    const small = Buffer.from(readFileSync(wav("small.wav", 300)));
    small.writeUInt32LE(8000, 28);
    small.writeUInt16LE(1, 32);
    small.writeUInt16LE(8, 34);
    expect(await refusalOf(file("small.wav", small))).toContain(
      "30 seconds or more"
    );
  }
);

test("only an id names a file", () => {
  expect(notificationSoundPathOf("../index.json")).toBeUndefined();
  expect(notificationSoundPathOf("snd_0000000000000000")).toBeUndefined();
  expect(notificationSoundPathOf("default")).toBeUndefined();
});
