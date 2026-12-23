import { expect, test } from "bun:test";

import { readMicrophoneOnWindows } from "./microphone-windows";

const said = (value: string) => `\n    Value    REG_SZ    ${value}\n`;

test("windows-microphone: any of the three switches off keeps the microphone from Life; one never written is on", async () => {
  expect(await readMicrophoneOnWindows(() => Promise.resolve(""))).toBe("done");
  expect(
    await readMicrophoneOnWindows(() => Promise.resolve(said("Allow")))
  ).toBe("done");
  const asked: string[] = [];
  await readMicrophoneOnWindows((key) => {
    asked.push(key);
    return Promise.resolve(said("Allow"));
  });
  expect(asked).toHaveLength(3);
  for (const off of asked) {
    expect(
      await readMicrophoneOnWindows((key) =>
        Promise.resolve(said(key === off ? "Deny" : "Allow"))
      )
    ).toBe("refused");
  }
});
