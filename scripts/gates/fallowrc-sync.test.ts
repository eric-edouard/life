import { describe, expect, it } from "bun:test";

import { fallowrcConfig } from "../gen/fallowrc";

describe("generated Fallow configuration", (): void => {
  it("fallowrc-sync: the committed policy matches its ordered zone definition", async (): Promise<void> => {
    const committed: unknown = JSON.parse(
      await Bun.file(".fallowrc.json").text()
    );
    expect(committed).toStrictEqual(fallowrcConfig);
  });
});
