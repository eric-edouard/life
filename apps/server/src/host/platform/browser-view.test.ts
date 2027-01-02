import { expect, test } from "bun:test";

import { z } from "zod";

import { createPageTurnState, lookAtPageView } from "./browser-page-view";
import type { Send } from "./browser-pipe";
import { lookAtCaptchaView } from "./browser-view";

// Unit proofs for `browser-view.ts` CAPTCHA drag hit-testing and guaranteed `mouseReleased` cleanup.

const FRAME_ID = "captcha-frame";
const OWNER_NODE = 42;
const SITE_NODE = 99;
const BOX = { height: 80, width: 300, x: 10, y: 20 };
const GENERATION = "doc-1:captcha-frame:10:20:300:80";

const MouseEvent = z.object({
  button: z.string().optional(),
  buttons: z.number().optional(),
  type: z.string(),
  x: z.number(),
  y: z.number(),
});
type MouseEventCall = z.infer<typeof MouseEvent>;

const makeFakePage = ({
  endMisses = false,
  failMoveAt = -1,
}: {
  endMisses?: boolean;
  failMoveAt?: number;
} = {}) => {
  const mouseEvents: MouseEventCall[] = [];
  let dragMoveCount = 0;

  const send: Send = (method, params) => {
    if (method === "Page.getFrameTree") {
      return Promise.resolve({
        frameTree: {
          childFrames: [
            {
              frame: {
                id: FRAME_ID,
                loaderId: "doc-2",
                url: "https://www.google.com/recaptcha/api2/anchor?k=1",
              },
            },
          ],
          frame: {
            id: "main",
            loaderId: "doc-1",
            url: "https://example.com/",
          },
        },
      });
    }
    if (method === "Target.getTargets") {
      return Promise.resolve({ targetInfos: [] });
    }
    if (method === "DOM.getFrameOwner") {
      return Promise.resolve({ backendNodeId: OWNER_NODE });
    }
    if (method === "DOM.resolveNode") {
      return Promise.resolve({ object: { objectId: "obj-1" } });
    }
    if (method === "Runtime.callFunctionOn") {
      return Promise.resolve({ result: { value: BOX } });
    }
    if (method === "Page.getLayoutMetrics") {
      return Promise.resolve({ cssVisualViewport: { pageX: 0, pageY: 0 } });
    }
    if (method === "DOM.getNodeForLocation") {
      const x = Number(params.x ?? 0);
      const isEndMiss = endMisses && x > 150;
      return Promise.resolve({
        backendNodeId: isEndMiss ? SITE_NODE : OWNER_NODE,
        frameId: isEndMiss ? "main" : FRAME_ID,
      });
    }
    if (method === "Input.dispatchMouseEvent") {
      const call = MouseEvent.parse(params);
      mouseEvents.push(call);
      if (call.type === "mouseMoved" && call.buttons === 1) {
        dragMoveCount += 1;
        if (dragMoveCount === failMoveAt) {
          return Promise.reject(new Error("CDP drag move failed"));
        }
      }
      return Promise.resolve({});
    }
    if (method === "Page.captureScreenshot") {
      return Promise.resolve({ data: "aGk=" });
    }
    return Promise.resolve({});
  };

  return { mouseEvents, page: { send, session: "s1" } };
};

test("a drag whose end misses the CAPTCHA frame dispatches zero mouse events and reports missed", async () => {
  const { mouseEvents, page } = makeFakePage({ endMisses: true });
  const looked = await lookAtCaptchaView(
    page,
    {
      fromX: 20,
      fromY: 40,
      generation: GENERATION,
      kind: "drag",
      toX: 250,
      toY: 40,
    },
    () => false
  );
  expect(looked.applied).toBe("missed");
  expect(looked.view?.generation).toBe(GENERATION);
  expect(mouseEvents).toEqual([]);
});

test("a stale generation press dispatches zero mouse events and reports stale", async () => {
  const { mouseEvents, page } = makeFakePage();
  const looked = await lookAtCaptchaView(
    page,
    {
      generation: "doc-0:older:0:0:300:80",
      kind: "press",
      x: 50,
      y: 40,
    },
    () => false
  );
  expect(looked.applied).toBe("stale");
  expect(looked.view?.generation).toBe(GENERATION);
  expect(mouseEvents).toEqual([]);
});

test("a valid hit-tested drag dispatches move, press, stepped drag moves, and release", async () => {
  const { mouseEvents, page } = makeFakePage();
  const looked = await lookAtCaptchaView(
    page,
    {
      fromX: 20,
      fromY: 40,
      generation: GENERATION,
      kind: "drag",
      toX: 220,
      toY: 40,
    },
    () => false
  );
  expect(looked.applied).toBe("sent");
  expect(looked.view?.generation).toBe(GENERATION);
  expect(mouseEvents[0]?.type).toBe("mouseMoved");
  expect(mouseEvents[1]?.type).toBe("mousePressed");
  expect(mouseEvents.at(-1)?.type).toBe("mouseReleased");
  expect(
    mouseEvents.filter((e) => e.type === "mouseMoved" && e.buttons === 1).length
  ).toBeGreaterThanOrEqual(8);
});

test("subsequent presses on the same CAPTCHA generation skip the initial ready sleep", async () => {
  const { page } = makeFakePage();
  const t1 = performance.now();
  const first = await lookAtCaptchaView(
    page,
    { generation: GENERATION, kind: "press", x: 50, y: 40 },
    () => false
  );
  const firstMs = performance.now() - t1;
  const t2 = performance.now();
  const second = await lookAtCaptchaView(
    page,
    { generation: GENERATION, kind: "press", x: 80, y: 40 },
    () => false
  );
  const secondMs = performance.now() - t2;
  expect(first.applied).toBe("sent");
  expect(second.applied).toBe("sent");
  expect(firstMs).toBeGreaterThanOrEqual(240);
  expect(secondMs).toBeLessThan(firstMs - 80);
});

test("a mid-drag mouseMoved failure still dispatches mouseReleased in finally", async () => {
  const { mouseEvents, page } = makeFakePage({ failMoveAt: 3 });
  await expect(
    lookAtCaptchaView(
      page,
      {
        fromX: 20,
        fromY: 40,
        generation: GENERATION,
        kind: "drag",
        toX: 220,
        toY: 40,
      },
      () => false
    )
  ).rejects.toThrow("CDP drag move failed");
  expect(mouseEvents[1]?.type).toBe("mousePressed");
  expect(mouseEvents.at(-1)?.type).toBe("mouseReleased");
});

test("closeTab on the only open tab and select on a disabled option leave checkout open", async () => {
  const closedTargets: string[] = [];
  const fakePage = { pageId: "tab-1" };
  const send: Send = (method, params) => {
    if (method === "Target.attachToTarget") {
      return Promise.resolve({ sessionId: "sess-1" });
    }
    if (method === "Target.closeTarget") {
      closedTargets.push(
        typeof params.targetId === "string" ? params.targetId : ""
      );
      return Promise.resolve({});
    }
    if (method === "Page.getNavigationHistory") {
      return Promise.resolve({
        currentIndex: 0,
        entries: [{ id: 1, url: "https://shop.example/checkout" }],
      });
    }
    if (method === "Page.captureScreenshot") {
      return Promise.resolve({ data: "cGFnZQ==" });
    }
    if (method === "Page.getFrameTree") {
      return Promise.resolve({
        frameTree: { frame: { id: "main" } },
      });
    }
    if (method === "Page.createIsolatedWorld") {
      return Promise.resolve({ executionContextId: 7 });
    }
    if (method === "Runtime.evaluate") {
      return Promise.resolve({ result: { value: "disabled" } });
    }
    if (method === "Target.getTargets") {
      return Promise.resolve({ targetInfos: [] });
    }
    return Promise.resolve({});
  };

  const state = createPageTurnState();
  const browser = {
    answerDialog: () => Promise.resolve(),
    browser: {
      context: {
        activePage: () => fakePage,
        pages: () => [fakePage],
      },
    },
    pendingDialog: () => undefined,
    send,
  };

  const afterCloseTab = await lookAtPageView(
    browser,
    state,
    { generation: "tab-1:400x760", kind: "closeTab" },
    { height: 760, width: 400 },
    true
  );
  expect(closedTargets).toEqual([]);
  expect(afterCloseTab?.applied).toBe("stale");
  expect(afterCloseTab?.view?.host).toBe("shop.example");
  expect(afterCloseTab?.view?.isPopup).toBe(false);

  const afterDisabledSelect = await lookAtPageView(
    browser,
    state,
    { generation: "tab-1:400x760", index: 0, kind: "select" },
    { height: 760, width: 400 },
    true
  );
  expect(afterDisabledSelect?.applied).toBe("missed");
  expect(afterDisabledSelect?.view?.host).toBe("shop.example");
});
