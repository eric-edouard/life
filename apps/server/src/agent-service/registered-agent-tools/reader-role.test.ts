import { describe, expect, it } from "bun:test";

import { z } from "zod";

import type { AgentPower } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { ASK_TOLD } from "../../events/events";
import { ask as recordAsk } from "../../host/acts/asks";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { openAssignment, register } from "../assignments/assignment-writes";
import { askAssignment } from "../main-session/main-questions";
import {
  agentToolConnectionOf,
  issueTurnCredential,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { seeding, setup } from "../test-support/test-agent-service";
import { agentToolRequestHandler } from "./agent-tool-server";

// A turn of read-only power (`AgentPower` `reads`) gets the reader's tools at its agent tool server, whatever its runtime
// let through: a card, its own assignment's lifecycle and what he forwarded or asked of it, beside the connector's reads (`agent-tool-server.test.ts`). Nothing
// else of Life's.

/** The reader's whole agent tool server. */
const READER_TOOLS = [
  "answer_assignment_question",
  "finish_assignment",
  "read_agent_turn_context",
  "read_assignment_question",
  "read_forwarded_owner_ask",
  "replace_matter_work_notes",
  "set_assignment_wake_conditions",
  "submit_request_for_owner",
];

interface TurnKey {
  assignment: string;
  id: string;
  key: string;
}

interface ToolsAnswer {
  error?: { message: string };
  result?: {
    content?: { text: string }[];
    isError?: boolean;
    tools?: {
      inputSchema?: { properties?: Record<string, unknown> };
      name: string;
    }[];
  };
}

const DATA_PREFIX = "data:";

/** A made-up worker on a matter an unknown sender opened, with a turn of `power` and its key. */
const turnOf = (agentService: AgentService, power: AgentPower): TurnKey => {
  const id = register(agentService, {
    brief: "Test brief: a made-up bakery's order",
    runtime: "fake",
  });
  const assignment = openAssignment(agentService, id, {
    matter: "mat_unknown_sender",
    openedBy: "agent_service",
  });
  const turnId = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'first turn', '2026-11-18T09:00:00.000Z')",
      [id, assignment]
    ).lastInsertRowid
  );
  const { key } = issueTurnCredential(agentService.db, {
    agentId: id,
    assignmentId: assignment,
    power,
    subjectId: "mat_unknown_sender",
    turnId,
  });
  return { assignment, id, key };
};

/** Agent `id`'s answer to one JSON-RPC call at `path` with `key`. */
const rpc = async (
  agentService: AgentService,
  id: string,
  key: string,
  body: { method: string; params?: object }
): Promise<ToolsAnswer> => {
  const res = await agentToolRequestHandler(agentService)(
    new Request(`http://127.0.0.1/mcp/${id}`, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", ...body }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const text = await res.text();
  const data = text.split("\n").find((l) => l.startsWith(DATA_PREFIX));
  const ToolsAnswerSchema = z.object({
    error: z.object({ message: z.string() }).optional(),
    result: z
      .object({
        content: z.array(z.object({ text: z.string() })).optional(),
        isError: z.boolean().optional(),
        tools: z.array(z.object({ name: z.string() })).optional(),
      })
      .optional(),
  });
  const answer: ToolsAnswer = ToolsAnswerSchema.parse(
    JSON.parse(
      typeof data === "string" && data !== ""
        ? data.slice(DATA_PREFIX.length)
        : "{}"
    )
  );
  return answer;
};

const namesOf = async (
  agentService: AgentService,
  id: string,
  key: string
): Promise<string[]> =>
  (
    (await rpc(agentService, id, key, { method: "tools/list" })).result
      ?.tools ?? []
  ).map((t) => t.name);

describe("the reader role", () => {
  it("lists only a card, its own assignment's lifecycle and his words to it; a full turn of the same work lists a worker's", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    expect(
      (await namesOf(agentService, reader.id, reader.key)).toSorted((a, b) =>
        a.localeCompare(b)
      )
    ).toStrictEqual(READER_TOOLS);
    const worker = turnOf(agentService, "full");
    const workerTools = await namesOf(agentService, worker.id, worker.key);
    expect(workerTools).toContain("create_matter");
    expect(workerTools).toContain("read_contested_request");
    expect(workerTools.length).toBeGreaterThan(READER_TOOLS.length);
  });

  it("refuses a worker's tool it does not list, even called by name", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    const called = await rpc(agentService, reader.id, reader.key, {
      method: "tools/call",
      params: {
        arguments: { ask: "evt_made_up", name: "A made-up matter" },
        name: "create_matter",
      },
    });
    const said = called.error?.message ?? called.result?.content?.[0]?.text;
    expect(called.error !== undefined || called.result?.isError === true).toBe(
      true
    );
    expect(said).toContain("create_matter");
  });

  it("rejects an empty key while a full-power turn credential keeps a worker's tools", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    const full = turnOf(agentService, "full");
    const ungranted = await agentToolRequestHandler(agentService)(
      new Request(`http://127.0.0.1/mcp/${reader.id}`, {
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
        headers: {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${agentToolConnectionOf(reader.id).key}`,
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    expect(ungranted.status).toBe(401);
    expect(await namesOf(agentService, full.id, full.key)).toContain(
      "create_matter"
    );
  });
});

/** What tool `name` answers `turn`, and whether it was refused. */
const callOf = async (
  agentService: AgentService,
  turn: TurnKey,
  name: string,
  args: object
): Promise<{ isRefused: boolean; text: string }> => {
  const called = await rpc(agentService, turn.id, turn.key, {
    method: "tools/call",
    params: { arguments: args, name },
  });
  const text = called.error?.message ?? called.result?.content?.[0]?.text ?? "";
  return {
    isRefused:
      called.error !== undefined ||
      called.result?.isError === true ||
      text.includes("Not done"),
    text,
  };
};

/** Words he forwarded to `turn`'s assignment, as the main session records and queues them; its ask's id. */
const forwardedTo = (
  agentService: AgentService,
  { assignment }: TurnKey
): string => {
  const { id } = recordAsk(
    {
      at: clock().toISOString(),
      quote: "order the test cake",
      ref: `tell-life:reader-${assignment}`,
    },
    { agent: AGENT_SERVICE_ID, to: assignment },
    "connector",
    "his words through Ask Life to one agent"
  );
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, '{}', ?)",
    [assignment, id, ASK_TOLD, clock().toISOString()]
  );
  return id;
};

describe("his words to a reader", () => {
  it("reads what he forwarded to its own assignment, never another's", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    const other = turnOf(agentService, "reads");
    const ask = forwardedTo(agentService, reader);
    const own = await callOf(agentService, reader, "read_forwarded_owner_ask", {
      ask,
    });
    expect(own.text).toContain("order the test cake");
    const others = await callOf(
      agentService,
      other,
      "read_forwarded_owner_ask",
      { ask }
    );
    expect(others.isRefused).toBe(true);
    expect(others.text).not.toContain("order the test cake");
  });
});

describe("his question to a reader", () => {
  it("reads and answers his question about its own assignment, never another's", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    const other = turnOf(agentService, "reads");
    const asked = askAssignment(
      agentService,
      reader.assignment,
      "Where is the test cake?"
    );
    if ("error" in asked) {
      throw new Error(asked.error);
    }
    const question = asked.id;
    const reply = { question, text: "It is being made." };
    const othersRead = await callOf(
      agentService,
      other,
      "read_assignment_question",
      { question }
    );
    expect(othersRead.isRefused).toBe(true);
    expect(othersRead.text).not.toContain("Where is the test cake?");
    const othersAnswer = await callOf(
      agentService,
      other,
      "answer_assignment_question",
      reply
    );
    expect(othersAnswer.isRefused).toBe(true);
    const own = await callOf(agentService, reader, "read_assignment_question", {
      question,
    });
    expect(own.text).toContain("Where is the test cake?");
    const answered = await callOf(
      agentService,
      reader,
      "answer_assignment_question",
      reply
    );
    expect(answered.isRefused).toBe(false);
    expect(await asked.reply).toBe("It is being made.");
  });
});

describe("a reader withdrawing a card", () => {
  it("refuses submit_request_for_owner withdraw on a reads turn through the MCP caller", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    const { id: cardId } = await submitOwnerRequest(
      AGENT_SERVICE_ID,
      {
        agent: reader.id,
        ask: "Decide it",
        context: "A made-up reason to ask.",
        deadline: new Date(clock().getTime() + 86_400_000).toISOString(),
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        push: "none",
        question: "Test: order it?",
        recommended: "yes",
        title: "a test",
      },
      clock(),
      undefined,
      {
        assignment: reader.assignment,
        claim: (_subject, _matter, _id, _replacing, write) =>
          write({ assignment: reader.assignment }),
      }
    );
    const listed = await rpc(agentService, reader.id, reader.key, {
      method: "tools/list",
    });
    const submitTool = listed.result?.tools?.find(
      (t) => t.name === "submit_request_for_owner"
    );
    expect(
      Object.keys(submitTool?.inputSchema?.properties ?? {})
    ).not.toContain("withdraw");
    const withdrawn = await callOf(
      agentService,
      reader,
      "submit_request_for_owner",
      {
        why: "obsolete",
        withdraw: cardId,
      }
    );
    expect(withdrawn.isRefused).toBe(true);
    expect(withdrawn.text).toContain("Unknown argument `withdraw`");
    expect(agentQuestionsNow().find((d) => d.id === cardId)?.state).toBe(
      "open"
    );
  });

  it("refuses withdraw when the live turn credential is reads even if the assignment itself resolves to full", async () => {
    const { agentService } = setup();
    const reader = turnOf(agentService, "reads");
    // Assignment opened by owner resolves to `full` via `readAssignmentPower`, while the turn credential stays `reads`.
    seeding(agentService.db).run(
      "update assignment set opened_by = 'owner' where id = ?",
      [reader.assignment]
    );
    const { id: cardId } = await submitOwnerRequest(
      AGENT_SERVICE_ID,
      {
        agent: reader.id,
        ask: "Decide it",
        context: "A made-up reason to ask.",
        deadline: new Date(clock().getTime() + 86_400_000).toISOString(),
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        push: "none",
        question: "Test: order it?",
        recommended: "yes",
        title: "a test",
      },
      clock(),
      undefined,
      {
        assignment: reader.assignment,
        claim: (_subject, _matter, _id, _replacing, write) =>
          write({ assignment: reader.assignment }),
      }
    );
    const withdrawn = await callOf(
      agentService,
      reader,
      "submit_request_for_owner",
      {
        why: "obsolete",
        withdraw: cardId,
      }
    );
    expect(withdrawn.isRefused).toBe(true);
    expect(withdrawn.text).toContain("Unknown argument `withdraw`");
    expect(agentQuestionsNow().find((d) => d.id === cardId)?.state).toBe(
      "open"
    );
  });
});
