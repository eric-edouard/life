import { isUtf8 } from "node:buffer";
import { once } from "node:events";

const CHAT_FRAME_LIMIT = 65536;
const TOOL_FRAME_LIMIT = 2 * 1024 * 1024;
const CANONICAL_TOOL =
  /^mcp__[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_))*__[A-Za-z0-9][A-Za-z0-9_-]*$/;

const fields = new Set([
  "model",
  "messages",
  "stream",
  "stream_options",
  "store",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "tools",
  "tool_choice",
  "reasoning",
  "reasoning_effort",
]);
type Frame = Record<string, unknown>;
type ToolRequest =
  | { operation: "list" }
  | { operation: "call"; name: string; arguments: Record<string, unknown> };
function object(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isCanonicalTool(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 256 &&
    CANONICAL_TOOL.test(value)
  );
}
function isFunction(tool: unknown) {
  if (!object(tool) || !object(tool.function)) return false;
  return (
    tool.type === "function" &&
    typeof tool.function.name === "string" &&
    Object.keys(tool).every((k) => k === "type" || k === "function")
  );
}
function allowed(body: unknown, model: string): body is Frame {
  if (!object(body)) return false;
  const choice = body.tool_choice;
  return (
    body.model === model &&
    body.stream === true &&
    Array.isArray(body.messages) &&
    body.messages.length > 0 &&
    Object.keys(body).every((k) => fields.has(k)) &&
    (body.store === undefined || body.store === false) &&
    (body.stream_options === undefined ||
      (object(body.stream_options) &&
        body.stream_options.include_usage === true &&
        Object.keys(body.stream_options).length === 1)) &&
    (body.tools === undefined ||
      (Array.isArray(body.tools) && body.tools.every(isFunction))) &&
    (choice === undefined ||
      (typeof choice === "string" &&
        ["auto", "none", "required"].includes(choice)) ||
      isFunction(choice))
  );
}
function parseToolList(value: unknown) {
  if (!object(value) || !Array.isArray(value.tools)) return null;
  const names = new Set<string>();
  const list: { name: string; description: string; inputSchema: Frame }[] = [];
  for (const item of value.tools) {
    if (
      !object(item) ||
      !isCanonicalTool(item.name) ||
      names.has(item.name) ||
      typeof item.description !== "string" ||
      !object(item.inputSchema)
    )
      return null;
    names.add(item.name);
    list.push({
      name: item.name,
      description: item.description,
      inputSchema: item.inputSchema,
    });
  }
  return { names, tools: list };
}
function parseToolResult(value: unknown) {
  if (
    !object(value) ||
    !Array.isArray(value.content) ||
    (value.isError !== undefined && typeof value.isError !== "boolean")
  )
    return null;
  const content: { type: "text"; text: string }[] = [];
  for (const item of value.content) {
    if (!object(item) || item.type !== "text" || typeof item.text !== "string")
      return null;
    content.push({ type: "text", text: item.text });
  }
  return { content, isError: value.isError === true };
}

// One pipe belongs to one launch. Neither the destination nor authority comes from Pi.
export function bindTransport(
  run: {
    broker: import("node:stream").Duplex;
    dispose: () => Promise<unknown>;
  },
  {
    model,
    metadata,
    api,
    dispatch,
    tools,
    signal,
  }: {
    model: string;
    metadata?: {
      contextWindow: number;
      maxTokens: number;
      input: number;
      output: number;
    };
    api: string;
    signal: AbortSignal;
    dispatch: (
      body: Frame,
      signal: AbortSignal
    ) =>
      | AsyncIterable<Uint8Array>
      | null
      | Promise<AsyncIterable<Uint8Array> | null>;
    tools?: (request: ToolRequest, signal: AbortSignal) => Promise<unknown>;
  }
) {
  const socket = run.broker;
  const controller = new AbortController();
  const live = controller.signal;
  let timer: NodeJS.Timeout | undefined;
  let pending = false;
  let paused = false;
  let id = 0;
  let sealed = false;
  let listed = false;
  let catalog = new Set<string>();
  function finishRequest() {
    pending = false;
    if (paused && !live.aborted) {
      paused = false;
      socket.resume();
    }
  }
  function reset() {
    clearTimeout(timer);
    timer = setTimeout(stop, 120000);
    timer.unref();
  }
  function stop() {
    if (live.aborted) return;
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    controller.abort();
    socket.destroy();
    // The caller observes cleanup and any reap error via run.done.
    run.dispose().catch(() => undefined);
  }
  async function send(frame: Frame, maxBytes = CHAT_FRAME_LIMIT) {
    live.throwIfAborted();
    const json = JSON.stringify(frame);
    if (Buffer.byteLength(json) > maxBytes) {
      stop();
      live.throwIfAborted();
    }
    reset();
    if (!socket.write(`${json}\n`)) {
      paused = true;
      socket.pause();
      await once(socket, "drain", { signal: live });
    }
  }
  async function request(frame: unknown, bytes: number) {
    if (
      live.aborted ||
      !object(frame) ||
      pending ||
      sealed ||
      frame.id !== id + 1
    )
      return stop();
    if ("operation" in frame) {
      if (!tools || bytes > TOOL_FRAME_LIMIT) return stop();
      const keys = Object.keys(frame);
      if (frame.operation === "list") {
        if (listed || keys.length !== 2) return stop();
        pending = true;
        id++;
        reset();
        try {
          const parsed = parseToolList(
            await tools({ operation: "list" }, live)
          );
          if (!parsed) return stop();
          listed = true;
          catalog = parsed.names;
          await send({ id, tools: parsed.tools }, TOOL_FRAME_LIMIT);
        } catch {
          stop();
        } finally {
          finishRequest();
        }
        return;
      }
      if (frame.operation === "call") {
        if (
          !listed ||
          keys.length !== 4 ||
          typeof frame.name !== "string" ||
          !catalog.has(frame.name) ||
          !object(frame.arguments)
        )
          return stop();
        pending = true;
        id++;
        reset();
        try {
          const parsed = parseToolResult(
            await tools(
              {
                operation: "call",
                name: frame.name,
                arguments: frame.arguments,
              },
              live
            )
          );
          if (!parsed) return stop();
          await send(
            parsed.isError
              ? { id, content: parsed.content, isError: true }
              : { id, content: parsed.content },
            TOOL_FRAME_LIMIT
          );
        } catch {
          stop();
        } finally {
          finishRequest();
        }
        return;
      }
      return stop();
    }
    if (
      (tools && !listed) ||
      Object.keys(frame).length !== 2 ||
      !allowed(frame.body, model)
    )
      return stop();
    pending = true;
    id++;
    reset();
    try {
      const stream = await dispatch(frame.body, live);
      if (!stream) {
        sealed = true;
        await send({ id, refused: true });
        return;
      }
      for await (const chunk of stream) {
        if (!(chunk instanceof Uint8Array)) return stop();
        for (let i = 0; i < chunk.length; i += 32768)
          await send({
            id,
            data: Buffer.from(chunk.subarray(i, i + 32768)).toString("base64"),
          });
      }
      await send({ id, end: true });
    } catch {
      stop();
    } finally {
      finishRequest();
    }
  }
  socket.on("error", stop).once("end", stop).once("close", stop);
  signal.addEventListener("abort", stop, { once: true });
  if (
    signal.aborted ||
    api !== "openai-completions" ||
    typeof model !== "string" ||
    !model ||
    model.length > 256
  )
    return stop();
  let parts: Buffer[] = [];
  let size = 0;
  socket.on("data", (chunk: Buffer) => {
    try {
      let remaining = chunk;
      while (remaining.length && !live.aborted) {
        const end = remaining.indexOf(10);
        const piece = end === -1 ? remaining : remaining.subarray(0, end);
        size += piece.length;
        if (size > 8 * 1024 * 1024 || parts.length >= 16384) return stop();
        parts.push(piece);
        if (end === -1) return;
        const bytes = Buffer.concat(parts, size);
        parts = [];
        size = 0;
        if (!isUtf8(bytes)) return stop();
        void request(JSON.parse(bytes.toString()), bytes.length).catch(stop);
        remaining = remaining.subarray(end + 1);
      }
    } catch {
      stop();
    }
  });
  void send({ model, api, metadata, ...(tools && { tools: true }) }).catch(
    stop
  );
}
