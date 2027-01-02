import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { toOggOpus } from "../../voice-server/voice-notes";

// Deterministic 0.1 s mono AAC M4A fixture (avoids slow/flaky macOS `say` and extra ffmpeg synthesis).
const TINY_M4A = Buffer.from(
  [
    "AAAAHGZ0eXBNNEEgAAACAE00QSBpc29taXNvMgAAAAhmcmVlAAABW21kYXTcAExhdmM2My4xLjEwMgACmJcV2M+a9ta4ucSS",
    "1wsfT6fS+/fVVVs+U0xcePH5fKbLFx48eOXLli48eMURESEVRRFwATiM2sjaJWyVslXP89dcf/Wv3641/x4/nzxr+/v/PnjQ",
    "b/W0dEYxC6BMsIWfkDcWUcRr+Q1/L5AfSiE2Eu/whVhggqJk8XPPF9J1cYvpzscvENRRRQbgATrriu8c9/s/f2+LcTTS9Vd2",
    "Hc/vnTdmzGz+5DJ8GGf3AyfBhn94R8fAHv7kPj4Mn39y4AE6S5Lt7z1/b/y1evZw1XFXelgAAAAAwUAAAAYYHh59cAAw8Ye7",
    "iABT2h7vAAGHHh59xAAw4fwBOI2yylsjaJUM8fv54v/Xv9fOtf8b+LvQkq+08tAjnRjrfJbJWYGKzAxXKZwZludmwLruF9VQ",
    "jGHqQ/kfyH8v5Gw66zlFF8p+ARiBtHAAAAMSbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAACsRAAAEToAAQAAAQAAAAAAAAAA",
    "AAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAj10",
    "cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAEToAAAAAAAAAAAAAAAEBAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAA",
    "AAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAABE6AAAEAAABAAAAAAG1bWRpYQAAACBt",
    "ZGhkAAAAAAAAAAAAAAAAAACsRAAAFTpVxAAAAAAALWhkbHIAAAAAAAAAAHNvdW4AAAAAAAAAAAAAAABTb3VuZEhhbmRsZXIA",
    "AAABYG1pbmYAAAAQc21oZAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAABJHN0YmwAAABq",
    "c3RzZAAAAAAAAAABAAAAWm1wNGEAAAAAAAAAAQAAAAAAAAAAAAEAEAAAAACsRAAAAAAANmVzZHMAAAAAA4CAgCUAAQAEgICA",
    "F0AVAAAAAABV+QAAVfkFgICABRIIVuUABoCAgAECAAAAIHN0dHMAAAAAAAAAAgAAAAUAAAQAAAAAAQAAAToAAAAcc3RzYwAA",
    "AAAAAAABAAAAAQAAAAYAAAABAAAALHN0c3oAAAAAAAAAAAAAAAYAAABDAAAAVwAAADQAAAA3AAAASQAAAAUAAAAUc3RjbwAA",
    "AAAAAAABAAAALAAAABpzZ3BkAQAAAHJvbGwAAAACAAAAAf//AAAAHHNiZ3AAAAAAcm9sbAAAAAEAAAAGAAAAAQAAAGF1ZHRh",
    "AAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAA",
    "AQAAAABMYXZmNjMuMS4xMDI=",
  ].join(""),
  "base64"
);

// Deterministic 1-frame 16x16 video-only MP4 fixture (no audio stream).
const TINY_VIDEO_MP4 = Buffer.from(
  [
    "AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAAAhmcmVlAAAAGm1kYXQAAAGzABAHAAABthBgUYI9t+8AAAM/bW9vdgAA",
    "AGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAACgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAA",
    "AABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAmp0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAA",
    "ACgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAA",
    "ABxlbHN0AAAAAAAAAAEAAAAoAAAAAAABAAAAAAHibWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAAgBVxAAAAAAALWhk",
    "bHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABjW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRk",
    "aW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAU1zdGJsAAAA6XN0c2QAAAAAAAAAAQAAANltcDR2AAAAAAAAAAEA",
    "AAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABEkxhdmM2My4xLjEwMiBtcGVnNAAAAAAAAAAAAAAAAAAAGP//AAAA",
    "X2VzZHMAAAAAA4CAgE4AAQAEgICAQCARAAAAAAMNQAAADhAFgICALgAAAbABAAABtYkTAAABAAAAASAAxI2IAM0AhAIUYwAA",
    "AbJMYXZjNjMuMS4xMDIGgICAAQIAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAMNQAAADhAAAAAYc3R0cwAAAAAAAAAB",
    "AAAAAQAAAgAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAFHN0c3oAAAAAAAAAEgAAAAEAAAAUc3RjbwAAAAAAAAAB",
    "AAAALAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRv",
    "bwAAABxkYXRhAAAAAQAAAABMYXZmNjMuMS4xMDI=",
  ].join(""),
  "base64"
);

test.skipIf(Bun.which("ffmpeg") === null)(
  "a voice note that is not Ogg Opus (a bridge's M4A) is made Ogg Opus; an Ogg one passes as it is",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-note-"));
    try {
      const m4a = join(dir, "note.m4a");
      await Bun.write(m4a, TINY_M4A);
      const ogg = await toOggOpus(m4a, "audio/mp4");
      const text = new TextDecoder("latin1").decode(ogg ?? undefined);
      expect(text.startsWith("OggS")).toBe(true);
      expect(text).toContain("OpusHead");
      const again = join(dir, "again.ogg");
      await Bun.write(again, ogg ?? "");
      expect(await toOggOpus(again, "audio/ogg")).toEqual(ogg);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

test.skipIf(Bun.which("ffmpeg") === null)(
  "a file with no audio (not media, or a video stream only) is null, never asked again",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-note-"));
    try {
      const fake = join(dir, "note.m4a");
      await Bun.write(fake, "not audio at all");
      expect(await toOggOpus(fake, "audio/mp4")).toBeNull();
      const video = join(dir, "video.m4a");
      await Bun.write(video, TINY_VIDEO_MP4);
      expect(await toOggOpus(video, "audio/mp4")).toBeNull();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
