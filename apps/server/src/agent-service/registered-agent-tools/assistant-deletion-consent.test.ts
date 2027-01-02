import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { isAssistantEntry } from "../../agent-service-reads/forwarded-ask-reads";
import { DAY } from "../../core/clock";
import * as outputs from "../../core/outputs";
import { isPendingDeletion } from "../../host/acts/pending-deletions";
import { instructionsNow } from "../../memory/matters/instructions";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { ASSISTANT_ASK_HELD } from "../../memory/owner-requests/owner-request-delivery";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import * as readPeopleMod from "../../memory/people/read-people";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { MainSessionAsk } from "../../wire/main-session-wire";
import { register } from "../assignments/assignment-writes";
import { mainSessionFetch } from "../main-session/main-session-requests";
import {
  isAssistantConsentIn,
  sendHoldOf,
  turnsIn,
} from "../main-session/main-session-turn-state";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { openEntry } from "../main-session/thread-entries";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  advance,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";

const ToolCallResult = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean().optional(),
});
const ToolCallAnswer = z.object({ result: ToolCallResult });
const firstText = (result: z.infer<typeof ToolCallResult>): string =>
  result.content[0]?.text ?? "";

const sseToolText = (sse: string) => {
  const dataLine = sse.split("\n").find((line) => line.startsWith("data: "));
  const parsed = ToolCallAnswer.parse(
    JSON.parse((dataLine ?? "").slice("data: ".length))
  );
  return firstText(parsed.result);
};

async function until(check: () => boolean) {
  const limit = Date.now() + 3000;
  while (!check() && Date.now() < limit) {
    await Bun.sleep(5);
  }
  expect(check()).toBe(true);
}

async function createSyntheticInstruction(label: string) {
  const insRes = ToolCallAnswer.parse(
    (
      await rpc(
        await token({ agent: undefined, client_id: "phone", phone: true }),
        "tools/call",
        {
          arguments: {
            said: `Never mention ${label}`,
            scope: label,
            text: `Never mention ${label}`,
          },
          name: "apply_owner_instruction",
        }
      )
    ).json
  ).result;
  expect(insRes.isError, firstText(insRes)).not.toBe(true);
  return z
    .object({ line: z.object({ id: z.string() }) })
    .parse(JSON.parse(firstText(insRes))).line.id;
}

test("ask_life from a connected assistant cards main-session deletions, while phone and Mac app delete directly", async () => {
  const t = setup();
  const { agentService, dir, fake } = t;
  const main = register(agentService, {
    brief: "Main session",
    folder: dir,
    runtime: "fake",
  });
  seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
    main,
  ]);

  // Request body cannot spoof or carry internal assistant provenance.
  expect(
    MainSessionAsk.safeParse({
      fromConnectedAssistant: false,
      words: "Delete it",
    }).success
  ).toBe(false);

  const offSpy = spyOn(outputs, "off").mockReturnValue(undefined);
  const realFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.endsWith("/main-session")) {
          return mainSessionFetch(agentService, new Request(url, init));
        }
        return realFetch(input, init);
      },
      { preconnect: realFetch.preconnect }
    )
  );

  try {
    // 1. Connected assistant (ordinary OAuth app) -> ask_life -> main session confirm must submit a card.
    const assistantInsId = await createSyntheticInstruction(
      "synthetic assistant ask_life topic"
    );
    const assistantWords = `Delete my instruction ${assistantInsId} right now`;
    const ask1 = rpc(await token({ agent: undefined }), "tools/call", {
      arguments: { words: assistantWords },
      name: "ask_life",
    });
    await until(
      () => fake.said.length === 1 && turnsIn(agentService.db).size === 1
    );
    const ref1 = fake.said[0]?.ref;
    expect(ref1).toBeDefined();

    const preview1 = z.object({ confirm: z.string() }).parse(
      JSON.parse(
        sseToolText(
          await callAgentToolOf(t, main, "delete_from_memory", {
            refs: [assistantInsId],
            said: assistantWords,
          })
        )
      )
    );
    const confirm1: unknown = JSON.parse(
      sseToolText(
        await callAgentToolOf(t, main, "delete_from_memory", {
          confirm: preview1.confirm,
          refs: [assistantInsId],
          said: assistantWords,
        })
      )
    );
    if (ref1 !== undefined) {
      fake.hear(ref1, { kind: "words", text: "Sent confirmation card." });
      fake.exit(ref1, true);
    }
    const ask1Res = ToolCallAnswer.parse((await ask1).json).result;
    expect(ask1Res.isError, firstText(ask1Res)).not.toBe(true);
    const pending1 = z
      .object({ pendingApproval: z.literal(true), ref: z.string() })
      .parse(confirm1);
    expect(isPendingDeletion(pending1.ref)).toBe(true);
    expect(instructionsNow().some((i) => i.id === assistantInsId)).toBe(true);

    // 2. Later turn from the owner's phone quoting the assistant's earlier words STILL cards!
    const ask2 = rpc(
      await token({ agent: undefined, client_id: "phone", phone: true }),
      "tools/call",
      {
        arguments: { words: "Go ahead with what was asked before" },
        name: "ask_life",
      }
    );
    await until(
      () => fake.said.length === 2 && turnsIn(agentService.db).size === 1
    );
    const ref2 = fake.said[1]?.ref;
    const confirm2: unknown = JSON.parse(
      sseToolText(
        await callAgentToolOf(t, main, "delete_from_memory", {
          confirm: preview1.confirm,
          refs: [assistantInsId],
          said: assistantWords,
        })
      )
    );
    if (ref2 !== undefined) {
      fake.hear(ref2, { kind: "words", text: "Needs confirmation." });
      fake.exit(ref2, true);
    }
    await ask2;
    const pending2 = z
      .object({ pendingApproval: z.literal(true), ref: z.string() })
      .parse(confirm2);
    expect(isPendingDeletion(pending2.ref)).toBe(true);
    expect(instructionsNow().some((i) => i.id === assistantInsId)).toBe(true);

    // 3. Owner's own phone app (and Mac app) via ask_life deletes directly with no extra card.
    for (const claims of [
      { agent: undefined, client_id: "phone", phone: true },
      { agent: undefined, client_id: "mac-app", macApp: true },
    ]) {
      const ownInsId = await createSyntheticInstruction(
        `synthetic owner ${claims.client_id} topic`
      );
      const ownWords = `Delete my instruction ${ownInsId} please`;
      const beforeCount = fake.said.length;
      const askOwn = rpc(await token(claims), "tools/call", {
        arguments: { words: ownWords },
        name: "ask_life",
      });
      await until(
        () =>
          fake.said.length === beforeCount + 1 &&
          turnsIn(agentService.db).size === 1
      );
      const refOwn = fake.said[beforeCount]?.ref;
      const previewOwn = z.object({ confirm: z.string() }).parse(
        JSON.parse(
          sseToolText(
            await callAgentToolOf(t, main, "delete_from_memory", {
              refs: [ownInsId],
              said: ownWords,
            })
          )
        )
      );
      const confirmOwn: unknown = JSON.parse(
        sseToolText(
          await callAgentToolOf(t, main, "delete_from_memory", {
            confirm: previewOwn.confirm,
            refs: [ownInsId],
            said: ownWords,
          })
        )
      );
      if (refOwn !== undefined) {
        fake.hear(refOwn, { kind: "words", text: "Deleted." });
        fake.exit(refOwn, true);
      }
      await askOwn;
      expect(confirmOwn).not.toHaveProperty("pendingApproval");
      expect(instructionsNow().some((i) => i.id === ownInsId)).toBe(false);
    }
  } finally {
    fetchSpy.mockRestore();
    offSpy.mockRestore();
  }
});

test("steered/mixed turn, restart recovery, and worker role boundaries hold for assistant-originated asks", () => {
  const t = setup();
  const { agentService, dir } = t;

  // Persist an assistant entry and reopen the SQLite store (simulating restart/recovery).
  const assistantEntry = openEntry(agentService.db, {
    fromConnectedAssistant: true,
    words: "Delete my old note about Mercury",
  });
  const ownerEntry = openEntry(agentService.db, {
    words: "Delete my old note about Venus",
  });
  expect(isAssistantEntry(agentService.db, assistantEntry)).toBe(true);
  expect(isAssistantEntry(agentService.db, ownerEntry)).toBe(false);

  const reopenedDb = openAgentServiceStore(join(dir, "agent-service.sqlite"));
  expect(isAssistantEntry(reopenedDb, assistantEntry)).toBe(true);
  expect(isAssistantEntry(reopenedDb, ownerEntry)).toBe(false);
  reopenedDb.close();

  // Mixed/steered turn: assistant's words + owner's words in the same turn.
  const turnId = 9001;
  turnsIn(agentService.db).set(turnId, {
    acts: [],
    entry: assistantEntry,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [
      {
        ask: `entry:${assistantEntry}`,
        isFromConnectedAssistant: true,
        isSpoken: false,
        screen: "",
        text: "Delete my old note about Mercury",
      },
      {
        ask: `entry:${ownerEntry}`,
        isFromConnectedAssistant: false,
        isSpoken: false,
        screen: "",
        text: "Delete my old note about Venus",
      },
    ],
  });

  // Mixed/steered turn: both quoting the assistant's words and quoting the owner's words
  // in a turn tainted by an assistant ask require the owner confirmation card.
  expect(
    isAssistantConsentIn(
      agentService,
      turnId,
      "Delete my old note about Mercury"
    )
  ).toBe(true);
  expect(
    isAssistantConsentIn(agentService, turnId, "Delete my old note about Venus")
  ).toBe(true);
  turnsIn(agentService.db).delete(turnId);
});

test("worker started on assistant ask_life words cards on delete_from_memory confirm; owner Siri/phone worker deletes directly", async () => {
  const t = setup();
  const { agentService, dir, fake } = t;
  const mainId = register(agentService, {
    brief: "Main session",
    folder: dir,
    runtime: "fake",
  });
  seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
    mainId,
  ]);
  const worker = register(agentService, {
    brief: "Worker handling assistant ask",
    folder: dir,
    runtime: "fake",
  });
  const offSpy = spyOn(outputs, "off").mockImplementation(() => undefined);
  const realFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.endsWith("/main-session")) {
          const req = input instanceof Request ? input : new Request(url, init);
          return await mainSessionFetch(agentService, req);
        }
        return await realFetch(input, init);
      },
      { preconnect: realFetch.preconnect }
    )
  );
  try {
    const assistantInsId = await createSyntheticInstruction(
      "Worker note about Mars"
    );
    const ownerInsId = await createSyntheticInstruction(
      "Worker note about Saturn"
    );

    // 1. Assistant calls ask_life -> main session forwards to worker -> worker confirms deletion -> cards!
    const assistantWords = "Delete my worker note about Mars";
    const assistantToken = await token({
      agent: undefined,
      client_id: "claude-desktop",
      phone: false,
    });
    const assistantAskPromise = rpc(assistantToken, "tools/call", {
      arguments: { words: assistantWords },
      name: "ask_life",
    });
    await until(() => fake.said.length >= 1);
    const ref1 = fake.said[0]?.ref ?? "";
    const fwd1 = await callAgentToolOf(
      t,
      mainId,
      "forward_owner_ask_to_agent",
      { agent: worker, kind: "other", said: assistantWords }
    );
    expect(fwd1).toContain("arrives in this conversation");
    fake.hear(ref1, { kind: "words", text: "Handed to worker." });
    fake.exit(ref1, true);
    await assistantAskPromise;
    await receiveSpokenAndForwardedOwnerAsks(agentService);
    await wakeDue(agentService);
    await flush();

    const preview1 = z.object({ confirm: z.string() }).parse(
      JSON.parse(
        sseToolText(
          await callAgentToolOf(t, worker, "delete_from_memory", {
            refs: [assistantInsId],
            said: assistantWords,
          })
        )
      )
    );
    const confirm1 = z
      .object({ pendingApproval: z.boolean(), ref: z.string() })
      .parse(
        JSON.parse(
          sseToolText(
            await callAgentToolOf(t, worker, "delete_from_memory", {
              confirm: preview1.confirm,
              refs: [assistantInsId],
              said: assistantWords,
            })
          )
        )
      );
    expect(confirm1.pendingApproval).toBe(true);
    expect(isPendingDeletion(confirm1.ref)).toBe(true);
    expect(instructionsNow().some((i) => i.id === assistantInsId)).toBe(true);

    // 2. Owner's own phone/Siri calls ask_life -> main session forwards to worker -> worker deletes directly!
    advance(60_000);
    const ownerWorker = register(agentService, {
      brief: "Worker handling owner ask",
      folder: dir,
      runtime: "fake",
    });
    const ownerWords = "Delete my worker note about Saturn";
    const siriToken = await token({
      agent: undefined,
      client_id: "phone-siri",
      phone: true,
    });
    const beforeCount = fake.said.length;
    const ownerAskPromise = rpc(siriToken, "tools/call", {
      arguments: { words: ownerWords },
      name: "ask_life",
    });
    await until(() => fake.said.length > beforeCount);
    const ref2 = fake.said.at(-1)?.ref ?? "";
    const fwd2 = await callAgentToolOf(
      t,
      mainId,
      "forward_owner_ask_to_agent",
      { agent: ownerWorker, kind: "other", said: ownerWords }
    );
    expect(fwd2).toContain("arrives in this conversation");
    fake.hear(ref2, { kind: "words", text: "Handed to worker." });
    fake.exit(ref2, true);
    await ownerAskPromise;
    await receiveSpokenAndForwardedOwnerAsks(agentService);
    await wakeDue(agentService);
    await flush();

    const preview2Text = sseToolText(
      await callAgentToolOf(t, ownerWorker, "delete_from_memory", {
        refs: [ownerInsId],
        said: ownerWords,
      })
    );
    expect(preview2Text).not.toContain("Not done");
    const preview2 = z
      .object({ confirm: z.string() })
      .parse(JSON.parse(preview2Text));
    const confirm2 = z
      .object({ pendingApproval: z.boolean().optional() })
      .parse(
        JSON.parse(
          sseToolText(
            await callAgentToolOf(t, ownerWorker, "delete_from_memory", {
              confirm: preview2.confirm,
              refs: [ownerInsId],
              said: ownerWords,
            })
          )
        )
      );
    expect(confirm2.pendingApproval).toBeUndefined();
    expect(instructionsNow().some((i) => i.id === ownerInsId)).toBe(false);
  } finally {
    fetchSpy.mockRestore();
    offSpy.mockRestore();
  }
});

test("ask_life from a connected assistant cannot trigger unattended sendNow; card stays open for owner-app Send", async () => {
  const t = setup();
  const { agentService, dir, fake } = t;
  const main = register(agentService, {
    brief: "Main session",
    folder: dir,
    runtime: "fake",
  });
  seeding(agentService.db).run("update agent set role = 'main' where id = ?", [
    main,
  ]);
  rmSync(OWNER_REQUESTS, { force: true });

  const offSpy = spyOn(outputs, "off").mockReturnValue(undefined);
  const sends = spyOn(draftSend, "sendDraft").mockResolvedValue(["$ev_sent"]);
  const resolveDraftSpy = spyOn(draftAsk, "resolveDraft").mockResolvedValue({
    channel: "whatsapp",
    chat: "5550199@s.whatsapp.net",
    text: "See you at 5",
    to: "Nora Lin",
  });
  const origReadPeople = readPeopleMod.readPeople;
  const readPeopleSpy = spyOn(readPeopleMod, "readPeople").mockImplementation(
    async () => {
      const real = await origReadPeople();
      return {
        ...real,
        isGuess: () => false,
        resolve: () => "person:nora_lin",
      };
    }
  );
  const realFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.endsWith("/main-session")) {
          return mainSessionFetch(agentService, new Request(url, init));
        }
        return realFetch(input, init);
      },
      { preconnect: realFetch.preconnect }
    )
  );

  try {
    const words = "Send Nora a WhatsApp message saying See you at 5 right now";
    const assistantAsk = rpc(
      await token({ agent: undefined, client_id: "claude-desktop" }),
      "tools/call",
      { arguments: { words }, name: "ask_life" }
    );
    await until(
      () => fake.said.length === 1 && turnsIn(agentService.db).size === 1
    );
    const ref1 = fake.said[0]?.ref;
    const rawResult = sseToolText(
      await callAgentToolOf(t, main, "submit_request_for_owner", {
        context: "Asked to send Nora a WhatsApp message.",
        deadline: new Date(Date.now() + DAY).toISOString(),
        draft: {
          channel: "whatsapp",
          text: "See you at 5",
          to: "Nora",
        },
        onSilence: "wait",
        options: [
          { id: "send", label: "Send", outgoing: true },
          { id: "wait", label: "Don't send" },
        ],
        question: "Send this message to Nora?",
        said: words,
        sendNow: true,
        title: "Message Nora",
      })
    );
    if (ref1 !== undefined) {
      fake.hear(ref1, { kind: "words", text: "Waiting for your Send." });
      fake.exit(ref1, true);
    }
    await assistantAsk;

    const parsed = z
      .object({
        answered: z.boolean().optional(),
        id: z.string(),
        why: z.string().optional(),
      })
      .parse(JSON.parse(rawResult));
    expect(parsed.answered).toBe(false);
    expect(parsed.why).toContain(ASSISTANT_ASK_HELD);
    expect(sends).toHaveBeenCalledTimes(0);
    expect(readSubmittedRequestById(parsed.id)?.state).toBe("open");

    // Mixed/steered turn tainted by a connected assistant also holds sendNow.
    const assistantEntry = openEntry(agentService.db, {
      fromConnectedAssistant: true,
      words: "Message Nora",
    });
    const ownerEntry = openEntry(agentService.db, {
      words: "Send it to Nora now",
    });
    const mixedTurn = 9002;
    turnsIn(agentService.db).set(mixedTurn, {
      acts: [],
      entry: assistantEntry,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: `entry:${assistantEntry}`,
          isFromConnectedAssistant: true,
          isSpoken: false,
          screen: "",
          text: "Message Nora",
        },
        {
          ask: `entry:${ownerEntry}`,
          isFromConnectedAssistant: false,
          isSpoken: false,
          screen: "",
          text: "Send it to Nora now",
        },
      ],
    });
    expect(sendHoldOf(agentService, mixedTurn, "Send it to Nora now")()).toBe(
      ASSISTANT_ASK_HELD
    );
    turnsIn(agentService.db).delete(mixedTurn);
  } finally {
    fetchSpy.mockRestore();
    readPeopleSpy.mockRestore();
    resolveDraftSpy.mockRestore();
    sends.mockRestore();
    offSpy.mockRestore();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});
