import { afterAll, expect, test } from "bun:test";
import { localKey } from "../http/local-key";
import {
  isSetupCommand,
  openInBrowser,
  type SetupRunner,
  serveSetup,
} from "./setup-server";

// Setup's page on Windows: its own address (`Host`), the local key and the page's origin, and the one list of commands it
// may run. The page's files, the integrations and the QR are untested here: they hold no decision of their own.

/** A command that answers lines without running one: the page's protocol, its exit and its error line. */
const fakeRun: SetupRunner = async (args, input, onLine) => {
  await Bun.sleep(0);
  onLine(`ran ${args.join(" ")}`);
  onLine(input === undefined ? "no input" : "input kept off argv");
  return { code: 0 };
};

const setup = serveSetup(fakeRun);
const base = setup.url;
const key = localKey();
const at = (path: string) => new URL(path, base.split("#")[0] as string);

afterAll(() => setup.close());

test("another name on loopback is refused: DNS rebinding reaches nothing", async () => {
  const page = await fetch(base, { headers: { host: "life.example:1" } });
  expect(page.status).toBe(421);
});

test("an API call with no key, or the wrong one, is refused", async () => {
  expect((await fetch(at("/integrations"))).status).toBe(401);
  const wrong = await fetch(at("/integrations"), {
    headers: { authorization: "Bearer nope" },
  });
  expect(wrong.status).toBe(401);
});

test("a command outside setup's list is refused", async () => {
  const refused = await Promise.all(
    [["memory", "nightly"], ["voice", "run"], []].map(async (args) => {
      const answer = await fetch(at("/run"), {
        body: JSON.stringify({ args }),
        headers: { authorization: `Bearer ${key}`, origin: at("/").origin },
        method: "POST",
      });
      return [args, answer.status];
    })
  );
  expect(refused).toEqual([
    [["memory", "nightly"], 403],
    [["voice", "run"], 403],
    [[], 403],
  ]);
});

test("a POST from another page is refused: only setup's own origin runs a command", async () => {
  const refused = await fetch(at("/run"), {
    body: JSON.stringify({ args: ["app"] }),
    headers: { authorization: `Bearer ${key}`, origin: "https://example.com" },
    method: "POST",
  });
  expect(refused.status).toBe(403);
});

test("a command's lines stream in as they come, then its exit", async () => {
  const ran = await fetch(at("/run"), {
    body: JSON.stringify({ args: ["settings"], input: "a-key" }),
    headers: { authorization: `Bearer ${key}`, origin: at("/").origin },
    method: "POST",
  });
  expect(ran.status).toBe(200);
  expect((await ran.text()).trimEnd().split("\n")).toEqual([
    "ran settings",
    "input kept off argv",
    "exit: 0",
  ]);
});

test("setup runs these commands and no others", () => {
  for (const args of [
    ["app"],
    ["computer"],
    ["settings"],
    ["settings", "set", '{"backfillFrom":"2025-01-01"}'],
    ["init", "--name", "Sam", "--engine", "claude", "--language", "English"],
    ["init", "--name", "Sam", "--engine", "both", "--email", "sam@example.com"],
    ["ai", "openrouter"],
    ["sign-in", "claude", "install"],
    ["sign-in", "claude"],
    ["sign-in", "openrouter"],
    ["voice", "key", "elevenLabsKey"],
    ["voice", "status"],
    ["voice", "start"],
    ["voice", "language-mode", "scribe"],
    ["connect-google", "sam@example.com"],
    ["backup", "folders"],
    ["backup", "start", "C:\\Users\\Sam\\OneDrive\\Life"],
    ["pair", "--link"],
    ["import", "C:\\Users\\Sam\\Downloads\\chat.txt"],
  ]) {
    expect([args, isSetupCommand(args)]).toEqual([args, true]);
  }
  for (const args of [
    ["init"],
    ["init", "--name"],
    ["init", "--name", "Sam", "--engine", "gpt"],
    ["ai", "deepseek"],
    ["sign-in", "openai"],
    ["voice", "key", "openaiKey"],
    ["voice", "language-mode", "auto"],
    ["backup"],
    ["pair"],
    ["settings", "get"],
    ["import", "a", "b"],
    ["export", "C:\\tmp"],
    ["config", "set"],
  ]) {
    expect([args, isSetupCommand(args)]).toEqual([args, false]);
  }
});

test("opening the page hands back the browser's exit, so a start that leaves at once still opens it", () => {
  const url = "http://127.0.0.1:1/#key";
  const browser = Promise.resolve();
  const opened: string[][] = [];
  const exited = openInBrowser(url, (args) => {
    opened.push(args);
    return { exited: browser };
  });
  expect(opened).toEqual([["explorer.exe", url]]);
  expect(exited).toBe(browser);
});
