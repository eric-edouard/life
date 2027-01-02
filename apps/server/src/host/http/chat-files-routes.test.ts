import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";

import type { FilePart } from "../../core/chat-file-token";
import { chatFileTokenOf } from "../../core/chat-file-token";
import { digest } from "../../core/hash";
import type { Deletions } from "../../memory/corrections/deletions";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { toJpeg } from "../../memory/units/message-files";
import { token, verify } from "../../test-data/connector/mcp-test-harness";
import { fakeMessaging } from "../../test-data/messaging-fake";
import type { ChatFile } from "../../wire/chat-message";
import type { MessagingSource } from "../messaging/chat-fold";
import { admittedPort } from "./auth";
import type { ChatFilesDeps } from "./chat-files-routes";
import { chatFileRoutes, posterInto } from "./chat-files-routes";

// chat-files-forms-and-gone (§4.4, D10): a chat file token opens to the file its source reads now, in the form asked,
// on fixture files; what he deleted, a file gone, a token Life didn't seal, and every cap on these untrusted files.

const KEY = "11".repeat(32);
const OTHER_KEY = "22".repeat(32);
const CHAT = "33600000001@s.whatsapp.net";
const dir = mkdtempSync(join(tmpdir(), "chat-files-"));
const cache = join(dir, "cache");
const at = (name: string) => join(dir, name);
const hasTools = Bun.which("ffmpeg") !== null && Bun.which("sips") !== null;

/** A zip of `entries` (deflated), as a `.was` holds a Lottie. */
function zipOf(entries: [name: string, bytes: Buffer][]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of entries) {
    const packed = deflateRawSync(bytes);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04_03_4b_50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02_01_4b_50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    centrals.push(central, n);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06_05_4b_50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const LOTTIE = Buffer.from(JSON.stringify({ layers: [], v: "5.5.2" }));
const BIG = Buffer.alloc(11 * 1024 * 1024, 0x20);

writeFileSync(at("sticker.tgs"), gzipSync(LOTTIE));
writeFileSync(at("bomb.tgs"), gzipSync(BIG));
writeFileSync(at("broken.tgs"), gzipSync("not a lottie"));
// A good Lottie padded with zeros past the cap: gunzip ignores them, so only the size check refuses it.
writeFileSync(
  at("padded.tgs"),
  Buffer.concat([gzipSync(LOTTIE), Buffer.alloc(BIG.length)])
);
writeFileSync(
  at("sticker.was"),
  zipOf([
    ["manifest.json", Buffer.from("{}")],
    ["animations/a.json", LOTTIE],
  ])
);
writeFileSync(
  at("many.was"),
  zipOf(Array.from({ length: 21 }, (_, i) => [`a${i}.json`, LOTTIE]))
);
writeFileSync(at("huge.was"), zipOf([["a.json", BIG]]));
writeFileSync(at("climbs.was"), zipOf([["../../x.json", LOTTIE]]));
writeFileSync(at("slow-ffmpeg"), "#!/bin/sh\nexec sleep 30\n");
writeFileSync(at("failing-ffmpeg"), "#!/bin/sh\nexit 1\n");
chmodSync(at("slow-ffmpeg"), 0o755);
chmodSync(at("failing-ffmpeg"), 0o755);
// Writes 2 KB into its output (its last argument) and exits 0, as `-fs` truncates; leaves `ran` behind.
writeFileSync(
  at("big-ffmpeg"),
  `#!/bin/sh\ntouch ${at("ran")}\nfor last; do :; done\nhead -c 2048 /dev/zero > "$last"\n`
);
chmodSync(at("big-ffmpeg"), 0o755);
writeFileSync(at("big.ogg"), Buffer.alloc(4096));
if (Bun.which("ffmpeg") !== null) {
  const ff = (args: string) =>
    Bun.$`ffmpeg -loglevel error -y ${{ raw: args }}`.quiet();
  await ff(
    `-f lavfi -i color=c=blue:s=1200x800:d=1 -frames:v 1 ${at("photo.jpg")}`
  );
  await ff(
    `-f lavfi -i color=c=green:s=1280x720:d=1 -pix_fmt yuv420p ${at("clip.mov")}`
  );
  await ff(`-f lavfi -i sine=d=1 -c:a libopus ${at("note.ogg")}`);
  await ff(`-f lavfi -i sine=d=1 -c:a pcm_s16le ${at("note.caf")}`);
  await ff(
    `-f lavfi -i color=c=red:s=64x64:d=1 -c:v libvpx -f webm ${at("sticker.webm")}`
  );
}

/** Each fixture message's files, by read id and part. */
const FILES: Record<string, Partial<Record<string, ChatFile>>> = {};
const file = (
  id: string,
  part: FilePart,
  name: string,
  mime: string,
  over: Partial<ChatFile> = {}
) => {
  FILES[id] = {
    ...FILES[id],
    [JSON.stringify(part)]: {
      kind: "file",
      mime,
      name,
      path: at(name),
      present: true,
      ref: `whatsapp:${CHAT}/${id}#${name}`,
      ...over,
    },
  };
};
file("photo", { file: 0 }, "photo.jpg", "image/jpeg", { kind: "photo" });
file("photo", "preview", "photo.jpg", "image/jpeg");
file("clip", { file: 0 }, "clip.mov", "video/quicktime", { kind: "video" });
file("ogg", { file: 0 }, "note.ogg", "audio/ogg", { kind: "voice" });
file("caf", { file: 0 }, "note.caf", "audio/x-caf", { kind: "voice" });
file("big", { file: 0 }, "big.ogg", "audio/ogg", { kind: "voice" });
file("webm", "sticker", "sticker.webm", "video/webm", { kind: "sticker" });
for (const name of [
  "sticker.tgs",
  "bomb.tgs",
  "broken.tgs",
  "padded.tgs",
  "sticker.was",
  "many.was",
  "huge.was",
  "climbs.was",
]) {
  file(name, "sticker", name, "application/x-tgsticker", { kind: "sticker" });
}
file("icloud", { file: 0 }, "away.jpg", "image/jpeg", { present: false });
file("missing", { file: 0 }, "missing.jpg", "image/jpeg");
file("cut", "preview", "photo.jpg", "image/jpeg");

const wa = fakeMessaging([{ chat: CHAT, members: ["+33600000001"] }]);
const source: MessagingSource = {
  label: "WhatsApp",
  messaging: {
    ...wa.reads,
    fileOf: (_chat, id, part) =>
      FILES[id.slice(id.lastIndexOf("/") + 1)]?.[JSON.stringify(part)],
  },
  name: "whatsapp",
};

let deletions: Deletions;
let made: number;
const depsOf = (over: Partial<ChatFilesDeps> = {}): ChatFilesDeps => ({
  cacheDir: cache,
  cacheMax: 512 * 1024 * 1024,
  deletions: () => deletions,
  ffmpeg: "ffmpeg",
  ffmpegInMax: 100 * 1024 * 1024,
  ffmpegMs: 30_000,
  ffmpegOutMax: 50 * 1024 * 1024,
  key: KEY,
  sources: () => [source],
  toJpeg: (src, out, px) => {
    made += 1;
    return toJpeg(src, out, px);
  },
  ...over,
});

const idOf = (name: string) => `whatsapp:${CHAT}/${name}`;
const tokenOf = (name: string, p: FilePart, key = KEY) =>
  chatFileTokenOf({ c: CHAT, i: idOf(name), p, s: "whatsapp" }, key);

async function get(
  t: string,
  form?: string,
  deps = depsOf(),
  over: Record<string, unknown> = { agent: undefined }
) {
  const res = await admittedPort(chatFileRoutes(deps), verify).request(
    `/chat-files/${t}${form !== undefined && form !== "" ? `?form=${form}` : ""}`,
    {
      headers: { authorization: `Bearer ${await token(over)}` },
    }
  );
  const body = Buffer.from(await res.arrayBuffer());
  return { body, res };
}

beforeEach(() => {
  deletions = NO_DELETIONS;
  made = 0;
  rmSync(cache, { force: true, recursive: true });
});
afterAll(() => rmSync(dir, { force: true, recursive: true }));

/** That no answer names a Mac path. */
const expectNoPath = ({ body, res }: Awaited<ReturnType<typeof get>>) => {
  const said = body.toString("latin1") + JSON.stringify([...res.headers]);
  expect(said).not.toContain(dir);
  expect(said).not.toContain("/Users/");
};

test("messaging-his-only: /chat-files refuses an agent's token through the shared isHis", async () => {
  const { res } = await get(
    tokenOf("photo", { file: 0 }),
    "full",
    depsOf(),
    {}
  );
  expect(res.status).toBe(403);
});

test.if(hasTools)(
  "chat-files-forms-and-gone: thumb is a JPEG at most 780 px made by toJpeg, cached; full the bytes unchanged",
  async () => {
    const t = tokenOf("photo", { file: 0 });
    const thumb = await get(t, "thumb");
    expect(thumb.res.headers.get("content-type")).toBe("image/jpeg");
    expect(thumb.res.headers.get("cache-control")).toBe(
      "private, max-age=604800, immutable"
    );
    const [cached] = readdirSync(cache);
    expect(cached).toBeDefined();
    const out = join(cache, cached ?? "");
    const size = (await Bun.$`sips -g pixelWidth -g pixelHeight ${out}`.text())
      .match(/(?<=pixel(?:Width|Height): )\d+/g)
      ?.map(Number);
    expect(size).toHaveLength(2);
    expect(Math.max(...(size ?? [0]))).toBeLessThanOrEqual(780);
    expect(made).toBe(1);
    // A second thumb reads the cache and runs no converter; a fresh token (another IV) names the same file.
    await get(tokenOf("photo", { file: 0 }), "thumb");
    expect(made).toBe(1);
    const full = await get(t, "full");
    expect(
      full.body.equals(Buffer.from(await Bun.file(at("photo.jpg")).bytes()))
    ).toBe(true);
    expectNoPath(full);
    // A link preview's image serves its file.
    expect((await get(tokenOf("photo", "preview"), "full")).res.status).toBe(
      200
    );
  }
);

/** The width and height of the JPEG at `path`, by sips. */
const sizeOf = async (path: string) =>
  (await Bun.$`sips -g pixelWidth -g pixelHeight ${path}`.text())
    .match(/(?<=pixel(?:Width|Height): )\d+/g)
    ?.map(Number);

test.if(hasTools)(
  "a video's thumb is its first frame, a JPEG fitted in 780 px and cached, never a 404 (a draft's tile shows it too)",
  async () => {
    const thumb = await get(tokenOf("clip", { file: 0 }), "thumb");
    expect(thumb.res.status).toBe(200);
    expect(thumb.res.headers.get("content-type")).toBe("image/jpeg");
    expect([...thumb.body.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    const [poster] = readdirSync(cache);
    expect(await sizeOf(join(cache, poster ?? "none"))).toEqual([780, 439]);
    // A video is no photo: sips never runs on it.
    expect(made).toBe(0);
    expectNoPath(thumb);
  }
);

test("a PC without ffmpeg (or a failing one) makes no poster and leaves no file", async () => {
  const out = at("none.jpg");
  expect(await posterInto(at("clip.mov"), out, 5000, at("no-ffmpeg"))).toBe(
    false
  );
  expect(
    await posterInto(at("clip.mov"), out, 5000, at("failing-ffmpeg"))
  ).toBe(false);
  expect(existsSync(out)).toBe(false);
  const failed = await get(
    tokenOf("clip", { file: 0 }),
    "thumb",
    depsOf({ ffmpeg: at("no-ffmpeg") })
  );
  expect(failed.res.status).toBe(404);
  expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
});

test.if(hasTools)(
  "playable: the ogg and the caf become AAC m4a, the WebM sticker an mp4; a failing or slow ffmpeg answers 404",
  async () => {
    for (const name of ["ogg", "caf"]) {
      const { body, res } = await get(tokenOf(name, { file: 0 }), "playable");
      expect(res.headers.get("content-type")).toBe("audio/mp4");
      expect(body.toString("latin1", 4, 8)).toBe("ftyp");
    }
    const webm = await get(tokenOf("webm", "sticker"), "playable");
    expect(webm.res.headers.get("content-type")).toBe("video/mp4");
    expect(webm.body.toString("latin1", 4, 8)).toBe("ftyp");
    rmSync(cache, { force: true, recursive: true });
    const failing = await get(
      tokenOf("ogg", { file: 0 }),
      "playable",
      depsOf({ ffmpeg: at("failing-ffmpeg") })
    );
    expect(failing.res.status).toBe(404);
    const started = performance.now();
    const slow = await get(
      tokenOf("caf", { file: 0 }),
      "playable",
      depsOf({ ffmpeg: at("slow-ffmpeg"), ffmpegMs: 300 })
    );
    expect(slow.res.status).toBe(404);
    expect(performance.now() - started).toBeLessThan(10_000);
    // Nothing partial is kept.
    expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  }
);

test("ffmpeg-caps: an output past its cap is 404 and nothing is cached; an input past its cap is 404 and ffmpeg never runs", async () => {
  const t = tokenOf("big", { file: 0 });
  const ffmpeg = at("big-ffmpeg");
  rmSync(at("ran"), { force: true });
  const over = await get(t, "playable", depsOf({ ffmpeg, ffmpegOutMax: 1024 }));
  expect(over.res.status).toBe(404);
  expect(existsSync(at("ran"))).toBe(true);
  expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  rmSync(at("ran"), { force: true });
  const big = await get(t, "playable", depsOf({ ffmpeg, ffmpegInMax: 1024 }));
  expect(big.res.status).toBe(404);
  expect(existsSync(at("ran"))).toBe(false);
  // Under both caps the same file is served, so the 404s above are the caps'.
  expect((await get(t, "playable", depsOf({ ffmpeg }))).res.status).toBe(200);
});

test("lottie: a .tgs and a .was give their Lottie JSON; a bomb, too big a file, too many entries, too much, a climbing name or no Lottie are 404 and write nothing", async () => {
  for (const name of ["sticker.tgs", "sticker.was"]) {
    const { body, res } = await get(tokenOf(name, "sticker"), "lottie");
    expect(res.status).toBe(200);
    expect(JSON.parse(body.toString("utf8"))).toEqual(
      JSON.parse(String(LOTTIE))
    );
  }
  rmSync(cache, { force: true, recursive: true });
  for (const name of [
    "bomb.tgs",
    "broken.tgs",
    "padded.tgs",
    "many.was",
    "huge.was",
    "climbs.was",
  ]) {
    const answer = await get(tokenOf(name, "sticker"), "lottie");
    expect(answer.res.status, name).toBe(404);
    expectNoPath(answer);
  }
  expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  expect(existsSync(join(dir, "..", "x.json"))).toBe(false);
});

test("a token survives a fresh route instance with no stored state", async () => {
  const t = tokenOf("sticker.tgs", "sticker");
  expect((await get(t, "full")).res.status).toBe(200);
  expect((await get(t, "full", depsOf())).res.status).toBe(200);
});

test("gone: a message deleted from memory, a file deleted on its own, a file gone from disk are 404; a cut message's preview too; iCloud is 410", async () => {
  const t = tokenOf("photo", { file: 0 });
  deletions = {
    ...NO_DELETIONS,
    refs: new Set([`msg:whatsapp|${idOf("photo")}`]),
  };
  expect((await get(t, "full")).res.status).toBe(404);
  deletions = {
    ...NO_DELETIONS,
    refs: new Set([`file:whatsapp:${CHAT}/photo#photo.jpg`]),
  };
  expect((await get(t, "full")).res.status).toBe(404);
  deletions = NO_DELETIONS;
  expect((await get(tokenOf("missing", { file: 0 }), "full")).res.status).toBe(
    404
  );
  const icloud = await get(tokenOf("icloud", { file: 0 }), "full");
  expect(icloud.res.status).toBe(410);
  expect(JSON.parse(icloud.body.toString("utf8"))).toEqual({
    reason: "On iCloud, not on this Mac",
  });
  expect((await get(tokenOf("cut", "preview"), "full")).res.status).toBe(200);
  deletions = {
    ...NO_DELETIONS,
    cuts: new Map([
      [
        `msg:whatsapp|${idOf("cut")}`,
        [
          {
            digest: "0000000000000000",
            from: 0,
            ref: `msg:whatsapp|${idOf("cut")}`,
            to: 1,
          },
        ],
      ],
    ]),
  };
  expect((await get(tokenOf("cut", "preview"), "full")).res.status).toBe(404);
});

test("a token Life didn't seal is a 404: one flipped byte, a path, another key's", async () => {
  const t = tokenOf("photo", { file: 0 });
  const flipped = `${t.slice(0, 10)}${t[10] === "A" ? "B" : "A"}${t.slice(11)}`;
  for (const bad of [
    flipped,
    "cf_..%2F..%2Fetc",
    "cf_../../etc",
    tokenOf("photo", { file: 0 }, OTHER_KEY),
  ]) {
    const answer = await get(bad, "full");
    expect(answer.res.status, bad).toBe(404);
    expectNoPath(answer);
  }
});

test("the cache keeps under its cap, the least recently served evicted first", async () => {
  FILES["other.tgs"] = { ...FILES["sticker.tgs"] };
  const deps = depsOf({ cacheMax: 2 * LOTTIE.length + 1 });
  const cachedName = (n: string) =>
    `${digest("sha256", JSON.stringify([{ c: CHAT, i: idOf(n), p: "sticker", s: "whatsapp" }, "lottie"]), 64)}.json`;
  for (const n of ["sticker.tgs", "sticker.was", "sticker.tgs", "other.tgs"]) {
    expect((await get(tokenOf(n, "sticker"), "lottie", deps)).res.status).toBe(
      200
    );
    await Bun.sleep(10);
  }
  // The .tgs was served again after the .was: the .was went first.
  expect(readdirSync(cache).sort()).toEqual(
    [cachedName("sticker.tgs"), cachedName("other.tgs")].sort()
  );
  const total = readdirSync(cache).reduce(
    (n, f) => n + statSync(join(cache, f)).size,
    0
  );
  expect(total).toBeLessThanOrEqual(deps.cacheMax);
});
