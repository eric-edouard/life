import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { resolveBinary } from "../../core/proc";
import { ffmpegInto } from "../../voice-server/voice-notes";
import { readMediaFacts } from "./media-facts";

test.skipIf(WINDOWS)(
  "a received file is opened with local files alone allowed, said before the input",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "life-ffmpeg-args-"));
    try {
      const fake = join(dir, "ffmpeg");
      const said = join(dir, "said");
      writeFileSync(fake, `#!/bin/sh\necho "$*" >> "${said}"\n`, {
        mode: 0o755,
      });
      const received = join(dir, "clip.mp4");
      writeFileSync(received, "#EXTM3U");
      await ffmpegInto(received, ["-vn"], join(dir, "out.ogg"), 5000, fake);
      await readMediaFacts({ mime: "video/mp4", path: received }, fake, 5000);
      const calls = (await Bun.file(said).text()).trim().split("\n");
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call).toContain(`-protocol_whitelist file -i ${received}`);
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

test.if(resolveBinary("ffmpeg") !== null)(
  "a playlist sent as a video never reaches the address it names",
  async () => {
    let asked = 0;
    const server = Bun.serve({
      fetch: () => {
        asked += 1;
        return new Response("");
      },
      hostname: "127.0.0.1",
      port: 0,
    });
    const dir = mkdtempSync(join(tmpdir(), "life-playlist-"));
    try {
      const received = join(dir, "clip.m3u8");
      const segment = `http://127.0.0.1:${server.port}/a.ts`;
      writeFileSync(
        received,
        `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${segment}\n#EXT-X-ENDLIST\n`
      );
      const made = await ffmpegInto(received, [], join(dir, "o.mp4"), 5000);
      expect(made.code).not.toBe(0);
      expect(asked).toBe(0);
    } finally {
      await server.stop(true);
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
