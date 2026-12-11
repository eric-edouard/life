import { describe, expect, it } from "bun:test";
import { fallowrcOf } from "../gen/fallowrc";

describe("generated Fallow configuration", (): void => {
  it("fallowrc-sync: the committed policy matches its ordered zone definition", async (): Promise<void> => {
    expect(await Bun.file(".fallowrc.json").text()).toBe(fallowrcOf());
  });
});
