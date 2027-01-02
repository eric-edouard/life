import { join } from "node:path";

import { parseScriptArgs, startScriptProcess } from "../shared/script-cli";

/** Delivery changes transport, not the USB default or the caller's remaining build arguments. */
const phoneDeliveryOf = (argv: string[]): string[] => {
  const { values, tokens } = parseScriptArgs(
    {
      allowPositionals: true,
      strict: false,
      tokens: true,
      options: { delivery: { type: "string" } },
    },
    argv
  );
  const removed = new Set(
    tokens.flatMap((token): number[] => {
      if (token.kind !== "option" || token.name !== "delivery") {
        return [];
      }
      return token.inlineValue === true
        ? [token.index]
        : [token.index, token.index + 1];
    })
  );
  const args = argv.filter((_, index) => !removed.has(index));
  switch (values.delivery ?? "usb") {
    case "usb":
      return ["./install-phone-usb.ts", ...args];
    case "ota":
      return ["./install-phone-ota.ts", ...args];
    case "testflight":
      return ["./testflight.ts", ...args];
    case true:
    case false:
    default:
      throw new Error("delivery must be usb, ota or testflight");
  }
};

if (import.meta.main) {
  const [script = "", ...args] = phoneDeliveryOf(process.argv.slice(2));
  const child = startScriptProcess(
    ["bun", join(import.meta.dir, script), ...args],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }
  );
  process.exitCode = await child.exited;
}

export { phoneDeliveryOf };
