/** Joins samples or bytes preserving values and respecting each view's bounds. */
export const concatTypedArrays = <
  T extends Uint8Array<ArrayBuffer> | Float32Array<ArrayBuffer>,
>(
  parts: (Uint8Array | Float32Array)[],
  ArrayType: new (length: number) => T
): T => {
  const out = new ArrayType(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
