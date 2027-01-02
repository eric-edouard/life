import { expect, test } from "bun:test";

import { isHandCommand } from "../../core/helper-environment";
import { buildBrowserCommand, parsePublicBrowserUrl } from "./browser-command";

test("parsePublicBrowserUrl allows http/https (including & and parentheses) and refuses unsafe or malformed URLs", () => {
  expect(parsePublicBrowserUrl("https://example.com/docs")).toBe(
    "https://example.com/docs"
  );
  expect(
    parsePublicBrowserUrl("https://site.test/wiki/Mercury_(planet)?a=1&b=2")
  ).toBe("https://site.test/wiki/Mercury_(planet)?a=1&b=2");
  expect(parsePublicBrowserUrl("http://127.0.0.1:8080/health")).toBe(
    "http://127.0.0.1:8080/health"
  );
  expect(() => parsePublicBrowserUrl("file:///etc/passwd")).toThrow("Refused");
  expect(() => parsePublicBrowserUrl("data:text/html,hi")).toThrow("Refused");
  expect(() => parsePublicBrowserUrl("chrome://settings")).toThrow("Refused");
  expect(() => parsePublicBrowserUrl("not a url")).toThrow("Invalid URL");
});

test("isHandCommand admits browser alongside events, pair and visual", () => {
  expect(isHandCommand(["browser", "status"])).toBe(true);
  expect(isHandCommand(["browser", "verify-checkout-url"])).toBe(true);
  expect(isHandCommand(["memory", "validate"])).toBe(false);
});

test("buildBrowserCommand exposes verify-checkout-url [--from] and hand [--checkout-url | --in-app] with mutual exclusion", async () => {
  const cmd = buildBrowserCommand({ code: 0 });
  const verify = cmd.commands.find((c) => c.name() === "verify-checkout-url");
  expect(verify).toBeDefined();
  expect(verify?.options.map((o) => o.long)).toEqual([
    "--from",
    "--expect-item",
    "--expect-total",
  ]);
  const hand = cmd.commands.find((c) => c.name() === "hand");
  expect(hand?.options.map((o) => o.long)).toEqual([
    "--checkout-url",
    "--in-app",
  ]);

  await expect(
    buildBrowserCommand({ code: 0 }).parseAsync(["verify-checkout-url"], {
      from: "user",
    })
  ).rejects.toThrow("Pass a <url> or --from <web_id>");
  await expect(
    buildBrowserCommand({ code: 0 }).parseAsync(
      [
        "verify-checkout-url",
        "https://shop.example/cart/1:1",
        "--from",
        "web_0123456789abcdef",
      ],
      { from: "user" }
    )
  ).rejects.toThrow("not both");
  await expect(
    buildBrowserCommand({ code: 0 }).parseAsync(
      [
        "hand",
        "web_0123456789abcdef",
        "--checkout-url",
        "https://shop.example/cart/1:1",
        "--in-app",
      ],
      { from: "user" }
    )
  ).rejects.toThrow("not both");
});
