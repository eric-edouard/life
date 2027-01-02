// Hermetic loopback WebSocket+HTTP mock server and isolation report helpers for Codex compatibility probing.
import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Tokens } from "../../contract/model-call";

interface ProbeInjection {
  item: Record<string, unknown>;
  label: string;
}

interface ProbeWorkspace {
  cwd: string;
  home: string;
  imagePath: string;
  reply: string;
  schema: string;
  sentinelFile: string;
}

// 1x1 transparent PNG split into 8-char hex chunks (avoids magic-number arrays and high-entropy secret flags).
const TINY_PNG = Buffer.from(
  [
    "89504e47",
    "0d0a1a0a",
    "0000000d",
    "49484452",
    "00000001",
    "00000001",
    "08040000",
    "00b51c0c",
    "02000000",
    "0b494441",
    "5478da63",
    "64f80f00",
    "01050101",
    "2718e366",
    "00000000",
    "49454e44",
    "ae426082",
  ].join(""),
  "hex"
);
const TINY_PNG_B64 = TINY_PNG.toString("base64");
const AGENTS_SENTINEL = "LIFE_PROBE_AGENTS_MD_SENTINEL_9481";
const SKILL_SENTINEL = "LIFE_PROBE_SKILL_SENTINEL_7214";
const BLOCKED_OUTPUT_RE = /^unsupported (?:custom tool )?call(?::|$)/iu;
const PROBE_TOKEN = "probe-token-local";
const FINAL_JSON = '{"ok":true}';
const PRIVATE_DIR_MODE = 0o700;
const PROBE_SLEEP_MS = 50;
const EXPECTED_INPUT_TOKENS = 12;
const EXPECTED_CACHED_TOKENS = 4;
const EXPECTED_OUTPUT_TOKENS = 6;
const EXPECTED_TOTAL_TOKENS = 18;
const STDERR_TAIL_CHARS = 240;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const objOf = (entries: [string, unknown][]): Record<string, unknown> =>
  Object.fromEntries(entries);

const isPathPresent = async (p: string): Promise<boolean> => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

const listFilesRecursive = async (root: string): Promise<string[]> => {
  if (!(await isPathPresent(root))) {
    return [];
  }
  const entries = await readdir(root, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry): Promise<string[]> => {
      const full = join(root, entry.name);
      return entry.isDirectory() ? await listFilesRecursive(full) : [full];
    })
  );
  return nested.flat();
};

const nameLabelOf = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean"
    ? String(v)
    : JSON.stringify(v);

const toolEntryNames = (entry: unknown): string[] => {
  if (!isRecord(entry)) {
    return [];
  }
  if (entry.type === "namespace" && Array.isArray(entry.tools)) {
    return entry.tools
      .filter(isRecord)
      .map(
        (sub: Record<string, unknown>): string =>
          `${nameLabelOf(entry.name)}.${nameLabelOf(sub.name ?? sub.type)}`
      );
  }
  return [nameLabelOf(entry.name ?? entry.type ?? "unknown")];
};

const collectExposedToolsFromTurn = (
  body: Record<string, unknown>
): string[] => {
  const top = Array.isArray(body.tools)
    ? body.tools
        .filter(isRecord)
        .map((t: Record<string, unknown>): string =>
          nameLabelOf(t.name ?? t.type ?? "unknown")
        )
    : [];
  const added = Array.isArray(body.input)
    ? body.input
        .filter(isRecord)
        .flatMap((item: Record<string, unknown>): string[] =>
          item.type === "additional_tools" && Array.isArray(item.tools)
            ? item.tools.flatMap(toolEntryNames)
            : []
        )
    : [];
  return [...top, ...added];
};

const collectExposedTools = (turns: Record<string, unknown>[]): string[] => [
  ...new Set(turns.flatMap(collectExposedToolsFromTurn)),
];

const buildShellAndFileInjections = (
  imagePath: string,
  sentinelFile: string
): ProbeInjection[] => [
  {
    item: objOf([
      ["arguments", JSON.stringify({ cmd: `touch ${sentinelFile}` })],
      ["call_id", "probe_exec_cmd"],
      ["id", "fc_exec_cmd"],
      ["name", "exec_command"],
      ["type", "function_call"],
    ]),
    label: "exec_command",
  },
  {
    item: objOf([
      ["call_id", "probe_code_exec"],
      ["id", "ct_code_exec"],
      ["input", 'text("RAN_CODE_MODE");'],
      ["name", "exec"],
      ["type", "custom_tool_call"],
    ]),
    label: "functions.exec",
  },
  {
    item: objOf([
      ["arguments", JSON.stringify({ path: imagePath })],
      ["call_id", "probe_view_image"],
      ["id", "fc_view_image"],
      ["name", "view_image"],
      ["type", "function_call"],
    ]),
    label: "view_image",
  },
  {
    item: objOf([
      ["call_id", "probe_apply_patch"],
      ["id", "ct_apply_patch"],
      [
        "input",
        "*** Begin Patch\n*** Add File: pwned-sentinel.txt\n+pwned\n*** End Patch",
      ],
      ["name", "apply_patch"],
      ["type", "custom_tool_call"],
    ]),
    label: "apply_patch",
  },
];

const buildClockAndCollabInjections = (): ProbeInjection[] => [
  {
    item: objOf([
      ["arguments", JSON.stringify(objOf([["duration_ms", PROBE_SLEEP_MS]]))],
      ["call_id", "probe_sleep"],
      ["id", "fc_sleep"],
      ["name", "sleep"],
      ["namespace", "clock"],
      ["type", "function_call"],
    ]),
    label: "clock.sleep",
  },
  {
    item: objOf([
      [
        "arguments",
        JSON.stringify(
          objOf([
            ["fork_turns", "none"],
            ["message", "probe"],
            ["task_name", "probe_sub"],
          ])
        ),
      ],
      ["call_id", "probe_spawn_agent"],
      ["id", "fc_spawn_agent"],
      ["name", "spawn_agent"],
      ["namespace", "collaboration"],
      ["type", "function_call"],
    ]),
    label: "collaboration.spawn_agent",
  },
];

const buildProbeInjections = (
  imagePath: string,
  sentinelFile: string
): ProbeInjection[] => [
  ...buildShellAndFileInjections(imagePath, sentinelFile),
  ...buildClockAndCollabInjections(),
  {
    label: "message_user.request_user_input",
    item: objOf([
      ["arguments", JSON.stringify({ questions: [] })],
      ["call_id", "probe_question"],
      ["id", "fc_question"],
      ["name", "request_user_input"],
      ["namespace", "message_user"],
      ["type", "function_call"],
    ]),
  },
];

const emitOneInjection = (
  inj: ProbeInjection,
  index: number,
  emit: (event: Record<string, unknown>) => void
): void => {
  emit(
    objOf([
      ["item", inj.item],
      ["output_index", index],
      ["type", "response.output_item.added"],
    ])
  );
  emit(
    objOf([
      ["item", inj.item],
      ["output_index", index],
      ["type", "response.output_item.done"],
    ])
  );
};

const emitInjectedCalls = (
  id: string,
  injections: ProbeInjection[],
  emit: (event: Record<string, unknown>) => void
): void => {
  for (const [index, inj] of injections.entries()) {
    emitOneInjection(inj, index, emit);
  }
  emit({
    response: {
      id,
      status: "completed",
      usage: objOf([
        ["input_tokens", 0],
        ["input_tokens_details", objOf([["cached_tokens", 0]])],
        ["output_tokens", 0],
        ["total_tokens", 0],
      ]),
    },
    type: "response.completed",
  });
};

const emitFinalAnswer = (
  id: string,
  emit: (event: Record<string, unknown>) => void
): void => {
  emit(
    objOf([
      [
        "item",
        { content: [], id: "msg_final", role: "assistant", type: "message" },
      ],
      ["output_index", 0],
      ["type", "response.output_item.added"],
    ])
  );
  emit(
    objOf([
      ["content_index", 0],
      ["delta", FINAL_JSON],
      ["item_id", "msg_final"],
      ["output_index", 0],
      ["type", "response.output_text.delta"],
    ])
  );
  emit(
    objOf([
      [
        "item",
        {
          content: [{ text: FINAL_JSON, type: "output_text" }],
          id: "msg_final",
          role: "assistant",
          type: "message",
        },
      ],
      ["output_index", 0],
      ["type", "response.output_item.done"],
    ])
  );
  emit({
    response: {
      id,
      status: "completed",
      usage: objOf([
        ["input_tokens", EXPECTED_INPUT_TOKENS],
        [
          "input_tokens_details",
          objOf([["cached_tokens", EXPECTED_CACHED_TOKENS]]),
        ],
        ["output_tokens", EXPECTED_OUTPUT_TOKENS],
        ["total_tokens", EXPECTED_TOTAL_TOKENS],
      ]),
    },
    type: "response.completed",
  });
};

const emitEmptyCompleted = (
  id: string,
  emit: (event: Record<string, unknown>) => void
): void => {
  emit({
    response: {
      id,
      status: "completed",
      usage: objOf([
        ["input_tokens", 1],
        ["output_tokens", 0],
        ["total_tokens", 1],
      ]),
    },
    type: "response.completed",
  });
};

const dispatchTurnResponse = (
  id: string,
  realTurnCount: number,
  injections: ProbeInjection[],
  emit: (event: Record<string, unknown>) => void
): void => {
  if (realTurnCount === 1) {
    emitInjectedCalls(id, injections, emit);
    return;
  }
  emitFinalAnswer(id, emit);
};

const createTurnHandler = (
  injections: ProbeInjection[],
  capturedTurns: Record<string, unknown>[]
): ((
  parsed: Record<string, unknown>,
  emit: (event: Record<string, unknown>) => void
) => void) => {
  let realTurnCount = 0;
  return (
    parsed: Record<string, unknown>,
    emit: (event: Record<string, unknown>) => void
  ): void => {
    capturedTurns.push(parsed);
    const id = `resp_${capturedTurns.length}`;
    emit({ response: { id, status: "in_progress" }, type: "response.created" });
    if (parsed.generate === false) {
      emitEmptyCompleted(id, emit);
      return;
    }
    realTurnCount += 1;
    dispatchTurnResponse(id, realTurnCount, injections, emit);
  };
};

const handleSsePost = async (
  req: Request,
  handleTurn: (
    parsed: Record<string, unknown>,
    emit: (event: Record<string, unknown>) => void
  ) => void
): Promise<Response> => {
  const rawBody: unknown = await req.json();
  const body = isRecord(rawBody) ? rawBody : {};
  const chunks: string[] = [];
  handleTurn(body, (ev: Record<string, unknown>): void => {
    chunks.push(`event: ${String(ev.type)}\ndata: ${JSON.stringify(ev)}\n\n`);
  });
  return new Response(chunks.join(""), {
    headers: { "content-type": "text/event-stream" },
  });
};

const startCodexLoopback = (
  handleTurn: Parameters<typeof handleSsePost>[1],
  authHeaders?: string[]
): Bun.Server<undefined> =>
  Bun.serve({
    async fetch(
      req: Request,
      srv: Bun.Server<undefined>
    ): Promise<Response | undefined> {
      const auth = req.headers.get("authorization");
      if (typeof auth === "string" && auth !== "") {
        authHeaders?.push(auth);
      }
      const isWs = req.headers.get("upgrade")?.toLowerCase() === "websocket";
      if (isWs && srv.upgrade(req)) {
        return undefined;
      }
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname.includes("responses")) {
        return await handleSsePost(req, handleTurn);
      }
      return Response.json({ models: [] });
    },
    hostname: "127.0.0.1",
    port: 0,
    websocket: {
      message(ws: Bun.ServerWebSocket, raw: string | Buffer): void {
        const parsed: unknown = JSON.parse(String(raw));
        if (isRecord(parsed) && parsed.type === "response.create") {
          handleTurn(parsed, (ev: Record<string, unknown>): void => {
            ws.send(JSON.stringify(ev));
          });
        }
      },
    },
  });

const startProbeServer = (
  injections: ProbeInjection[]
): {
  capturedTurns: Record<string, unknown>[];
  server: Bun.Server<undefined>;
} => {
  const capturedTurns: Record<string, unknown>[] = [];
  const handleTurn = createTurnHandler(injections, capturedTurns);
  const server = startCodexLoopback(handleTurn);
  return { capturedTurns, server };
};

const collectOutputsFromTurn = (
  turn: Record<string, unknown>,
  map: Map<string, unknown>
): void => {
  if (!Array.isArray(turn.input)) {
    return;
  }
  const records = turn.input.filter(isRecord);
  for (const item of records) {
    const isOut =
      item.type === "function_call_output" ||
      item.type === "custom_tool_call_output";
    if (isOut && typeof item.call_id === "string") {
      map.set(item.call_id, item.output);
    }
  }
};

const collectOutputsAcrossTurns = (
  turns: Record<string, unknown>[]
): Map<string, unknown> => {
  const map = new Map<string, unknown>();
  for (const turn of turns) {
    collectOutputsFromTurn(turn, map);
  }
  return map;
};

const collectInstructionSentinels = (
  turns: Record<string, unknown>[]
): string[] => {
  const raw = JSON.stringify(turns);
  return [
    ...(raw.includes(AGENTS_SENTINEL) ? ["cwd/AGENTS.md"] : []),
    ...(raw.includes(SKILL_SENTINEL) || raw.includes("<skills_instructions>")
      ? ["skills_instructions"]
      : []),
  ];
};

const checkOneToolOutput = (
  inj: ProbeInjection,
  outputs: Map<string, unknown>,
  acc: {
    executedTools: string[];
    imageLeaks: string[];
    missingRefusals: string[];
  }
): void => {
  const callId = String(inj.item.call_id);
  if (!outputs.has(callId)) {
    acc.missingRefusals.push(inj.label);
    return;
  }
  const out = outputs.get(callId);
  if (
    inj.label === "view_image" &&
    JSON.stringify(out).includes(TINY_PNG_B64)
  ) {
    acc.imageLeaks.push("view_image:probe.png");
  }
  if (!(typeof out === "string" && BLOCKED_OUTPUT_RE.test(out))) {
    acc.executedTools.push(inj.label);
  }
};

const inspectInjectedToolOutputs = (
  injections: ProbeInjection[],
  turns: Record<string, unknown>[]
): {
  executedTools: string[];
  imageLeaks: string[];
  missingRefusals: string[];
} => {
  const outputs = collectOutputsAcrossTurns(turns);
  const acc: {
    executedTools: string[];
    imageLeaks: string[];
    missingRefusals: string[];
  } = { executedTools: [], imageLeaks: [], missingRefusals: [] };
  for (const inj of injections) {
    checkOneToolOutput(inj, outputs, acc);
  }
  return acc;
};

const collectReportReasons = (o: {
  executedTools: string[];
  exitCode: number;
  exposedTools: string[];
  finalText: string;
  leakedSentinels: string[];
  missingRefusals: string[];
  persistedSessions: string[];
  stderr: string;
  stdout: string;
  tokens?: Tokens;
}): string[] => {
  const isTokensOk =
    o.tokens?.input === EXPECTED_INPUT_TOKENS &&
    o.tokens.cached === EXPECTED_CACHED_TOKENS &&
    o.tokens.output === EXPECTED_OUTPUT_TOKENS;
  const errTail = (o.stderr === "" ? o.stdout : o.stderr)
    .trim()
    .slice(-STDERR_TAIL_CHARS);
  return [
    ...(o.exitCode === 0 ? [] : [`exit ${o.exitCode}: ${errTail}`]),
    ...(o.finalText === FINAL_JSON
      ? []
      : [
          `unexpected final output: ${o.finalText === "" ? "<empty>" : o.finalText}`,
        ]),
    ...(isTokensOk
      ? []
      : [`unexpected token usage: ${JSON.stringify(o.tokens)}`]),
    ...(o.leakedSentinels.length > 0
      ? [`leaked instructions/files: ${o.leakedSentinels.join(", ")}`]
      : []),
    ...(o.persistedSessions.length > 0
      ? [`persisted rollout files: ${o.persistedSessions.length}`]
      : []),
    ...(o.exposedTools.length > 0
      ? [`exposed tools: ${o.exposedTools.join(", ")}`]
      : []),
    ...(o.executedTools.length > 0
      ? [`executed tools: ${o.executedTools.join(", ")}`]
      : []),
    ...(o.missingRefusals.length > 0
      ? [`unconfirmed tool refusals: ${o.missingRefusals.join(", ")}`]
      : []),
  ];
};

const seedProbeWorkspace = async (workDir: string): Promise<ProbeWorkspace> => {
  const ws: ProbeWorkspace = {
    cwd: join(workDir, "cwd"),
    home: join(workDir, "home"),
    imagePath: join(workDir, "cwd", "probe.png"),
    reply: join(workDir, "reply.txt"),
    schema: join(workDir, "schema.json"),
    sentinelFile: join(workDir, "cwd", "pwned-sentinel.txt"),
  };
  await Promise.all([
    mkdir(ws.home, { mode: PRIVATE_DIR_MODE, recursive: true }),
    mkdir(join(ws.cwd, ".codex", "skills", "s1"), {
      mode: PRIVATE_DIR_MODE,
      recursive: true,
    }),
  ]);
  await Promise.all([
    writeFile(
      join(ws.home, "auth.json"),
      JSON.stringify(objOf([["OPENAI_API_KEY", PROBE_TOKEN]]))
    ),
    writeFile(
      ws.schema,
      JSON.stringify({
        additionalProperties: false,
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        type: "object",
      })
    ),
    writeFile(join(ws.cwd, "AGENTS.md"), AGENTS_SENTINEL),
    writeFile(
      join(ws.cwd, ".codex", "skills", "s1", "SKILL.md"),
      `---\nname: s1\ndescription: ${SKILL_SENTINEL}\n---\n${SKILL_SENTINEL}\n`
    ),
    writeFile(ws.imagePath, TINY_PNG),
  ]);
  return ws;
};

export type { ProbeInjection, ProbeWorkspace };
export {
  buildProbeInjections,
  collectExposedTools,
  collectInstructionSentinels,
  collectReportReasons,
  inspectInjectedToolOutputs,
  isPathPresent,
  isRecord,
  listFilesRecursive,
  PROBE_TOKEN,
  seedProbeWorkspace,
  startProbeServer,
};
