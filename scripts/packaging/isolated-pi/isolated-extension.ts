export const isolatedExtension = String.raw`import net from "node:net";
import { createInterface } from "node:readline";

import { builtinProviders } from "@earendil-works/pi-ai/providers/all";

export default async function isolatedProvider(pi) {
  const socket = new net.Socket({ fd: 3 });
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  const reader = lines[Symbol.asyncIterator]();
  async function read() {
    const { value, done } = await reader.next();
    if (done || value.length > 65536) throw Error("Invalid provider frame");
    return JSON.parse(value);
  }
  const init = await read();
  const upstream = builtinProviders().find((p) => p.id === "openrouter");
  const selected = upstream.getModels().find((m) => m.id === init.model);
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
    busy = false,
    sealed = false;
  function refused() {
    sealed = true;
    return Response.json(
      { error: { message: "Request refused" } },
      { status: 400 }
    );
  }
  async function pipeFetch(input, options) {
    if (busy || sealed) return refused();
    busy = true;
    const req = new Request(input, options);
    const abort = () => socket.destroy();
    req.signal.addEventListener("abort", abort, { once: true });
    try {
      const body = JSON.parse(await req.text());
      req.signal.throwIfAborted();
      socket.write(JSON.stringify({ id: ++id, body }) + "\n");
      let frame = await read();
      if (frame.id !== id || frame.refused) return refused();
      return new Response(
        new ReadableStream(
          {
            async pull(controller) {
              const part = frame ?? (await read());
              frame = undefined;
              if (part.id !== id) throw Error("Unexpected provider reply");
              if (part.end) {
                req.signal.removeEventListener("abort", abort);
                busy = false;
                controller.close();
              } else controller.enqueue(Buffer.from(part.data, "base64"));
            },
            // Pi can stop reading at [DONE] before the pipe's end frame.
            async cancel() {
              if (req.signal.aborted) return abort();
              try {
                const last = await read();
                if (last.id !== id || !last.end) return abort();
                req.signal.removeEventListener("abort", abort);
                busy = false;
              } catch {
                abort();
              }
            },
          },
          { highWaterMark: 0 }
        ),
        { headers: { "content-type": "text/event-stream" } }
      );
    } catch {
      abort();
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
