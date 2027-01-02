import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import svgpath from "svgpath";

import {
  LIFE_L_OUTLINE,
  MARK_SCALE,
  markFilesOf,
  markPlacementOf,
  PHONE_SYMBOL,
  pictureSourceHashOf,
  PICTURES_DRAWN_FROM,
  PLACEMENTS,
} from "./life-l";

const ROOT = join(import.meta.dir, "../..");
const GLYPH_PATH = /path: String = """\n(?<d>[^"]+?)\n\s*"""/u;
/** A Swift multi-line string's line joins (`\\` then the next line's indent). */
const SWIFT_LINE_JOIN = / \\\n\s*/gu;
const FIRST_Y = /^M[\d.]+ (?<y>[\d.]+)/u;
/** The SVG and Android drawings: all of the generated files but the phone's Swift and its symbol, whose placement is in their numbers. */
const DRAWINGS = 5;
/** The outline's box centre, in its units. */
const CENTRE = { x: 252, y: 312.5 };
const OUTLINE_HEIGHT = 625;
const DECIMALS = 1;

describe("the L mark", () => {
  test("every drawn L is fresh: `bun scripts/gen/draw-life-l.ts` after the outline, a placement or MARK_SCALE changes", async () => {
    const files = Object.entries(markFilesOf());
    const committed = await Promise.all(
      files.map(([path]) => Bun.file(join(ROOT, path)).text())
    );
    expect(committed).toStrictEqual(files.map(([, text]) => text));
  });

  test("every picture of the L is fresh: `bun scripts/gen/draw-life-l.ts` redraws the launch screen, trays, web and install icons", async () => {
    const drawnFrom = await Bun.file(join(ROOT, PICTURES_DRAWN_FROM)).text();
    expect(drawnFrom.trim()).toBe(await pictureSourceHashOf());
  });

  test("every SVG and Android L keeps the outline itself: only its placement is generated", () => {
    const drawings = Object.entries(markFilesOf()).filter(
      ([path]) => !path.endsWith(".swift") && path !== PHONE_SYMBOL
    );
    expect(drawings).toHaveLength(DRAWINGS);
    for (const [path, text] of drawings) {
      expect(text, path).toContain(`"${LIFE_L_OUTLINE}"`);
    }
  });

  test("a placement only shrinks the L about its own centre", () => {
    const full = { scale: 2, x: 100, y: 1000 };
    const small = markPlacementOf(full);
    expect(small.scale).toBeCloseTo(full.scale * MARK_SCALE);
    expect(small.x + small.scale * CENTRE.x).toBeCloseTo(
      full.x + full.scale * CENTRE.x
    );
    expect(small.y - small.scale * CENTRE.y).toBeCloseTo(
      full.y - full.scale * CENTRE.y
    );
  });

  test("the phone's Glyph(.life) is an L, not upside down: its foot is at the bottom of the 24 grid", () => {
    const { "apps/ios/LifeUI/Design/LifeLMark.swift": swift = "" } =
      markFilesOf();
    const d = String(GLYPH_PATH.exec(swift)?.groups?.d)
      .trim()
      .replace(SWIFT_LINE_JOIN, " ");
    const ys: number[] = [];
    svgpath(d).iterate((segment: (string | number)[]) => {
      const values = segment.filter((v): v is number => typeof v === "number");
      ys.push(...values.filter((_, i) => i % 2));
    });
    // The outline's first point is the foot's left end, on its baseline.
    const firstY = Number(FIRST_Y.exec(d)?.groups?.y);
    expect(firstY).toBeCloseTo(Math.max(...ys), DECIMALS);
    const { scale } = markPlacementOf(PLACEMENTS.phoneGlyph);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(
      OUTLINE_HEIGHT * scale,
      DECIMALS
    );
  });

  test("life.mark is a variable SF Symbols v3 template (Ultralight-S, Regular-S, Black-S) so ControlWidget can render it", () => {
    const svg = markFilesOf()[PHONE_SYMBOL] ?? "";
    for (const anchor of ["Ultralight-S", "Regular-S", "Black-S"]) {
      expect(svg).toContain(`id="left-margin-${anchor}"`);
      expect(svg).toContain(`id="right-margin-${anchor}"`);
      expect(svg).toMatch(
        new RegExp(`<g id="${anchor}">\\s*<path d="M[^"]+"/>\\s*</g>`, "u")
      );
    }
    expect(svg).not.toContain('id="Regular-M"');
  });
});
