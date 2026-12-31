import { describe, expect, test } from "bun:test";

import type { SignedInPage } from "./signed-in-page";
import { actOnSite, OffSite, readShown } from "./signed-in-page";

const ORIGIN = "https://portal.example.com";

const exprOf = (params: Record<string, unknown>) =>
  typeof params.expression === "string" ? params.expression : "";

const makePage = (
  handler: (method: string, params: Record<string, unknown>) => unknown
): SignedInPage => ({
  isClosed: () => false,
  origin: ORIGIN,
  send: (method, params) => Promise.resolve(handler(method, params)),
  session: "sess-1",
  watchRedirect: () => () => undefined,
});

const okShown = (withElements: boolean) => ({
  result: {
    value: {
      ...(withElements
        ? { elements: [{ label: "Book now", ref: "e1", tag: "button" }] }
        : {}),
      links: [],
      ready: true,
      text: "Checkout",
      title: "Checkout",
      truncated: false,
      url: `${ORIGIN}/checkout`,
    },
  },
});

describe("signed-in-page interactive guards", () => {
  test("readShown omits elements on read-only cards and includes them when includeElements is true", async () => {
    const scripts: string[] = [];
    const page = makePage((method, params) => {
      if (method === "Runtime.evaluate") {
        const expr = exprOf(params);
        scripts.push(expr);
        return okShown(expr.includes("if (!true)"));
      }
      return {};
    });

    const ro = await readShown(page, false);
    expect(ro.elements).toBeUndefined();
    expect(scripts[0]).toContain("if (!false)");

    const interactive = await readShown(page, true);
    expect(interactive.elements).toStrictEqual([
      { label: "Book now", ref: "e1", tag: "button" },
    ]);
  });

  test("actOnSite type refuses focus-hijack to password field before Input.insertText", async () => {
    let inserted = false;
    const page = makePage((method, params) => {
      if (method === "Runtime.evaluate") {
        const expr = exprOf(params);
        if (expr.includes("document.activeElement !== el")) {
          return {
            result: {
              value: { error: "focus moved away from e1 before typing" },
            },
          };
        }
        return okShown(false);
      }
      if (method === "DOM.getDocument") {
        return { root: { nodeId: 1 } };
      }
      if (method === "DOM.querySelector") {
        return { nodeId: 42 };
      }
      if (method === "DOM.focus") {
        return {};
      }
      if (method === "Input.insertText") {
        inserted = true;
        return {};
      }
      return {};
    });

    await expect(
      actOnSite(page, { kind: "type", ref: "e1", text: "2 guests" })
    ).rejects.toThrow("focus moved away from e1");
    expect(inserted).toBe(false);
  });

  test("actOnSite throws OffSite if action navigates off-origin, and keeps browser alive on chrome-error:", async () => {
    let clicked = false;
    const offSitePage = makePage((method, params) => {
      if (method === "Runtime.evaluate") {
        const expr = exprOf(params);
        if (expr.includes("el.click()")) {
          clicked = true;
          return { result: { value: { ok: true } } };
        }
        return {
          result: {
            value: {
              links: [],
              ready: true,
              text: "Other",
              title: "Other",
              truncated: false,
              url: clicked ? "https://evil.example.net/phish" : `${ORIGIN}/ok`,
            },
          },
        };
      }
      return {};
    });
    await expect(
      actOnSite(offSitePage, { kind: "click", ref: "e1" })
    ).rejects.toBeInstanceOf(OffSite);

    let pressedParams: Record<string, unknown> | undefined;
    const refusedPage = makePage((method, params) => {
      if (method === "Input.dispatchKeyEvent" && pressedParams === undefined) {
        pressedParams = params;
        return {};
      }
      if (method === "Runtime.evaluate") {
        return {
          result: {
            value: {
              links: [],
              ready: true,
              text: "",
              title: "",
              truncated: false,
              url: pressedParams
                ? "chrome-error://chromewebdata/"
                : `${ORIGIN}/ok`,
            },
          },
        };
      }
      return {};
    });
    const err = await actOnSite(refusedPage, {
      key: "Enter",
      kind: "press",
    }).catch((e: unknown) => e);
    expect(pressedParams).toMatchObject({
      key: "Enter",
      text: "\r",
      type: "keyDown",
    });
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(OffSite);
    if (!(err instanceof Error)) {
      throw new Error("expected Error");
    }
    expect(err.message).toContain("Life refused");
  });

  test("actOnSite select refuses non-select or missing option", async () => {
    const page = makePage((method, params) => {
      if (method === "Runtime.evaluate") {
        const expr = exprOf(params);
        if (expr.includes('el.tagName !== "SELECT"')) {
          return { result: { value: { error: "no matching option on e2" } } };
        }
        return okShown(false);
      }
      return {};
    });
    await expect(
      actOnSite(page, { kind: "select", ref: "e2", value: "missing" })
    ).rejects.toThrow("no matching option on e2");
  });
});
