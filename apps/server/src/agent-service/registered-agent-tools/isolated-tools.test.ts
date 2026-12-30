import { describe, expect, it, spyOn } from "bun:test";

import type { AgentPower } from "../../core/agent-role";
import { CHAT_LOOKUPS } from "../../core/agent-tool-wire";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import * as platform from "../../core/platform";
import { ASK_TOLD } from "../../events/events";
import { ask as recordAsk } from "../../host/acts/asks";
import { openAssignment, register } from "../assignments/assignment-writes";
import { askAssignment } from "../main-session/main-questions";
import type { TurnCredentialGrant } from "../runtimes/session-tool-credentials";
import {
  issueTurnCredential,
  revokeTurnCredential,
  setTurnCredentialPower,
  setTurnCredentialSubject,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { seeding, setup } from "../test-support/test-agent-service";
import type {
  IsolatedToolCallResult,
  IsolatedToolListResult,
} from "./isolated-tools";
import {
  isolatedToolsOf,
  MAX_ISOLATED_TOOL_RESPONSE_BYTES,
} from "./isolated-tools";

const EXPECTED_AGENT_CONTEXT_TOOLS = [
  "mcp__agent_service__read_agent_turn_context",
  "mcp__agent_service__read_assignment_question",
  "mcp__agent_service__read_forwarded_owner_ask",
];

const EXCLUDED_TOOLS = [
  "mcp__agent_service__finish_assignment",
  "mcp__agent_service__set_assignment_wake_conditions",
  "mcp__agent_service__replace_matter_work_notes",
  "mcp__agent_service__answer_assignment_question",
  "mcp__agent_service__submit_request_for_owner",
  "mcp__agent_service__create_matter",
  "mcp__agent_service__drop_own_matter",
  "mcp__agent_service__end_matter_steps",
  "mcp__agent_service__report_work_result",
  "mcp__agent_service__keep_picture",
  "mcp__agent_service__read_signed_in_site",
  "mcp__agent_service__act_on_signed_in_site",
  "mcp__agent_service__run_read_only_on_second_mac",
  "mcp__agent_service__list_peers",
  "mcp__agent_service__ask_peer_life",
  "mcp__agent_service__reply_to_peer",
  "mcp__agent_service__read_web_pages",
  "mcp__agent_service__create_web_page_draft",
  "mcp__agent_service__publish_web_page",
  "mcp__agent_service__forward_owner_ask_to_agent",
  "mcp__agent_service__change_reminder",
  "mcp__agent_service__read_assignment",
  "mcp__life_connector__change_todo_item",
  "mcp__life_connector__change_directory_entry",
  "mcp__life_connector__correct_memory",
  "mcp__life_connector__read_life_conversation",
  "mcp__life_connector__run_read_only_on_second_mac",
  "mcp__t3__delegate_task",
];

function expectListResult(
  result: IsolatedToolListResult | IsolatedToolCallResult
): IsolatedToolListResult {
  if (!("tools" in result)) {
    throw new Error("Expected list result.");
  }
  return result;
}

function expectCallResult(
  result: IsolatedToolListResult | IsolatedToolCallResult
): IsolatedToolCallResult {
  if (!("content" in result)) {
    throw new Error("Expected call result.");
  }
  return result;
}

function createTurn(
  service: AgentService,
  options: {
    power?: AgentPower;
    role?: string | null;
    subjectId?: string | null;
  } = {}
): { assignmentId: string; grant: TurnCredentialGrant; id: string } {
  const id = register(service, {
    brief: "Synthetic bakery check for isolated tools",
    runtime: "fake",
  });
  if (options.role !== undefined && options.role !== null) {
    seeding(service.db).run("update agent set role = ? where id = ?", [
      options.role,
      id,
    ]);
  }
  const assignmentId = openAssignment(service, id, {
    ...(options.subjectId !== undefined && options.subjectId !== null
      ? { matter: options.subjectId }
      : {}),
    openedBy: "agent_service",
  });
  const turnId = Number(
    seeding(service.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, ?, ?)",
      [
        id,
        assignmentId,
        options.role === "main" ? "main ask" : "first turn",
        clock().toISOString(),
      ]
    ).lastInsertRowid
  );
  const grant = issueTurnCredential(service.db, {
    agentId: id,
    assignmentId,
    power: options.power ?? "full",
    subjectId: options.subjectId ?? null,
    turnId,
  });
  return { assignmentId, grant, id };
}

function forwardAsk(service: AgentService, assignmentId: string): string {
  const { id } = recordAsk(
    {
      at: clock().toISOString(),
      quote: "check the synthetic passport folder",
      ref: `tell-life:isolated-${assignmentId}`,
    },
    { agent: AGENT_SERVICE_ID, to: assignmentId },
    "connector",
    "his words through Ask Life to one agent"
  );
  seeding(service.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, '{}', ?)",
    [assignmentId, id, ASK_TOLD, clock().toISOString()]
  );
  return id;
}

describe("isolatedToolsOf (D05f revision 2)", () => {
  it("lists only positive read-only reader-role context and onlyLifeLookups connector tools with canonical names", async () => {
    const { agentService } = setup();
    const ownLife = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      for (const power of ["full", "reads"] as const) {
        const { grant } = createTurn(agentService, { power });
        const dispatch = isolatedToolsOf(agentService, grant, () => true);
        const listed = expectListResult(await dispatch({ operation: "list" }));
        const names = listed.tools.map((t) => t.name);
        const agentNames = names
          .filter((n) => n.startsWith("mcp__agent_service__"))
          .toSorted();
        const connectorNames = names.filter((n) =>
          n.startsWith("mcp__life_connector__")
        );

        expect(agentNames).toStrictEqual(EXPECTED_AGENT_CONTEXT_TOOLS);
        expect(connectorNames.length).toBeGreaterThan(0);
        for (const name of connectorNames) {
          expect(CHAT_LOOKUPS).toContain(
            name.slice("mcp__life_connector__".length)
          );
        }
        for (const excluded of EXCLUDED_TOOLS) {
          expect(names).not.toContain(excluded);
        }
        for (const tool of listed.tools) {
          expect(tool.name).toMatch(/^mcp__(agent_service|life_connector)__/u);
          expect(typeof tool.description).toBe("string");
          expect(tool.description.length).toBeGreaterThan(0);
          expect(typeof tool.inputSchema).toBe("object");
          expect(tool.inputSchema).not.toBeNull();
        }
        expect(
          Buffer.byteLength(JSON.stringify(listed), "utf8")
        ).toBeLessThanOrEqual(MAX_ISOLATED_TOOL_RESPONSE_BYTES);
        // Repeated discovery is refused.
        await expect(dispatch({ operation: "list" })).rejects.toThrow(
          "Repeated tool discovery"
        );
      }
    } finally {
      ownLife.mockRestore();
    }
  });

  it("scopes main role to connector lookups only and omits connector lookups when not reading this Life", async () => {
    const { agentService } = setup();
    const ownLife = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      const main = createTurn(agentService, { power: "full", role: "main" });
      const dispatchMain = isolatedToolsOf(
        agentService,
        main.grant,
        () => true
      );
      const mainList = expectListResult(
        await dispatchMain({ operation: "list" })
      );
      const mainNames = mainList.tools.map((t) => t.name);
      expect(
        mainNames.filter((n) => n.startsWith("mcp__agent_service__"))
      ).toStrictEqual([]);
      expect(
        mainNames.filter((n) => n.startsWith("mcp__life_connector__")).length
      ).toBeGreaterThan(0);
      await expect(
        dispatchMain({
          arguments: {},
          name: "mcp__agent_service__read_agent_turn_context",
          operation: "call",
        })
      ).rejects.toThrow();

      ownLife.mockReturnValue(false);
      const worker = createTurn(agentService, { power: "reads" });
      const dispatchSecondLife = isolatedToolsOf(
        agentService,
        worker.grant,
        () => true
      );
      const secondLifeList = expectListResult(
        await dispatchSecondLife({ operation: "list" })
      );
      expect(secondLifeList.tools.map((t) => t.name).toSorted()).toStrictEqual(
        EXPECTED_AGENT_CONTEXT_TOOLS
      );
      await expect(
        dispatchSecondLife({
          arguments: {},
          name: "mcp__life_connector__read_current_situation",
          operation: "call",
        })
      ).rejects.toThrow();
    } finally {
      ownLife.mockRestore();
    }
  });

  it("executes actual synthetic agent_service and life_connector reads and returns tool errors to the model", async () => {
    const { agentService } = setup();
    const ownLife = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      const worker = createTurn(agentService, { power: "full" });
      const other = createTurn(agentService, { power: "full" });
      const ownAsk = forwardAsk(agentService, worker.assignmentId);
      const otherAsk = forwardAsk(agentService, other.assignmentId);
      const question = askAssignment(
        agentService,
        worker.assignmentId,
        "Did you check the synthetic invoice?"
      );
      if ("error" in question) {
        throw new Error(question.error);
      }

      const dispatch = isolatedToolsOf(agentService, worker.grant, () => true);
      await dispatch({ operation: "list" });

      const ctx = expectCallResult(
        await dispatch({
          arguments: {},
          name: "mcp__agent_service__read_agent_turn_context",
          operation: "call",
        })
      );
      expect(ctx.isError).toBeUndefined();
      expect(ctx.content[0]?.text).toContain("## Events waiting");
      expect(ctx.content[0]?.text).toContain(question.id);

      const askRes = expectCallResult(
        await dispatch({
          arguments: { ask: ownAsk },
          name: "mcp__agent_service__read_forwarded_owner_ask",
          operation: "call",
        })
      );
      expect(askRes.isError).toBeUndefined();
      expect(askRes.content[0]?.text).toContain(
        "check the synthetic passport folder"
      );

      const crossAssignment = expectCallResult(
        await dispatch({
          arguments: { ask: otherAsk },
          name: "mcp__agent_service__read_forwarded_owner_ask",
          operation: "call",
        })
      );
      expect(crossAssignment.isError).toBe(true);
      expect(crossAssignment.content[0]?.text).not.toContain(
        "check the synthetic passport folder"
      );

      const qRes = expectCallResult(
        await dispatch({
          arguments: { question: question.id },
          name: "mcp__agent_service__read_assignment_question",
          operation: "call",
        })
      );
      expect(qRes.isError).toBeUndefined();
      expect(qRes.content[0]?.text).toContain(
        "Did you check the synthetic invoice?"
      );

      const situation = expectCallResult(
        await dispatch({
          arguments: {},
          name: "mcp__life_connector__read_current_situation",
          operation: "call",
        })
      );
      expect(situation.isError).toBeUndefined();
      expect(situation.content[0]?.type).toBe("text");
      expect(situation.content[0]?.text.length).toBeGreaterThan(0);

      const invalidArgs = expectCallResult(
        await dispatch({
          arguments: { date: "not-a-date" },
          name: "mcp__life_connector__read_day",
          operation: "call",
        })
      );
      expect(invalidArgs.isError).toBe(true);
      expect(invalidArgs.content[0]?.text).toContain("Invalid arguments");
    } finally {
      ownLife.mockRestore();
    }
  });

  it("refuses unlisted, write, file, network, plugin, command, delegation and malformed tool calls", async () => {
    const { agentService } = setup();
    const ownLife = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      const { grant } = createTurn(agentService, { power: "full" });
      const dispatch = isolatedToolsOf(agentService, grant, () => true);
      await dispatch({ operation: "list" });

      for (const name of [
        ...EXCLUDED_TOOLS,
        "read_day",
        "",
        "mcp__agent_service__",
        "mcp__other__read_day",
        "mcp__agent_service__read_agent_turn_context;whoami",
        "mcp__life_connector__plugin_escape",
      ]) {
        await expect(
          dispatch({ arguments: {}, name, operation: "call" })
        ).rejects.toThrow();
      }

      const rawCall = (input: unknown): Promise<unknown> =>
        Promise.resolve(Reflect.apply(dispatch, undefined, [input]));

      await expect(
        rawCall({
          arguments: [],
          name: "mcp__agent_service__read_agent_turn_context",
          operation: "call",
        })
      ).rejects.toThrow("Invalid isolated tool call arguments");

      await expect(rawCall({ operation: "ping" })).rejects.toThrow(
        "Unsupported isolated tool operation"
      );
    } finally {
      ownLife.mockRestore();
    }
  });

  it("throws on grant loss, mutation, inactive agent, closed turn and disallowed roles", async () => {
    const { agentService } = setup();
    const ownLife = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      // live() callback turns false
      let isLive = true;
      const first = createTurn(agentService, { power: "full" });
      const dispatchFirst = isolatedToolsOf(
        agentService,
        first.grant,
        () => isLive
      );
      await dispatchFirst({ operation: "list" });
      isLive = false;
      await expect(
        dispatchFirst({
          arguments: {},
          name: "mcp__agent_service__read_agent_turn_context",
          operation: "call",
        })
      ).rejects.toThrow("no longer live");

      // revoked credential
      const second = createTurn(agentService, { power: "full" });
      const dispatchSecond = isolatedToolsOf(
        agentService,
        second.grant,
        () => true
      );
      revokeTurnCredential(agentService.db, second.grant.turnId);
      await expect(dispatchSecond({ operation: "list" })).rejects.toThrow(
        "no longer valid"
      );

      // mutated power or subject on live credential
      const third = createTurn(agentService, { power: "full" });
      const dispatchThird = isolatedToolsOf(
        agentService,
        third.grant,
        () => true
      );
      setTurnCredentialPower(agentService.db, third.grant.turnId, "reads");
      await expect(dispatchThird({ operation: "list" })).rejects.toThrow(
        "no longer valid"
      );

      const fourth = createTurn(agentService, {
        power: "full",
        subjectId: "mat_original",
      });
      const dispatchFourth = isolatedToolsOf(
        agentService,
        fourth.grant,
        () => true
      );
      setTurnCredentialSubject(
        agentService.db,
        fourth.grant.turnId,
        "mat_changed"
      );
      await expect(dispatchFourth({ operation: "list" })).rejects.toThrow(
        "no longer valid"
      );

      // inactive agent refused even for read_agent_turn_context
      const fifth = createTurn(agentService, { power: "reads" });
      const dispatchFifth = isolatedToolsOf(
        agentService,
        fifth.grant,
        () => true
      );
      seeding(agentService.db).run(
        "update agent set status = 'stopped' where id = ?",
        [fifth.id]
      );
      await expect(
        dispatchFifth({
          arguments: {},
          name: "mcp__agent_service__read_agent_turn_context",
          operation: "call",
        })
      ).rejects.toThrow("not active");

      // disallowed roles (plugin_chat, reminders, peers, host_update)
      for (const role of ["plugin_chat", "reminders", "peers", "host_update"]) {
        const disallowed = createTurn(agentService, { power: "reads", role });
        const dispatchRole = isolatedToolsOf(
          agentService,
          disallowed.grant,
          () => true
        );
        await expect(dispatchRole({ operation: "list" })).rejects.toThrow(
          "not permitted"
        );
      }
    } finally {
      ownLife.mockRestore();
    }
  });

  it("enforces the 2 MiB response byte limit on both list and call", async () => {
    const { agentService } = setup();
    const ownLife = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      expect(MAX_ISOLATED_TOOL_RESPONSE_BYTES).toBe(2 * 1024 * 1024);

      const listedTurn = createTurn(agentService, { power: "reads" });
      const tightList = isolatedToolsOf(
        agentService,
        listedTurn.grant,
        () => true,
        512
      );
      await expect(tightList({ operation: "list" })).rejects.toThrow(
        "exceeds 2 MiB limit"
      );

      const callTurn = createTurn(agentService, { power: "reads" });
      const tightCall = isolatedToolsOf(
        agentService,
        callTurn.grant,
        () => true,
        64
      );
      await expect(
        tightCall({
          arguments: {},
          name: "mcp__agent_service__read_agent_turn_context",
          operation: "call",
        })
      ).rejects.toThrow("exceeds 2 MiB limit");
    } finally {
      ownLife.mockRestore();
    }
  });
});
