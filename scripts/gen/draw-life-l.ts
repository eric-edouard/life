import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { exec } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";
import {
  ICON_DOCUMENT,
  markFilesOf,
  pictureDrawingsOf,
  PICTURES_DRAWN_FROM,
  pictureSourceHashOf,
} from "./life-l";

// Draws Life's L again everywhere, after `--mark-scale` (`assets/brand/tokens.css`), the outline
// (`assets/brand/life-l.svg`) or a placement (`life-l.ts`) changes: `bun scripts/gen/draw-life-l.ts`, on a Mac with
// Xcode, `rsvg-convert` and `magick` (Homebrew's librsvg and imagemagick). Every place is listed in
// assets/brand/README.md.

const ROOT = join(import.meta.dir, "../..");
const LAUNCH = "apps/ios/Life/Marks.xcassets/LaunchL.imageset";
const TRAY = "apps/server/src/host/windows";
/** The sizes Windows asks a tray icon for: the menu bar's and the taskbar's. */
const TRAY_SIZES = [32, 256];
/** The launch screen's L, in points. */
const LAUNCH_POINTS = { height: 52, width: 41 };
/** The icon document's art, and the part of it the install page shows: inside the glass rim. */
const ART = 1024;
const ART_INSIDE_RIM = 944;
/** The icon's own gradient (`icon.json`), under the corners the art leaves clear: the page's mask is not the art's. */
const CORNERS = "gradient:rgb(23,24,28)-rgb(7,8,10)";

const run = async (command: string[]): Promise<void> => {
  const { code, stderr } = await exec(command);
  if (code !== 0) {
    throw new Error(`${command[0]}: ${stderr.trim()}`);
  }
};

const write = (path: string, contents: string | Buffer): void => {
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  writeFileSync(join(ROOT, path), contents);
};

/**
 * The PNGs as one `.ico`: its header, one directory entry each, then the PNGs themselves (Vista on reads them).
 */
function icoOf(pngs: { bytes: Buffer; size: number }[]) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // An icon, not a cursor.
  header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + pngs.length * 16;
  const entries = pngs.map(({ bytes, size }) => {
    const entry = Buffer.alloc(16);
    // 0 stands for 256 in an entry's one-byte width and height.
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits a pixel
    entry.writeUInt32LE(bytes.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += bytes.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.bytes)]);
}

// The text copies first: the install page's icon is rendered from the iPhone's glyph layer.
for (const [path, text] of Object.entries(markFilesOf())) {
  write(path, text);
}

await withScratchDir("life-l-", async (scratch) => {
  const drawings = await pictureDrawingsOf();
  const pngOf = async (
    name: keyof typeof drawings,
    width: number,
    height = width
  ): Promise<Buffer> => {
    const svg = join(scratch, `${name}.svg`);
    const png = join(scratch, `${name}-${width}.png`);
    writeFileSync(svg, drawings[name]);
    await run([
      "rsvg-convert",
      "-w",
      String(width),
      "-h",
      String(height),
      "-o",
      png,
      svg,
    ]);
    return readFileSync(png);
  };

  for (const [path, name] of [
    [`${TRAY}/tray.ico`, "tray"],
    [`${TRAY}/tray-broken.ico`, "trayBroken"],
  ] as const) {
    const pngs: { bytes: Buffer; size: number }[] = [];
    for (const size of TRAY_SIZES) {
      pngs.push({ bytes: await pngOf(name, size), size });
    }
    write(path, icoOf(pngs));
  }
  for (const scale of [2, 3]) {
    for (const [theme, name] of [
      ["dark", "launchDark"],
      ["light", "launchLight"],
    ] as const) {
      write(
        `${LAUNCH}/launch-l-${theme}@${scale}x.png`,
        await pngOf(
          name,
          LAUNCH_POINTS.width * scale,
          LAUNCH_POINTS.height * scale
        )
      );
    }
  }
  write("assets/icon/icon-512.png", await pngOf("icon", 512));
  for (const [file, size] of [
    ["apple-touch-icon", 180],
    ["icon-192", 192],
    ["icon-512", 512],
  ] as const) {
    write(`apps/design/public/${file}.png`, await pngOf("webApp", size));
  }

  // The install page's icon: the iPhone's own, glass and all, as Icon Composer renders it.
  const { stdout: developer } = await exec(["xcode-select", "-p"]);
  const art = join(scratch, "art.png");
  await run([
    join(
      developer.trim(),
      "../Applications/Icon Composer.app/Contents/Executables/ictool"
    ),
    join(ROOT, ICON_DOCUMENT),
    "--export-image",
    "--output-file",
    art,
    "--platform",
    "iOS",
    "--rendition",
    "Default",
    "--width",
    String(ART),
    "--height",
    String(ART),
    "--scale",
    "1",
  ]);
  for (const size of [180, 512]) {
    await run([
      "magick",
      "-size",
      `${ART}x${ART}`,
      CORNERS,
      art,
      "-composite",
      "-gravity",
      "center",
      "-crop",
      `${ART_INSIDE_RIM}x${ART_INSIDE_RIM}+0+0`,
      "+repage",
      "-alpha",
      "off",
      "-resize",
      `${size}x${size}`,
      "-depth",
      "8",
      "-strip",
      join(ROOT, `assets/brand/app-icon-${size}.png`),
    ]);
  }
  write(PICTURES_DRAWN_FROM, `${await pictureSourceHashOf()}\n`);
});
