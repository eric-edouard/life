import { expect, mock, test } from "bun:test";

import { signInOnSite } from "./site-sign-in";

const url = "https://shop.example.test/login";
let stopAt = "";
let stopped = false;
const events: string[] = [];
void mock.module("../platform/browser-view", () => ({
  findCaptcha: async () => undefined,
}));
void mock.module("./site-browser", () => ({
  launchSiteBrowser: async (
    _origin: string,
    options: { onClosed: () => void }
  ) => ({
    close: async () => {
      options.onClosed();
      events.push("closed");
    },
    guard: {},
    isClosed: () => false,
    session: "test",
    send: async (method: string, params: { expression?: string }) => {
      events.push(method);
      if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
      if (method === "DOM.querySelector") return { nodeId: 2 };
      if (method !== "Runtime.evaluate") return {};
      if (params.expression?.includes("const e = document.activeElement")) {
        stopped = stopAt === "fill";
        return { result: { value: true } };
      }
      if (params.expression === "window.__lifeBefore = true")
        stopped = stopAt === "submit";
      return {
        result: {
          value: {
            code: false,
            password: true,
            ready: true,
            same: false,
            url,
            user: false,
          },
        },
      };
    },
  }),
}));

for (const stage of ["launch", "fill", "submit"]) {
  test(`cancellation before ${stage} stops browser input`, async () => {
    events.length = 0;
    stopped = false;
    stopAt = stage;
    const result = await signInOnSite({
      onBrowserLaunched: () => {
        stopped = stage === "launch";
      },
      password: "synthetic",
      shouldAbort: () => stopped,
      url,
    });
    expect(result.why).toBe("sign-in cancelled");
    expect(events.includes("Page.navigate")).toBe(stage !== "launch");
    expect(events.includes("Input.insertText")).toBe(stage === "submit");
    expect(events).not.toContain("Input.dispatchKeyEvent");
    expect(events.at(-1)).toBe("closed");
  });
}
