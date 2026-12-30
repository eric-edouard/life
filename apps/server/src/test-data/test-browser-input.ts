import "./only-in-tests";
import type { Send } from "../host/platform/browser-pipe";
import { sleep } from "./test-browser-locator";

const KEY_CODES: Record<
  string,
  { code: string; key: string; keyCode: number; text?: string }
> = {
  ArrowDown: { code: "ArrowDown", key: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", key: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", key: "ArrowRight", keyCode: 39 },
  ArrowUp: { code: "ArrowUp", key: "ArrowUp", keyCode: 38 },
  Backspace: { code: "Backspace", key: "Backspace", keyCode: 8 },
  End: { code: "End", key: "End", keyCode: 35 },
  Enter: { code: "Enter", key: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", key: "Escape", keyCode: 27 },
  Home: { code: "Home", key: "Home", keyCode: 36 },
  Space: { code: "Space", key: " ", keyCode: 32, text: " " },
  Tab: { code: "Tab", key: "Tab", keyCode: 9 },
};

const keyInfoOf = (key: string) =>
  KEY_CODES[key] ?? {
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    key,
    keyCode: key.length === 1 ? key.charCodeAt(0) : 0,
    ...(key.length === 1 ? { text: key } : {}),
  };

export function createKeyboard(send: Send, sessionId: string) {
  const down = async (key: string): Promise<void> => {
    const k = keyInfoOf(key);
    await send(
      "Input.dispatchKeyEvent",
      {
        code: k.code,
        key: k.key,
        ...(k.text !== undefined ? { text: k.text } : {}),
        type: "keyDown",
        windowsVirtualKeyCode: k.keyCode,
      },
      sessionId
    );
  };
  const up = async (key: string): Promise<void> => {
    const k = keyInfoOf(key);
    await send(
      "Input.dispatchKeyEvent",
      {
        code: k.code,
        key: k.key,
        type: "keyUp",
        windowsVirtualKeyCode: k.keyCode,
      },
      sessionId
    );
  };
  return {
    down,
    press: async (key: string): Promise<void> => {
      await down(key);
      await up(key);
    },
    type: async (text: string, options?: { delay?: number }): Promise<void> => {
      const delay = options?.delay ?? 0;
      if (delay > 0) {
        for (const ch of text) {
          await send("Input.insertText", { text: ch }, sessionId);
          await sleep(delay);
        }
        return;
      }
      await send("Input.insertText", { text }, sessionId);
    },
    up,
  };
}

export function createMouse(send: Send, sessionId: string) {
  return {
    click: async (x: number, y: number): Promise<void> => {
      await send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x, y },
        sessionId
      );
      await send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 1,
          clickCount: 1,
          type: "mousePressed",
          x,
          y,
        },
        sessionId
      );
      await send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 0,
          clickCount: 1,
          type: "mouseReleased",
          x,
          y,
        },
        sessionId
      );
    },
    down: async (): Promise<void> => {
      await send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 1,
          clickCount: 1,
          type: "mousePressed",
          x: 0,
          y: 0,
        },
        sessionId
      );
    },
    move: async (x: number, y: number): Promise<void> => {
      await send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x, y },
        sessionId
      );
    },
    up: async (): Promise<void> => {
      await send(
        "Input.dispatchMouseEvent",
        {
          button: "left",
          buttons: 0,
          clickCount: 1,
          type: "mouseReleased",
          x: 0,
          y: 0,
        },
        sessionId
      );
    },
  };
}
