import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exec } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";
import { LIFE_L_OUTLINE, markTransformOf, PLACEMENTS } from "./life-l";

// The Windows tray's two icons, from the brand's L (`assets/brand/life-l.svg`, placed by `scripts/gen/life-l.ts`, at its
// `MARK_SCALE`): a rounded black square with the cream L,
// and the same with the flag's dot while something needs him. Run `bun scripts/gen/tray-icons.ts` to write them again;
// the outputs are committed beside the tray (`apps/server/src/host/windows/tray*.ico`).

const ROOT = join(import.meta.dir, "../..");
const OUT = join(ROOT, "apps/server/src/host/windows");
/** The sizes Windows asks a tray icon for: the menu bar's and the taskbar's. */
const SIZES = [32, 256];

/** The brand's black, its cream text and its flag (`assets/brand/tokens.css`, the dark theme). */
const BLACK = "#000000";
const CREAM = "#fff8ea";
const FLAG = "#f0896f";

/** One icon's page: the same mark the Mac's menu bar shows (the dot top right, clear of the L's foot), on the square the tray draws. */
const svgOf = (
  dot: boolean
) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="96" fill="${BLACK}"/>
  <path d="${LIFE_L_OUTLINE}" fill="${CREAM}" transform="${markTransformOf(PLACEMENTS.tray)}"/>
  ${dot ? `<circle cx="404" cy="108" r="68" fill="${FLAG}"/>` : ""}
</svg>
`;

/** The SVG as a PNG of `size`, by rsvg-convert (the one `scripts/packaging/app.ts` already draws the brand's icons with). */
async function pngOf(drawing: string, pixels: number, folder: string) {
  const source = join(folder, "mark.svg");
  const png = join(folder, `${pixels}.png`);
  writeFileSync(source, drawing);
  const { code, stderr } = await exec([
    "rsvg-convert",
    "-f",
    "png",
    "-w",
    String(pixels),
    "-h",
    String(pixels),
    "-o",
    png,
    source,
  ]);
  if (code !== 0) {
    throw new Error(`rsvg-convert: ${stderr.trim()}`);
  }
  return readFileSync(png);
}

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

await withScratchDir("life-tray-", async (scratch) => {
  for (const [name, dot] of [
    ["tray", false],
    ["tray-broken", true],
  ] as const) {
    const svg = svgOf(dot);
    const pngs = await Promise.all(
      SIZES.map(async (size) => ({
        bytes: await pngOf(svg, size, scratch),
        size,
      }))
    );
    writeFileSync(join(OUT, `${name}.ico`), icoOf(pngs));
    console.log(`${name}.ico: ${SIZES.join(", ")} px`);
  }
});
