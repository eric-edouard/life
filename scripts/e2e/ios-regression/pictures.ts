import { deflateSync, inflateSync } from "node:zlib";

// Zero-dependency 8-bit PNG decoder, encoder and pixel diff with rectangular masks.

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export interface RgbaImage {
  height: number;
  rgba: Uint8Array;
  width: number;
}

export interface MaskRect {
  height: number;
  reason: string;
  width: number;
  x: number;
  y: number;
}

export interface DiffBounds {
  height: number;
  width: number;
  x: number;
  y: number;
}

export interface PngDiffResult {
  afterSize: { height: number; width: number };
  beforeSize: { height: number; width: number };
  diffBounds?: DiffBounds;
  diffPixels: number;
  diffPng?: Uint8Array;
  equal: boolean;
  maxChannelDelta: number;
  sizeChanged: boolean;
  totalPixels: number;
}

const crc32 = (bytes: Uint8Array): number => Bun.hash.crc32(bytes);

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
};

const channelsForColorType = (colorType: number): number => {
  switch (colorType) {
    case 0:
      return 1;
    case 2:
      return 3;
    case 4:
      return 2;
    case 6:
      return 4;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
};

/** Decodes an 8-bit non-interlaced PNG (grayscale, RGB, RGBA) into packed RGBA bytes. */
export const decodePng = (bytes: Uint8Array): RgbaImage => {
  if (bytes.length < 8) {
    throw new Error("Invalid PNG: too short");
  }
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error("Invalid PNG signature");
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Uint8Array[] = [];

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    if (type === "IHDR") {
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      bitDepth = bytes[dataStart + 8] ?? 0;
      colorType = bytes[dataStart + 9] ?? 0;
      const interlace = bytes[dataStart + 12] ?? 0;
      if (bitDepth !== 8 || interlace !== 0) {
        throw new Error(
          `Unsupported PNG format: bitDepth=${bitDepth} interlace=${interlace}`
        );
      }
    } else if (type === "IDAT") {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width === 0 || height === 0 || idatChunks.length === 0) {
    throw new Error("Invalid PNG: missing IHDR or IDAT");
  }
  const channels = channelsForColorType(colorType);
  const raw = new Uint8Array(inflateSync(Buffer.concat(idatChunks)));
  const stride = width * channels;
  const unfiltered = new Uint8Array(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[rowIn + x] ?? 0;
      const left = x >= channels ? (unfiltered[rowOut + x - channels] ?? 0) : 0;
      const up = y > 0 ? (unfiltered[rowOut - stride + x] ?? 0) : 0;
      const upLeft =
        y > 0 && x >= channels
          ? (unfiltered[rowOut - stride + x - channels] ?? 0)
          : 0;
      let recon = value;
      if (filter === 1) {
        recon = (value + left) % 256;
      } else if (filter === 2) {
        recon = (value + up) % 256;
      } else if (filter === 3) {
        recon = (value + Math.floor((left + up) / 2)) % 256;
      } else if (filter === 4) {
        recon = (value + paeth(left, up, upLeft)) % 256;
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter: ${filter}`);
      }
      unfiltered[rowOut + x] = recon;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const src = i * channels;
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = unfiltered[src] ?? 0;
      rgba[dst + 1] = unfiltered[src + 1] ?? 0;
      rgba[dst + 2] = unfiltered[src + 2] ?? 0;
      rgba[dst + 3] = unfiltered[src + 3] ?? 255;
    } else if (colorType === 2) {
      rgba[dst] = unfiltered[src] ?? 0;
      rgba[dst + 1] = unfiltered[src + 1] ?? 0;
      rgba[dst + 2] = unfiltered[src + 2] ?? 0;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const gray = unfiltered[src] ?? 0;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = unfiltered[src + 1] ?? 255;
    } else {
      const gray = unfiltered[src] ?? 0;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = 255;
    }
  }
  return { height, rgba, width };
};

const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

/** Encodes packed RGBA bytes as a standard 8-bit PNG. */
export const encodePng = (
  width: number,
  height: number,
  rgba: Uint8Array
): Uint8Array => {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const compressed = new Uint8Array(deflateSync(raw));
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", new Uint8Array(0)),
  ]);
};

const isMasked = (x: number, y: number, masks: readonly MaskRect[]): boolean =>
  masks.some(
    (m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height
  );

/**
 * Compares two PNGs pixel-for-pixel, skipping any `masks` and per-channel deltas `<= channelTolerance`
 * (defaults to 0; callers may pass 2 to ignore Liquid Glass 1–2/255 GPU dithering).
 */
export const diffPngs = (
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
  masks: readonly MaskRect[] = [],
  channelTolerance = 0
): PngDiffResult => {
  const before = decodePng(beforeBytes);
  const after = decodePng(afterBytes);
  const beforeSize = { height: before.height, width: before.width };
  const afterSize = { height: after.height, width: after.width };
  if (before.width !== after.width || before.height !== after.height) {
    const totalPixels = Math.max(
      before.width * before.height,
      after.width * after.height
    );
    return {
      afterSize,
      beforeSize,
      diffPixels: totalPixels,
      equal: false,
      maxChannelDelta: 255,
      sizeChanged: true,
      totalPixels,
    };
  }

  const { width, height } = before;
  const totalPixels = width * height;
  let diffPixels = 0;
  let maxChannelDelta = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let diffRgba: Uint8Array | undefined;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (masks.length > 0 && isMasked(x, y, masks)) {
        continue;
      }
      const idx = (y * width + x) * 4;
      const dr = Math.abs((before.rgba[idx] ?? 0) - (after.rgba[idx] ?? 0));
      const dg = Math.abs(
        (before.rgba[idx + 1] ?? 0) - (after.rgba[idx + 1] ?? 0)
      );
      const db = Math.abs(
        (before.rgba[idx + 2] ?? 0) - (after.rgba[idx + 2] ?? 0)
      );
      const da = Math.abs(
        (before.rgba[idx + 3] ?? 0) - (after.rgba[idx + 3] ?? 0)
      );
      const delta = Math.max(dr, dg, db, da);
      if (delta <= channelTolerance) {
        continue;
      }
      diffPixels += 1;
      if (delta > maxChannelDelta) {
        maxChannelDelta = delta;
      }
      if (x < minX) {
        minX = x;
      }
      if (y < minY) {
        minY = y;
      }
      if (x > maxX) {
        maxX = x;
      }
      if (y > maxY) {
        maxY = y;
      }
    }
  }

  if (diffPixels > 0) {
    diffRgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const masked = masks.length > 0 && isMasked(x, y, masks);
        const delta = masked
          ? 0
          : Math.max(
              Math.abs((before.rgba[idx] ?? 0) - (after.rgba[idx] ?? 0)),
              Math.abs(
                (before.rgba[idx + 1] ?? 0) - (after.rgba[idx + 1] ?? 0)
              ),
              Math.abs(
                (before.rgba[idx + 2] ?? 0) - (after.rgba[idx + 2] ?? 0)
              ),
              Math.abs((before.rgba[idx + 3] ?? 0) - (after.rgba[idx + 3] ?? 0))
            );
        if (delta > channelTolerance) {
          diffRgba[idx] = 255;
          diffRgba[idx + 1] = 0;
          diffRgba[idx + 2] = 180;
          diffRgba[idx + 3] = 255;
        } else {
          // Dim unchanged pixels so differences stand out immediately.
          diffRgba[idx] = Math.round((after.rgba[idx] ?? 0) * 0.3);
          diffRgba[idx + 1] = Math.round((after.rgba[idx + 1] ?? 0) * 0.3);
          diffRgba[idx + 2] = Math.round((after.rgba[idx + 2] ?? 0) * 0.3);
          diffRgba[idx + 3] = 255;
        }
      }
    }
  }

  return {
    afterSize,
    beforeSize,
    diffBounds:
      maxX >= 0
        ? {
            height: maxY - minY + 1,
            width: maxX - minX + 1,
            x: minX,
            y: minY,
          }
        : undefined,
    diffPixels,
    diffPng: diffRgba ? encodePng(width, height, diffRgba) : undefined,
    equal: diffPixels === 0,
    maxChannelDelta,
    sizeChanged: false,
    totalPixels,
  };
};
