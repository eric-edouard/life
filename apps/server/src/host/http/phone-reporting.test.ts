import { afterAll, describe, expect, it, spyOn } from "bun:test";

import { Hono } from "hono";
import { z } from "zod";

import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { indexChatsOnce } from "../../memory/search/chat-search-index";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import {
  callTool,
  HIS_APP,
  sources,
  toolAnswerOf,
  useMessagingToolsSetup,
} from "../../test-data/messaging-tools-test-harness";
import { MainSessionAsk } from "../../wire/main-session-wire";
import type { Admitted, Verify } from "./auth";
import { admittedPort } from "./auth";
import { phoneReportingRoute } from "./phone-reporting-route";

const ToolText = z.object({
  result: z.object({
    content: z.tuple([z.object({ text: z.string() })]),
  }),
});
const KindBody = z.object({ kind: z.string() }).loose();
const SearchReply = z
  .object({ earlier: z.string().nullable().optional() })
  .loose();
const ToolCallOutcome = z.object({ isError: z.boolean() }).loose();

const askFrom = async (isPhone: boolean): Promise<string> => {
  const auth = await token({ agent: undefined, phone: isPhone });
  const raw: unknown = (
    await rpc(auth, "tools/call", {
      name: "ask_life",
      arguments: { words: "Hello" },
    })
  ).json;
  const text = ToolText.parse(raw).result.content[0].text;
  return KindBody.parse(JSON.parse(text)).kind;
};
const reply = JSON.stringify({
  kind: "answer",
  answer: { kind: "reply", entry: 1, text: "Hi", acts: [], refs: [] },
});
const phone: typeof HIS_APP = { ...HIS_APP, extra: { phone: true } };
const args = { q: "dinner", limit: 1 };
describe("phone reporting", (): void => {
  useMessagingToolsSetup();
  const before = readSettings();
  afterAll(() => writeSettings(SETTINGS, before));
  setSettings({ agentService: {} });
  it("only answered phone asks count", async (): Promise<void> => {
    const send = spyOn(
      await import("../../core/developer-reporting"),
      "reportToDeveloper"
    );
    const relay = spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("offline"))
      .mockResolvedValueOnce(new Response(reply))
      .mockResolvedValueOnce(new Response(reply));
    try {
      expect(await askFrom(false)).toBe("reply");
      expect(send).not.toHaveBeenCalled();
      expect(await askFrom(true)).toBe("reply");
      expect(await askFrom(true)).toBe("error");
      expect(send.mock.calls.map(([, event]) => event)).toStrictEqual([
        "life_asked",
      ]);
    } finally {
      relay.mockRestore();
      send.mockRestore();
    }
  });
  it("only the paired phone can submit a keyed press with optional screen alone", async () => {
    const relay = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(reply)
    );
    const press = { at: "2026-10-19T10:42:00Z", id: "press-one", turns: [] };
    const send = async (
      isPhone: boolean,
      extra: object = {},
      key: string | null = "one"
    ) => {
      const auth = await token({ agent: undefined, phone: isPhone });
      const result = await rpc(auth, "tools/call", {
        _meta: key !== null ? { "life/answerKey": key } : {},
        arguments: { press, ...extra },
        name: "ask_life",
      });
      const body = z
        .object({
          result: z.object({
            content: z.tuple([z.object({ text: z.string() })]),
          }),
        })
        .parse(result.json);
      return body.result.content[0].text;
    };
    try {
      expect(await send(false)).toContain("paired phone");
      expect(await send(true, {}, null)).toContain("needs a key");
      for (const extra of [
        { words: "yes" },
        { wakeStart: press.at },
        { tap: true },
        { stop: true },
        { siri: true },
        { files: [{ id: "file", name: "a", type: "image/png" }] },
        { isPartlyUnconfirmed: true },
        { ringing: {} },
        { catalog: 1 },
      ]) {
        expect(await send(true, extra)).toBeString();
      }
      expect(relay).not.toHaveBeenCalled();
      expect(
        JSON.parse(await send(true, { screen: { tab: "thread" } }))
      ).toMatchObject({ kind: "reply" });
    } finally {
      relay.mockRestore();
    }
  });
  it("only his phone hands over what he asked Siri", async (): Promise<void> => {
    const relay = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(reply)
    );
    const siriFrom = async (isPhone: boolean): Promise<string> => {
      const auth = await token({ agent: undefined, phone: isPhone });
      const raw: unknown = (
        await rpc(auth, "tools/call", {
          arguments: { siri: true, words: "Hello" },
          name: "ask_life",
        })
      ).json;
      return ToolText.parse(raw).result.content[0].text;
    };
    try {
      expect(await siriFrom(false)).toContain(
        "only his phone hands over what he asked Siri"
      );
      expect(relay).not.toHaveBeenCalled();
      expect(KindBody.parse(JSON.parse(await siriFrom(true))).kind).toBe(
        "reply"
      );
    } finally {
      relay.mockRestore();
    }
  });
  it("only the paired phone can set byTap, and only with wakeStart and words", async (): Promise<void> => {
    const relay = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(reply)
    );
    const wakeStart = "2026-10-19T10:42:00.000Z";
    const send = async (
      isPhone: boolean,
      argsObj: Record<string, unknown>
    ): Promise<string> => {
      const auth = await token({ agent: undefined, phone: isPhone });
      const result = await rpc(auth, "tools/call", {
        _meta: { "life/answerKey": "by-tap-guard" },
        arguments: argsObj,
        name: "ask_life",
      });
      const body = z
        .object({
          result: z.object({
            content: z.tuple([z.object({ text: z.string() })]),
          }),
        })
        .parse(result.json);
      return body.result.content[0].text;
    };
    try {
      expect(
        await send(false, {
          byTap: true,
          wakeStart,
          words: "Hey Life check my calendar",
        })
      ).toContain("only his phone");
      expect(relay).not.toHaveBeenCalled();
      expect(
        MainSessionAsk.safeParse({
          byTap: true,
          words: "Hey Life check my calendar",
        }).success
      ).toBe(false);
      expect(
        MainSessionAsk.safeParse({
          byTap: true,
          stop: true,
          wakeStart,
        }).success
      ).toBe(false);
      expect(
        MainSessionAsk.safeParse({
          byTap: true,
          wakeStart,
          words: "Hey Life check my calendar",
        }).success
      ).toBe(true);
      expect(
        JSON.parse(
          await send(true, {
            byTap: true,
            wakeStart,
            words: "Hey Life check my calendar",
          })
        )
      ).toMatchObject({ kind: "reply" });
    } finally {
      relay.mockRestore();
    }
  });
  it("only the first phone search page counts", async (): Promise<void> => {
    indexChatsOnce(sources, NO_DELETIONS);
    const send = spyOn(
      await import("../../core/developer-reporting"),
      "reportToDeveloper"
    );
    try {
      const answerRaw: unknown = await toolAnswerOf(
        "search_chat_messages",
        args
      );
      const { earlier } = SearchReply.parse(answerRaw);
      expect(earlier).toBeString();
      const pagedRaw: unknown = await callTool(
        "search_chat_messages",
        { ...args, before: earlier },
        phone
      );
      expect(ToolCallOutcome.parse(pagedRaw).isError).toBe(false);
      expect(send).not.toHaveBeenCalled();
      const firstRaw: unknown = await callTool(
        "search_chat_messages",
        args,
        phone
      );
      expect(ToolCallOutcome.parse(firstRaw).isError).toBe(false);
      expect(send.mock.calls.map(([, event]) => event)).toStrictEqual([
        "messages_searched",
      ]);
    } finally {
      send.mockRestore();
    }
  });
});

describe("POST /reporting/phone", (): void => {
  const tokens: Record<string, { clientId: string; extra?: object }> = {
    agent: { clientId: "paired-agent", extra: { agent: "worker" } },
    model: { clientId: "claude-connector" },
    phone: { clientId: "iphone", extra: { phone: true } },
  };
  const verify: Verify = (bearer: string) => {
    const auth = tokens[bearer];
    return Promise.resolve(
      auth === undefined
        ? { refusal: "invalid", why: "unknown" }
        : { ...auth, scopes: ["life:read"] }
    );
  };
  const app = admittedPort(
    new Hono<Admitted>().route("/", phoneReportingRoute()),
    verify
  );
  const post = (
    bearer: string,
    body: unknown,
    at: number | null = 1234
  ): Promise<Response> =>
    Promise.resolve(
      app.request("https://life.example.test/reporting/phone", {
        body: JSON.stringify(at === null ? body : { at, report: body }),
        headers: { authorization: `Bearer ${bearer}` },
        method: "POST",
      })
    );
  const shown = {
    event: "onboarding_step_shown",
    seconds: 12,
    step: "pendant",
  };
  it("his phone's onboarding and pairing events go to the developer report, nothing else", async (): Promise<void> => {
    const send = spyOn(
      await import("../../core/developer-reporting"),
      "reportToDeveloper"
    );
    try {
      const sent = [
        shown,
        {
          event: "voice_setup_state",
          step: "voice",
          state: "enable_failed",
          seconds: 1,
        },
        {
          event: "pendant_sync_state",
          audioClock: "ahead",
          state: "no_queue",
          words: "old",
          seconds: 2,
          phoneBuild: "20261220.2115",
        },
        { event: "onboarding_step_skipped", seconds: 4, step: "health" },
        {
          event: "pendant_pairing_state",
          kind: "omi",
          seconds: 30,
          state: "pairing_pending",
        },
        {
          event: "pendant_pairing_failed",
          kind: "limitless",
          reason: "busy_elsewhere",
          seconds: 61,
        },
        { event: "pendant_paired", kind: "omi", seconds: 75 },
        { event: "pendant_first_sync_done", kind: "omi", seconds: 900 },
        {
          event: "pendant_firmware_read",
          firmware: "1.1.20",
          kind: "limitless",
          seconds: 80,
        },
        {
          event: "pendant_firmware_update",
          from: "3.0.24",
          kind: "omi",
          seconds: 70,
          state: "succeeded",
          to: "3.0.26",
        },
      ];
      for (const body of sent) {
        expect((await post("phone", body)).status).toBe(204);
      }
      expect((await post("agent", shown)).status).toBe(403);
      expect((await post("model", shown)).status).toBe(403);
      expect((await post("wrong", shown)).status).toBe(401);
      expect(
        (await post("phone", { ...shown, name: "Sam's Omi" })).status
      ).toBe(400);
      expect((await post("phone", { event: "life_asked" })).status).toBe(400);
      expect(
        (
          await post("phone", {
            event: "pendant_firmware_read",
            firmware: "1.1.20 from Sam",
            kind: "limitless",
            seconds: 80,
          })
        ).status
      ).toBe(400);
      expect((await post("phone", shown, null)).status).toBe(400);
      expect((await post("phone", shown, Number.MAX_SAFE_INTEGER)).status).toBe(
        400
      );
      expect(send.mock.calls.every((call) => call[2] === 1234)).toBe(true);
      const reported: unknown[] = send.mock.calls.map(([, report]) => report);
      expect(reported).toStrictEqual(sent);
    } finally {
      send.mockRestore();
    }
  });
});
