import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { SETTINGS, settings } from "../../core/settings";
import { changeSetting } from "./settings-gate";

const TAP = { by: "tap" } as const;
const setDictation = (
  value: string | undefined,
  confirmed?: typeof TAP
): ReturnType<typeof changeSetting> =>
  changeSetting([{ key: "phone.dictation", value }], "t", "typed", confirmed);

describe("phone.dictation 3-way leaves gating", (): void => {
  it("enforces widening confirm, OpenRouter key, and narrowing without confirm", async (): Promise<void> => {
    await rm(SETTINGS, { force: true });
    const prevKey = Bun.env.OPENROUTER_API_KEY;
    Bun.env.OPENROUTER_API_KEY = "";
    try {
      await expect(setDictation("host")).rejects.toThrow("Are you sure");
      await setDictation("host", TAP);
      expect(settings().phone?.dictation).toBe("host");
      await expect(setDictation("remote", TAP)).rejects.toThrow("OpenRouter");
      Bun.env.OPENROUTER_API_KEY = "sk-or-test";
      await expect(setDictation("remote")).rejects.toThrow("Are you sure");
      await setDictation("remote", TAP);
      expect(settings().phone?.dictation).toBe("remote");
      await setDictation("host");
      expect(settings().phone?.dictation).toBe("host");
      // A phone not yet updated names it as it was: refused, and nothing changes.
      await expect(setDictation("apple")).rejects.toThrow("Not done");
      expect(settings().phone?.dictation).toBe("host");
      await setDictation("phone");
      expect(settings().phone?.dictation).toBe("phone");
      await setDictation("remote", TAP);
      await setDictation(undefined);
      expect(settings().phone).toBeUndefined();
    } finally {
      Bun.env.OPENROUTER_API_KEY = prevKey;
      await rm(SETTINGS, { force: true });
    }
  });
});
