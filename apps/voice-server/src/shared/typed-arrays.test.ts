import { describe, expect, it } from "bun:test";
import { concatTypedArrays } from "./typed-arrays";

describe("typed array concatenation", () => {
  it("preserves values and view bounds without aliasing the inputs", () => {
    const outside = 99;
    const second = 2;
    const third = 3;
    const bytes = new Uint8Array([outside, 1, second, outside]);
    const joined = concatTypedArrays(
      [bytes.subarray(1, third), new Uint8Array(), new Uint8Array([third])],
      Uint8Array
    );
    expect([...joined]).toStrictEqual([1, second, third]);
    joined[0] = 0;
    expect(bytes[1]).toBe(1);
    expect(concatTypedArrays([], Uint8Array)).toStrictEqual(new Uint8Array());
  });
  it("keeps floating point samples and empty inputs", () => {
    const outside = 99;
    const third = 3;
    const quiet = -0.5;
    const soft = 0.25;
    const loud = 1.5;
    const samples = new Float32Array([outside, quiet, soft, outside]);
    expect([
      ...concatTypedArrays(
        [samples.subarray(1, third), new Float32Array([loud])],
        Float32Array
      ),
    ]).toStrictEqual([quiet, soft, loud]);
    expect(concatTypedArrays([], Float32Array)).toStrictEqual(
      new Float32Array()
    );
  });
});
