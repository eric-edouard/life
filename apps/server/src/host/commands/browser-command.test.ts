import { expect, test } from "bun:test";

import { parsePublicBrowserUrl } from "./browser-command";

test("parsePublicBrowserUrl allows http/https and refuses unsafe or malformed URLs", () => {
  expect(parsePublicBrowserUrl("https://example.com/docs")).toBe(
    "https://example.com/docs"
  );
  expect(parsePublicBrowserUrl("http://127.0.0.1:8080/health")).toBe(
    "http://127.0.0.1:8080/health"
  );
  expect(() => parsePublicBrowserUrl("file:///etc/passwd")).toThrow("Refused");
  expect(() => parsePublicBrowserUrl("javascript:alert(1)")).toThrow("Refused");
  expect(() => parsePublicBrowserUrl("chrome://settings")).toThrow("Refused");
  expect(() => parsePublicBrowserUrl("not a url")).toThrow("Invalid URL");
});
