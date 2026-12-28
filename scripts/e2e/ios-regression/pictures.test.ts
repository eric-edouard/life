import { describe, expect, test as it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../../shared/test-workspace";
import { OWNERSHIP_MARKER } from "./capture";
import { comparePictureDirs } from "./compare";
import { decodePng, diffPngs, encodePng } from "./pictures";

const solidPng = (
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Uint8Array => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = rgba[0];
    data[i * 4 + 1] = rgba[1];
    data[i * 4 + 2] = rgba[2];
    data[i * 4 + 3] = rgba[3];
  }
  return encodePng(width, height, data);
};

describe("pictures PNG diff", () => {
  it("round-trips RGBA images and reports zero diff for identical PNGs", () => {
    const png = solidPng(8, 6, [12, 34, 56, 255]);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(8);
    expect(decoded.height).toBe(6);
    expect(decoded.rgba[0]).toBe(12);
    expect(decoded.rgba[1]).toBe(34);
    expect(decoded.rgba[2]).toBe(56);

    const diff = diffPngs(png, png);
    expect(diff.equal).toBe(true);
    expect(diff.diffPixels).toBe(0);
    expect(diff.diffPng).toBeUndefined();
  });

  it("detects a single changed pixel and renders a magenta diff PNG", () => {
    const baseData = new Uint8Array(4 * 4 * 4).fill(20);
    const headData = new Uint8Array(baseData);
    // Change pixel (2, 1)
    const idx = (1 * 4 + 2) * 4;
    headData[idx] = 200;
    const diff = diffPngs(encodePng(4, 4, baseData), encodePng(4, 4, headData));
    expect(diff.equal).toBe(false);
    expect(diff.diffPixels).toBe(1);
    expect(diff.maxChannelDelta).toBe(180);
    expect(diff.diffPng).toBeDefined();
    const diffDecoded = decodePng(diff.diffPng ?? new Uint8Array());
    expect(diffDecoded.rgba[idx]).toBe(255);
    expect(diffDecoded.rgba[idx + 1]).toBe(0);
    expect(diffDecoded.rgba[idx + 2]).toBe(180);
  });

  it("ignores pixels inside named mask rectangles but catches adjacent content outside them", () => {
    const baseData = new Uint8Array(10 * 10 * 4).fill(10);
    const insideOnly = new Uint8Array(baseData);
    const mask = {
      height: 2,
      reason: "animated spinner",
      width: 2,
      x: 2,
      y: 1,
    };
    const insideIdx = (2 * 10 + 3) * 4;
    insideOnly[insideIdx] = 250;
    const maskedDiff = diffPngs(
      encodePng(10, 10, baseData),
      encodePng(10, 10, insideOnly),
      [mask]
    );
    expect(maskedDiff.equal).toBe(true);
    expect(maskedDiff.diffPixels).toBe(0);

    // A pixel right next to the tight spinner mask (x=4, y=2) must still be caught.
    const adjacent = new Uint8Array(insideOnly);
    const outsideIdx = (2 * 10 + 4) * 4;
    adjacent[outsideIdx] = 250;
    const adjacentDiff = diffPngs(
      encodePng(10, 10, baseData),
      encodePng(10, 10, adjacent),
      [mask]
    );
    expect(adjacentDiff.equal).toBe(false);
    expect(adjacentDiff.diffPixels).toBe(1);
    expect(adjacentDiff.diffBounds).toStrictEqual({
      height: 1,
      width: 1,
      x: 4,
      y: 2,
    });
  });

  it("flags dimension changes, missing expected screens on both sides, and clears stale diffs", () => {
    const sizeDiff = diffPngs(
      solidPng(4, 4, [0, 0, 0, 255]),
      solidPng(4, 5, [0, 0, 0, 255])
    );
    expect(sizeDiff.equal).toBe(false);
    expect(sizeDiff.sizeChanged).toBe(true);

    using dir = testWorkspace();
    const baseDir = join(dir.path, "base");
    const headDir = join(dir.path, "head");
    const diffsDir = join(dir.path, "diffs");
    mkdirSync(baseDir, { recursive: true });
    mkdirSync(headDir, { recursive: true });
    mkdirSync(diffsDir, { recursive: true });
    writeFileSync(join(dir.path, OWNERSHIP_MARKER), "ios-regression\n");
    writeFileSync(join(diffsDir, "stale.png"), solidPng(2, 2, [0, 0, 0, 255]));
    const a = solidPng(4, 4, [10, 10, 10, 255]);
    const b = solidPng(4, 4, [10, 10, 11, 255]);
    writeFileSync(join(baseDir, "same.png"), a);
    writeFileSync(join(headDir, "same.png"), a);
    writeFileSync(join(baseDir, "changed.png"), a);
    writeFileSync(join(headDir, "changed.png"), b);
    writeFileSync(join(baseDir, "removed.png"), a);
    writeFileSync(join(headDir, "added.png"), a);

    const results = comparePictureDirs(baseDir, headDir, diffsDir, {}, 0, [
      "same",
      "missing-everywhere",
    ]);
    expect(
      results.map((r) => [r.name, r.equal, r.missingOn ?? null])
    ).toStrictEqual([
      ["added", false, "base"],
      ["changed", false, null],
      ["missing-everywhere", false, "both"],
      ["removed", false, "head"],
      ["same", true, null],
    ]);
    expect(existsSync(join(diffsDir, "changed.png"))).toBe(true);
    expect(existsSync(join(diffsDir, "same.png"))).toBe(false);
    expect(existsSync(join(diffsDir, "stale.png"))).toBe(false);
  });
});
