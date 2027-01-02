import { expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import * as openQuestions from "../../agent-service-reads/open-questions";
import * as threadReads from "../../agent-service-reads/thread-reads";
import type { AgentPower } from "../../core/agent-role";
import { clock } from "../../core/clock";
import * as outputs from "../../core/outputs";
import * as platform from "../../core/platform";
import { setSettings, settings } from "../../core/settings";
import { voiceChannelOf } from "../../events/event-channels";
import { saysOf } from "../../host/http/mcp-tool";
import { canSignInNow } from "../../memory/asks/sign-in-ready";
import {
  ADMIN_IS_A_WORKERS,
  BROWSER_IS_A_WORKERS,
  SIGN_IN_IS_A_WORKERS,
} from "../../memory/needs-owner/submit-owner-request-parts";
import { openById } from "../../memory/reads/open-by-id";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { BLOCKS, blockGuideOf } from "../../wire/answer-blocks";
import { register } from "../assignments/assignment-writes";
import { sendRefusalOf } from "../runtimes/tool-guard";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  agentToolRpcOf,
  fetchAtReadsOf,
  listAgentTools,
  on,
  seeding,
} from "../test-support/test-agent-service";
import { readsServerOf } from "./agent-tool-mcp";
import { mainSessionToolsOf } from "./main-session-tools";
import { outsideWorkToolsOf } from "./outside-work-tools";
import { workToolsOf } from "./work-tools";

const dir = mkdtempSync(join(tmpdir(), "agent-tools-roles-"));
const service: AgentService = {
  db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

const agent = (brief = "Test brief: a made-up bakery's order"): string => {
  const id = register(service, { brief, folder: dir, runtime: "fake" });
  seeding(service.db).run("update agent set link = ? where id = ?", [
    `fake://${id}`,
    id,
  ]);
  const assignment = on(service, id).id;
  seeding(service.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'first turn', ?)",
    [id, assignment, clock().toISOString()]
  );
  return id;
};

/** The one agent of a standing role (`one_agent_per_role`), made once. */
const ofRole = (role: "host_update" | "main" | "peers" | "reminders") => {
  const held = agentInRole(service.db, role)?.id;
  if (held !== undefined && held !== "") {
    return held;
  }
  const id = agent(`Test brief: a made-up ${role}`);
  seeding(service.db).run("update agent set role = ? where id = ?", [role, id]);
  return id;
};

/** What the agent tool server of an agent of each role lists, every tool offered: his own Life, his to-do list and `told-life` on. */
async function everyRoleToolServer() {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const todoList = spyOn(outputs, "isOn").mockReturnValue(true);
  const wasSources = settings().sources;
  setSettings({ sources: [...new Set([...wasSources, "told-life" as const])] });
  try {
    return {
      main: await listAgentTools(service, ofRole("main")),
      worker: await listAgentTools(service, agent()),
    };
  } finally {
    own.mockRestore();
    todoList.mockRestore();
    setSettings({ sources: wasSources });
  }
}

/** What agent `id`'s reads beside its agent tool server list. */
const readsListOf = async (id: string, power: AgentPower) =>
  z
    .object({
      result: z.object({
        tools: z.array(
          z.object({
            _meta: z.record(z.string(), z.unknown()).optional(),
            description: z.string(),
            name: z.string(),
          })
        ),
      }),
    })
    .parse(
      JSON.parse(
        (
          await agentToolRpcOf(
            service,
            "reads",
            id,
            { method: "tools/list" },
            power
          )
        )
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5) ?? "{}"
      )
    ).result.tools;

const ConnectorToolsResponse = z.object({
  result: z.object({
    tools: z.array(z.object({ name: z.string() })),
  }),
});

// Reach: what a role's listing and its tool pages point to is there for that role. Every `ask/<tool>` it is shown opens
// on its reads, and a Life tool it is shown but cannot call is named only to say who does that (the reviewed list
// below), never as a step for it to take.
const NAMED_FOR_ANOTHER_ROLE = [
  "main: ask/draft names read_events_since_cursor",
  "main: ask/read_matters names read_people_and_organization_pictures",
  "main: ask/read_pending_owner_requests names answer_request_for_owner",
  "main: ask/read_people_and_organizations names answer_request_for_owner",
  "main: ask/submit_request_for_owner names read_contested_request",
  "main: ask/submit_request_for_owner names read_events_since_cursor",
  "main: read_pending_owner_requests names answer_request_for_owner",
  "reader: ask/draft names read_events_since_cursor",
  "reader: ask/read_instructions names apply_owner_instruction",
  "reader: ask/read_instructions names delete_from_memory",
  "reader: ask/read_matters names read_people_and_organization_pictures",
  "reader: ask/read_pending_owner_requests names answer_request_for_owner",
  "reader: ask/read_pending_owner_requests names save_owner_words_to_memory",
  "reader: ask/read_people_and_organizations names answer_request_for_owner",
  "reader: ask/read_registered_agents names change_registered_agent",
  "reader: ask/read_settings names change_local_chat_state",
  "reader: ask/read_settings names change_setting",
  "reader: ask/read_settings names open_mac_setup_step",
  "reader: ask/read_settings names revoke_paired_app",
  "reader: ask/submit_request_for_owner names read_contested_request",
  "reader: ask/submit_request_for_owner names read_events_since_cursor",
  "reader: read_life_calendar_appointment names remove_or_restore_life_appointment",
  "reader: read_open_todo_items names change_todo_item",
  "reader: read_pending_owner_requests names answer_request_for_owner",
  "worker: ask/change_todo_item names change_reminder",
  "worker: ask/draft names read_events_since_cursor",
  "worker: ask/read_matters names read_people_and_organization_pictures",
  "worker: ask/read_pending_owner_requests names answer_request_for_owner",
  "worker: ask/read_people_and_organizations names answer_request_for_owner",
  "worker: ask/read_settings names revoke_paired_app",
  "worker: ask/submit_request_for_owner names read_events_since_cursor",
  "worker: read_pending_owner_requests names answer_request_for_owner",
];

test("each role opens every tool page it is pointed to and is told to call only its own tools", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const todoList = spyOn(outputs, "isOn").mockReturnValue(true);
  try {
    const main =
      agentInRole(service.db, "main")?.id ??
      (() => {
        const id = agent("Test brief: a made-up main");
        seeding(service.db).run("update agent set role = 'main' where id = ?", [
          id,
        ]);
        return id;
      })();
    const roles = await Promise.all(
      (
        [
          ["main", main, "full"],
          ["worker", agent(), "full"],
          ["reader", agent(), "reads"],
        ] as const
      ).map(async ([role, id, power]) => ({
        id,
        listed: [
          ...(await listAgentTools(service, id, power)),
          ...(await readsListOf(id, power)),
        ],
        power,
        role,
      }))
    );
    // Each role loads its top-searched tools from both servers at start without a ToolSearch round trip.
    expect(
      roles.map(({ listed, role }) => [
        role,
        listed.flatMap((t) =>
          "_meta" in t &&
          Bun.deepEquals(t._meta, { "anthropic/alwaysLoad": true })
            ? t.name
            : []
        ),
      ])
    ).toEqual([
      [
        "main",
        [
          "answer_follow_up",
          "forward_owner_ask_to_agent",
          "change_reminder",
          "read_assignment",
          "submit_request_for_owner",
          "change_registered_agent",
          "search",
          "fetch",
          "read_day",
          "read_people_and_organizations",
          "read_chat_history",
          "read_matter",
          "read_registered_agents",
          "search_chat_messages",
        ],
      ],
      [
        "worker",
        [
          "set_assignment_wake_conditions",
          "finish_assignment",
          "end_matter_steps",
          "replace_matter_work_notes",
          "report_work_result",
          "submit_request_for_owner",
          "search",
          "fetch",
          "read_chat_history",
          "read_matter",
        ],
      ],
      [
        "reader",
        [
          "set_assignment_wake_conditions",
          "finish_assignment",
          "replace_matter_work_notes",
          "submit_request_for_owner",
          "search",
          "fetch",
          "read_chat_history",
          "read_matter",
        ],
      ],
    ]);
    const connector = ConnectorToolsResponse.parse(
      (await rpc(await token(), "tools/list")).json
    ).result.tools;
    const lifeTools = new Set(
      [...connector, ...roles.flatMap((r) => r.listed)].map((t) => t.name)
    );
    const named: string[] = [];
    const missing: string[] = [];
    for (const { id, listed, power, role } of roles) {
      const has = new Set(listed.map((t) => t.name));
      const texts: [string, string][] = listed.map((t) => [
        t.name,
        t.description,
      ]);
      const opened = new Set<string>();
      for (const [from, text] of texts) {
        for (const [, tool] of text.matchAll(/ask\/([a-z_]+)/g)) {
          const ref = `ask/${tool}`;
          if (!opened.has(ref)) {
            opened.add(ref);
            const page = await fetchAtReadsOf(service, id, ref, power);
            missing.push(
              ...(page.includes(`no page ${ref}`) ? [`${role}: ${ref}`] : [])
            );
            texts.push([ref, page]);
          }
        }
        for (const [, tool] of text.matchAll(/`([a-z_]+)`/g)) {
          if (
            tool !== undefined &&
            tool !== "" &&
            lifeTools.has(tool) &&
            !has.has(tool)
          ) {
            named.push(`${role}: ${from} names ${tool}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
    expect([...new Set(named)].toSorted((a, b) => a.localeCompare(b))).toEqual(
      NAMED_FOR_ANOTHER_ROLE
    );
  } finally {
    own.mockRestore();
    todoList.mockRestore();
  }
});

// Regression case `every-door-tool-passes-the-send-guard` (#2325): every tool the agent tool server offers, the optional ones on, goes through.
test("the send guard lets every tool of the agent tool server through", async () => {
  const names = Object.values(await everyRoleToolServer()).flatMap((tools) =>
    tools.map((t) => t.name)
  );
  expect(names).toContain("forward_owner_ask_to_agent");
  expect(
    names.flatMap((name) => {
      const why = sendRefusalOf(
        { tool_input: {}, tool_name: `mcp__agent_service__${name}` },
        {}
      );
      return why === undefined ? [] : [`${name}: ${why}`];
    })
  ).toEqual([]);
});

// Each tool declares the roles whose agent tool server lists it (`allowedAgentRoles`): the main session its acts on his words,
// and workers their own work. Pinned here, with what each role's agent tool server costs its agent to read (lowered as texts shrink): its longest description and all
// of them, in characters, as his own Life shows them (19 Dec 2026): every role's tools as short lines, their tool pages
// on the reads beside their agent tool server (`isReadingThisLife`).
const ROLE_TOOL_SERVERS: Record<
  "main" | "worker",
  { longest: number; tools: string[]; total: number }
> = {
  main: {
    longest: 750,
    tools: [
      "answer_follow_up",
      "apply_owner_instruction",
      "ask_owner_to_unlock_host",
      "ask_peer_life",
      "change_design",
      "change_directory_entry",
      "change_local_chat_state",
      "change_registered_agent",
      "change_reminder",
      "change_setting",
      "change_todo_item",
      "correct_memory",
      "create_matter",
      "create_web_page_draft",
      "delete_from_memory",
      "deliver_part",
      "forward_owner_ask_to_agent",
      "keep_file",
      "list_peers",
      "open_mac_setup_step",
      "publish_web_page",
      "read_assignment",
      "read_web_pages",
      "remove_or_restore_life_appointment",
      "request_host_update",
      "request_owner_face_id",
      "revoke_paired_app",
      "save_owner_words_to_memory",
      "set_reply_sound",
      "submit_request_for_owner",
      "take_down_web_page",
      "update_web_page_preferences",
    ],
    // Each tool as its short line, its tool page beside the agent tool server (`readsServerOf`); +150 for
    // `request_owner_face_id` (#4269, Face ID checks on his ask); +150 for
    // `publish_web_page` and `take_down_web_page`; +170 for `change_reminder` (23 Dec 2026);
    // +190 for `ask_peer_life` and `list_peers` (25 Dec 2026);
    // +280 for `deliver_part` (#5141, 25 Dec 2026).
    // +950 for short help pages told in the line instead of behind a `fetch`, and the owner's name for "he" (28 Dec 2026).
    // +140 for `set_reply_sound` (31 Dec 2026).
    total: 10_470,
  },
  worker: {
    longest: 850,
    tools: [
      "answer_assignment_question",
      "apply_owner_instruction",
      "ask_owner_to_unlock_host",
      "ask_peer_life",
      "change_design",
      "change_directory_entry",
      "change_local_chat_state",
      "change_registered_agent",
      "change_setting",
      "change_todo_item",
      "correct_memory",
      "create_matter",
      "create_web_page_draft",
      "delete_from_memory",
      "drop_own_matter",
      "end_matter_steps",
      "finish_assignment",
      "keep_file",
      "list_peers",
      "open_mac_setup_step",
      "publish_web_page",
      "read_agent_turn_context",
      "read_assignment_origin_conversation",
      "read_assignment_question",
      "read_contested_request",
      "read_forwarded_owner_ask",
      "read_web_pages",
      "read_work_result",
      "remove_or_restore_life_appointment",
      "replace_matter_work_notes",
      "report_work_result",
      "request_owner_face_id",
      "save_owner_words_to_memory",
      "set_assignment_wake_conditions",
      "submit_request_for_owner",
      "take_down_web_page",
    ],
    // +5000 for the eleven Life tools the main session alone had (his yes of 28 Dec 2026).
    total: 12_850,
  },
};

test("each role's agent tool server lists its own tools alone, within its description budget", async () => {
  const toolsByRole = await everyRoleToolServer();
  for (const role of ["main", "worker"] as const) {
    const tools = toolsByRole[role];
    const { longest, total, tools: names } = ROLE_TOOL_SERVERS[role];
    // A worker's read of a signed-in site is offered only once Life can sign in on this Mac.
    const offered =
      role === "worker" && canSignInNow()
        ? [...names, "act_on_signed_in_site", "read_signed_in_site"].toSorted(
            (a, b) => a.localeCompare(b)
          )
        : names;
    expect([role, tools.map((t) => t.name).toSorted()]).toEqual([
      role,
      offered,
    ]);
    const sizes = tools.map((t) => t.description.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(longest);
    expect(sizes.reduce((n, size) => n + size, 0)).toBeLessThanOrEqual(total);
    expect(tools.map((t) => t.description).join("")).not.toContain("{{owner}}");
  }
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    for (const narrow of ["reminders", "peers", "host_update"] as const) {
      const readNames = new Set(
        (await readsListOf(ofRole(narrow), "reads")).map((t) => t.name)
      );
      for (const omitted of [
        "read_agent_work",
        "read_design_catalog",
        "read_events_since_cursor",
        "read_integrations",
        "read_memory_changes",
        "read_processing_runs",
        "read_system_resource_samples",
      ]) {
        expect(
          readNames.has(omitted),
          `${narrow} /reads omits ${omitted}`
        ).toBe(false);
      }
    }
    // The setup list is for the turns that can act on the computer: the main session's and a worker's full ones.
    const worker = agent("Test brief: a made-up worker");
    for (const [id, power, isListed] of [
      [ofRole("main"), "full", true],
      [worker, "full", true],
      [worker, "reads", false],
    ] as const) {
      expect(
        (await readsListOf(id, power)).some(
          (t) => t.name === "read_integrations"
        ),
        `${id} ${power}`
      ).toBe(isListed);
    }
  } finally {
    own.mockRestore();
  }
});

// Prompts name the owner, never a pronoun; so does every tool text an agent reads (28 Dec 2026: "his" beside another man
// was ambiguous, and wrong for another owner).
test("tool-texts-name-the-owner: no list, argument or tool page of any role says he, him or his, and no slot is left", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const wasCalendar = settings().appointmentsCalendar;
  setSettings({
    appointmentsCalendar: { account: "a@example.com", calendar: "cal" },
  });
  const said: string[] = [];
  const check = (from: string, text: string) => {
    for (const [found] of text.matchAll(
      /.{0,40}(?:\b(?:he|him|his|himself)\b|\{\{owner\}\}).{0,20}/gi
    )) {
      said.push(`${from}: ${found}`);
    }
  };
  try {
    for (const [role, id, power] of [
      ["main", ofRole("main"), "full"],
      ["worker", agent(), "full"],
      ["reader", agent(), "reads"],
      ["reminders", ofRole("reminders"), "full"],
      ["peers", ofRole("peers"), "full"],
      ["host_update", ofRole("host_update"), "full"],
    ] as const) {
      for (const path of ["mcp", "reads"] as const) {
        check(
          `${role} ${path}`,
          await agentToolRpcOf(
            service,
            path,
            id,
            { method: "tools/list" },
            power
          )
        );
      }
      for (const name of readsServerOf(service, id).pages.keys()) {
        // The main brief's own block guide, which names the owner once at its top.
        if (name === "answer_blocks") {
          continue;
        }
        check(
          `${role} ask/${name}`,
          await fetchAtReadsOf(service, id, `ask/${name}`, power)
        );
      }
    }
  } finally {
    own.mockRestore();
    setSettings({ appointmentsCalendar: wasCalendar });
  }
  expect([...new Set(said)]).toEqual([]);
});

test("new-reads-by-role: his conversation is the main session's alone, the calendar and exact chat search the main session's, workers' and readers'", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const wasCalendar = settings().appointmentsCalendar;
  setSettings({
    appointmentsCalendar: { account: "a@example.com", calendar: "cal" },
  });
  const NEW = [
    "read_calendar",
    "read_chat_list",
    "read_life_conversation",
    "search_chat_messages",
  ];
  const heldBy = async (id: string, power: AgentPower) =>
    (await readsListOf(id, power))
      .map((t) => t.name)
      .filter((n) => NEW.includes(n))
      .toSorted();
  try {
    expect(await heldBy(ofRole("main"), "full")).toEqual(NEW);
    const shared = ["read_calendar", "read_chat_list", "search_chat_messages"];
    expect(await heldBy(agent(), "full")).toEqual(shared);
    expect(await heldBy(agent(), "reads")).toEqual(shared);
    for (const narrow of ["reminders", "peers", "host_update"] as const) {
      expect(await heldBy(ofRole(narrow), "full")).toEqual([]);
    }
    // What he hid in Life stays hidden, even asked for by name.
    for (const [name, args] of [
      ["read_chat_list", { includeHidden: true }],
      ["search_chat_messages", { includeHidden: true, q: "dinner" }],
      ["read_life_conversation", { includeHidden: true }],
    ] as const) {
      expect(
        await agentToolRpcOf(service, "reads", ofRole("main"), {
          method: "tools/call",
          params: { arguments: args, name },
        })
      ).toContain("the owner's own apps' only");
    }
  } finally {
    own.mockRestore();
    setSettings({ appointmentsCalendar: wasCalendar });
  }
});

test("main-told-every-wait: the main session's hand-over page names what an agent can wait for, speech only while Voice is on", () => {
  const voice = voiceChannelOf(dir);
  const pageWith = (block: () => string | null) => {
    const forward = mainSessionToolsOf({
      ...service,
      channels: [{ ...voice, block }],
    }).find((t) => t.name === "forward_owner_ask_to_agent");
    return saysOf(forward?.says ?? "")[1] ?? "";
  };
  expect(pageWith(() => null)).toContain(
    "said out loud in a recorded conversation"
  );
  expect(pageWith(() => null)).toContain("the end of a call (`call.ended`");
  const off = pageWith(() => "Voice is off");
  expect(off).toContain("wait for a message or mail, an arrival");
  expect(off).not.toContain("said out loud");
  expect(off).not.toContain("call.ended");
});

test("thread-visual-his-alone: a drawn Ask Life answer opens for his app and his main session, never for a paired agent or a worker", async () => {
  const read = spyOn(threadReads, "readThreadVisualFromStore").mockReturnValue({
    fallback: "A made-up chart of the bakery's orders",
    html: "<p>chart</p>",
  });
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const asked = async (agentClaim?: string) => {
    const answer = await rpc(await token({ agent: agentClaim }), "tools/call", {
      arguments: { id: "visual:7" },
      name: "fetch",
    });
    return JSON.stringify(answer.json);
  };
  try {
    const main = ofRole("main");
    expect(await asked()).toContain("made-up chart");
    expect(await fetchAtReadsOf(service, main, "visual:7")).toContain(
      "made-up chart"
    );
    read.mockClear();
    const refused = [
      await asked("agt_paired"),
      await fetchAtReadsOf(service, agent(), "visual:7"),
      await fetchAtReadsOf(service, agent(), "visual:7", "reads"),
    ];
    for (const answer of refused) {
      expect(answer).toContain("not found");
      expect(answer).not.toContain("made-up chart");
    }
    expect(read).not.toHaveBeenCalled();
  } finally {
    own.mockRestore();
    read.mockRestore();
  }
});

test("thread-question-his-alone: fetch('question:<entry>') opens for his app and main session, never for a paired agent or a worker", async () => {
  const read = spyOn(
    openQuestions,
    "readOpenQuestionFromStore"
  ).mockReturnValue([
    { answers: ["Train", "Car"], asked: "Train or car?", entry: 9 },
  ]);
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const asked = async (agentClaim?: string) => {
    const answer = await rpc(await token({ agent: agentClaim }), "tools/call", {
      arguments: { id: "question:9" },
      name: "fetch",
    });
    return JSON.stringify(answer.json);
  };
  try {
    const main = ofRole("main");
    expect(await asked()).toContain("Train or car?");
    expect(await fetchAtReadsOf(service, main, "question:9")).toContain(
      "Train or car?"
    );
    read.mockClear();
    const refused = [
      await asked("agt_paired"),
      await fetchAtReadsOf(service, agent(), "question:9"),
      await fetchAtReadsOf(service, agent(), "question:9", "reads"),
    ];
    for (const answer of refused) {
      expect(answer).toContain("no open question");
      expect(answer).not.toContain("Train or car?");
    }
    expect(read).not.toHaveBeenCalled();
  } finally {
    own.mockRestore();
    read.mockRestore();
  }
});

test("submit_request_for_owner omits role-leaking params, refusal hints name both handoff tools, and read_signed_in_site/read_agent_turn_context copy is tight", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    const propsOf = async (id: string, power: AgentPower) => {
      const tool = z
        .object({
          inputSchema: z.object({
            properties: z.record(z.string(), z.unknown()),
          }),
        })
        .parse(
          (await listAgentTools(service, id, power)).find(
            (t) => t.name === "submit_request_for_owner"
          )
        );
      return new Set(Object.keys(tool.inputSchema.properties));
    };
    const mainProps = await propsOf(ofRole("main"), "full");
    for (const omitted of [
      "answersAsk",
      "acknowledgeRecentMail",
      "keep",
      "merges",
    ]) {
      expect(mainProps.has(omitted)).toBe(false);
    }
    expect(mainProps.has("said")).toBe(true);
    const workerId = agent();
    const workerProps = await propsOf(workerId, "full");
    expect(workerProps.has("said")).toBe(false);
    expect(workerProps.has("answersAsk")).toBe(true);
    const readerProps = await propsOf(workerId, "reads");
    for (const omitted of [
      "withdraw",
      "said",
      "sendNow",
      "reviewFiles",
      "keep",
      "merges",
      "pluginActionProposalId",
    ]) {
      expect(readerProps.has(omitted)).toBe(false);
    }
    const mainSignInPage = await fetchAtReadsOf(
      service,
      ofRole("main"),
      "ask/signin",
      "full"
    );
    for (const text of [
      SIGN_IN_IS_A_WORKERS,
      ADMIN_IS_A_WORKERS,
      BROWSER_IS_A_WORKERS,
      mainSignInPage,
    ]) {
      expect(text).toContain("forward_owner_ask_to_agent");
      expect(text).toContain("change_registered_agent");
    }
    const readSite = outsideWorkToolsOf(service, workerId).find(
      (t) => t.name === "read_signed_in_site"
    );
    const [siteLine, sitePage] = saysOf(readSite?.says ?? "");
    expect(siteLine.length).toBeLessThanOrEqual(300);
    expect(sitePage).toContain("within 30 minutes");
    expect(sitePage).toContain("On decline stop.");
    const turnCtx = workToolsOf(service, workerId).find(
      (t) => t.name === "read_agent_turn_context"
    );
    expect(saysOf(turnCtx?.says ?? "")[0]).toStartWith(
      "Already included at turn 1 (and summarized on resume); call only after compaction or if you need a full refresh."
    );
  } finally {
    own.mockRestore();
  }
});

test("ask/answer_blocks discovery: main gets the full single guide, host_update gets visual only, and other roles are excluded", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  try {
    const mainPage = await fetchAtReadsOf(
      service,
      ofRole("main"),
      "ask/answer_blocks"
    );
    for (const [kind, block] of Object.entries(BLOCKS)) {
      expect(mainPage).toContain(blockGuideOf(kind, block));
    }

    const hostUpdatePage = await fetchAtReadsOf(
      service,
      ofRole("host_update"),
      "ask/answer_blocks"
    );
    expect(hostUpdatePage).toContain(blockGuideOf("visual", BLOCKS.visual));
    for (const [kind, block] of Object.entries(BLOCKS).filter(
      ([k]) => k !== "visual"
    )) {
      expect(hostUpdatePage).not.toContain(blockGuideOf(kind, block));
    }

    for (const [label, id, power] of [
      ["worker", agent(), "full"],
      ["reader", agent(), "reads"],
      ["reminders", ofRole("reminders"), "full"],
      ["peers", ofRole("peers"), "full"],
    ] as const) {
      const excluded = await fetchAtReadsOf(
        service,
        id,
        "ask/answer_blocks",
        power
      );
      expect(excluded, `${label} excluded`).toContain(
        "no page ask/answer_blocks"
      );
      expect(excluded, `${label} omits visual guide`).not.toContain(
        blockGuideOf("visual", BLOCKS.visual)
      );
    }

    const pluginChatId = agent("Test brief: a made-up plugin_chat");
    seeding(service.db).run("update agent set role = ? where id = ?", [
      "plugin_chat",
      pluginChatId,
    ]);
    const pluginChatServer = readsServerOf(service, pluginChatId);
    expect(pluginChatServer.pages.has("answer_blocks")).toBe(false);
    const pluginChatPage = await openById(
      "ask/answer_blocks",
      undefined,
      undefined,
      () => Promise.resolve(""),
      undefined,
      {},
      pluginChatServer.pages
    );
    expect(pluginChatPage).toContain("no page ask/answer_blocks");
    expect(pluginChatPage).not.toContain(blockGuideOf("visual", BLOCKS.visual));
    await pluginChatServer.mcp.close();
  } finally {
    own.mockRestore();
  }
});

test("read_calendar loads at start for main alone when appointmentsCalendar is configured", async () => {
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  const wasCalendar = settings().appointmentsCalendar;
  setSettings({
    appointmentsCalendar: { account: "a@example.com", calendar: "cal" },
  });
  try {
    const main =
      agentInRole(service.db, "main")?.id ??
      (() => {
        const id = agent("Test brief: a made-up main");
        seeding(service.db).run("update agent set role = 'main' where id = ?", [
          id,
        ]);
        return id;
      })();
    const worker = agent();
    const hasAlwaysLoad = async (id: string, power: "full" | "reads") => {
      const cal = (await readsListOf(id, power)).find(
        (t) => t.name === "read_calendar"
      );
      return (
        cal !== undefined &&
        "_meta" in cal &&
        Bun.deepEquals(cal._meta, { "anthropic/alwaysLoad": true })
      );
    };
    expect(await hasAlwaysLoad(main, "full")).toBe(true);
    expect(await hasAlwaysLoad(worker, "full")).toBe(false);
    expect(await hasAlwaysLoad(worker, "reads")).toBe(false);
  } finally {
    setSettings({ appointmentsCalendar: wasCalendar });
    own.mockRestore();
  }
});
