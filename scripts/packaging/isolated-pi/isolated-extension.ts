export const isolatedExtension = String.raw`import net from "node:net";
import { createInterface } from "node:readline";

import { builtinProviders } from "@earendil-works/pi-ai/providers/all";

const CHAT_FRAME_LIMIT = 65536;
const TOOL_FRAME_LIMIT = 2 * 1024 * 1024;
const CANONICAL_TOOL =
  /^mcp__[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_))*__[A-Za-z0-9][A-Za-z0-9_-]*$/;

export default async function isolatedProvider(pi) {
  const socket = new net.Socket({ fd: 3 });
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  const reader = lines[Symbol.asyncIterator]();
  async function read(limit = CHAT_FRAME_LIMIT) {
    const { value, done } = await reader.next();
    if (done || Buffer.byteLength(value) > limit)
      throw Error("Invalid provider frame");
    return JSON.parse(value);
  }
  const init = await read();
  const upstream = builtinProviders().find((p) => p.id === "openrouter");
  const limits = init.metadata;
  const selected = limits ? {
    id: init.model, name: init.model, provider: upstream.id, api: init.api,
    baseUrl: upstream.baseUrl, reasoning: true, input: ["text"],
    contextWindow: limits.contextWindow, maxTokens: limits.maxTokens,
    cost: {input:limits.input,output:limits.output,cacheRead:0,cacheWrite:0}
  } : upstream.getModels().find((m) => m.id === init.model);
  if (
    !selected ||
    selected.api !== "openai-completions" ||
    init.api !== selected.api
  ) {
    socket.destroy();
    throw Error("Unsupported isolated model");
  }
  const model = { ...selected, compat: { ...selected.compat } };
  delete model.compat.openRouterRouting;
  delete model.compat.vercelGatewayRouting;
  let id = 0,
    sealed = false,
    queue = Promise.resolve();
  function lock(signal) {
    if (signal?.aborted) return Promise.reject(Error("Aborted"));
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const prev = queue;
    queue = prev.then(() => next);
    return prev.then(() => {
      if (signal?.aborted || sealed || socket.destroyed) {
        release();
        throw Error("Aborted");
      }
      let done = false;
      return () => {
        if (!done) {
          done = true;
          release();
        }
      };
    });
  }
  function refused() {
    sealed = true;
    return Response.json(
      { error: { message: "Request refused" } },
      { status: 400 }
    );
  }
  async function callTool(name, params, signal) {
    const release = await lock(signal);
    const abort = () => socket.destroy();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const currentId = ++id;
      const args =
        params && typeof params === "object" && !Array.isArray(params)
          ? params
          : {};
      socket.write(
        JSON.stringify({
          id: currentId,
          operation: "call",
          name,
          arguments: args,
        }) + "\n"
      );
      const reply = await read(TOOL_FRAME_LIMIT);
      if (
        reply.id !== currentId ||
        !Array.isArray(reply.content) ||
        !reply.content.every(
          (c) => c && c.type === "text" && typeof c.text === "string"
        ) ||
        (reply.isError !== undefined && typeof reply.isError !== "boolean")
      ) {
        throw Error("Invalid tool reply");
      }
      return {
        content: reply.content,
        details: {},
        ...(reply.isError ? { isError: true } : {}),
      };
    } catch (error) {
      abort();
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      release();
    }
  }
  if (init.tools === true) {
    const release = await lock();
    try {
      const currentId = ++id;
      socket.write(
        JSON.stringify({ id: currentId, operation: "list" }) + "\n"
      );
      const reply = await read(TOOL_FRAME_LIMIT);
      if (reply.id !== currentId || !Array.isArray(reply.tools))
        throw Error("Invalid tool list");
      const seen = new Set();
      for (const tool of reply.tools) {
        if (
          !tool ||
          typeof tool.name !== "string" ||
          tool.name.length > 256 ||
          !CANONICAL_TOOL.test(tool.name) ||
          seen.has(tool.name) ||
          typeof tool.description !== "string" ||
          !tool.inputSchema ||
          typeof tool.inputSchema !== "object" ||
          Array.isArray(tool.inputSchema)
        ) {
          throw Error("Invalid tool definition");
        }
        seen.add(tool.name);
        pi.registerTool({
          name: tool.name,
          label: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
          executionMode: "sequential",
          execute: (_toolCallId, params, signal) =>
            callTool(tool.name, params, signal),
        });
      }
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {
      release();
    }
  }
  async function pipeFetch(input, options) {
    if (sealed) return refused();
    const req = new Request(input, options);
    const abort = () => socket.destroy();
    let release;
    try {
      release = await lock(req.signal);
    } catch {
      return refused();
    }
    req.signal.addEventListener("abort", abort, { once: true });
    try {
      const body = JSON.parse(await req.text());
      req.signal.throwIfAborted();
      const currentId = ++id;
      socket.write(JSON.stringify({ id: currentId, body }) + "\n");
      let frame = await read();
      if (frame.id !== currentId || frame.refused) {
        req.signal.removeEventListener("abort", abort);
        release();
        return refused();
      }
      return new Response(
        new ReadableStream(
          {
            async pull(controller) {
              try {
                const part = frame ?? (await read());
                frame = undefined;
                if (part.id !== currentId)
                  throw Error("Unexpected provider reply");
                if (part.end) {
                  req.signal.removeEventListener("abort", abort);
                  release();
                  controller.close();
                } else controller.enqueue(Buffer.from(part.data, "base64"));
              } catch (error) {
                req.signal.removeEventListener("abort", abort);
                abort();
                release();
                throw error;
              }
            },
            // Pi can stop reading at [DONE] before the pipe's end frame.
            async cancel() {
              try {
                if (req.signal.aborted) return abort();
                const last = await read();
                if (last.id !== currentId || !last.end) return abort();
              } catch {
                abort();
              } finally {
                req.signal.removeEventListener("abort", abort);
                release();
              }
            },
          },
          { highWaterMark: 0 }
        ),
        { headers: { "content-type": "text/event-stream" } }
      );
    } catch {
      req.signal.removeEventListener("abort", abort);
      abort();
      release();
      return refused();
    }
  }
  let instructions;
  pi.registerCommand("t3-host-instructions", {
    description: "Set host instructions for this session",
    handler: async (value) => {
      instructions = value || undefined;
    },
  });
  pi.on("before_agent_start", (event) => {
    if (!instructions) return;
    const options = event.systemPromptOptions;
    if (options?.sections && options.forceSystemPrompt === undefined) {
      options.sections.host_instructions = instructions;
      return;
    }
    return {systemPrompt: event.systemPrompt + "\n\n" + instructions};
  });
  pi.registerProvider({
    id: upstream.id,
    name: upstream.name,
    baseUrl: upstream.baseUrl,
    auth: {
      apiKey: {
        name: "Private pipe",
        resolve: async () => ({
          auth: { apiKey: "local-placeholder" },
          source: "pipe",
        }),
      },
    },
    getModels: () => [model],
    getAllModels: () => [model],
    stream: (m, c, o) => upstream.stream(m, c, { ...o, fetch: pipeFetch }),
    streamSimple: (m, c, o) =>
      upstream.streamSimple(m, c, { ...o, fetch: pipeFetch }),
  });
}
`;
