import { isUtf8 } from "node:buffer";
import { once } from "node:events";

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
function isFunction(tool) {
  return (
    tool?.type === "function" &&
    typeof tool.function?.name === "string" &&
    Object.keys(tool).every((k) => k === "type" || k === "function")
  );
}
function allowed(body, model) {
  const choice = body?.tool_choice;
  return (
    body?.model === model &&
    body.stream === true &&
    Array.isArray(body.messages) &&
    body.messages.length > 0 &&
    Object.keys(body).every((k) => fields.has(k)) &&
    (body.store === undefined || body.store === false) &&
    (body.stream_options === undefined ||
      (body.stream_options?.include_usage === true &&
        Object.keys(body.stream_options).length === 1)) &&
    (body.tools === undefined ||
      (Array.isArray(body.tools) && body.tools.every(isFunction))) &&
    (choice === undefined ||
      ["auto", "none", "required"].includes(choice) ||
      isFunction(choice))
  );
}

// One pipe belongs to one launch. Neither the destination nor authority comes from Pi.
export function bindTransport(run, { model, api, dispatch, signal }) {
  const socket = run.broker;
  const controller = new AbortController();
  const live = controller.signal;
  let timer,
    pending = false,
    id = 0,
    sealed = false;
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
    run.dispose().catch(() => {});
  }
  async function send(frame) {
    live.throwIfAborted();
    reset();
    if (!socket.write(JSON.stringify(frame) + "\n"))
      await once(socket, "drain", { signal: live });
  }
  async function request(frame) {
    if (
      pending ||
      sealed ||
      frame?.id !== id + 1 ||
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
      pending = false;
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
  let parts = [],
    size = 0;
  socket.on("data", (chunk) => {
    try {
      while (chunk.length && !live.aborted) {
        const end = chunk.indexOf(10);
        const piece = end < 0 ? chunk : chunk.subarray(0, end);
        size += piece.length;
        if (size > 8 * 1024 * 1024 || parts.length >= 16384) return stop();
        parts.push(piece);
        if (end < 0) return;
        const bytes = Buffer.concat(parts, size);
        parts = [];
        size = 0;
        if (!isUtf8(bytes)) return stop();
        void request(JSON.parse(bytes.toString())).catch(stop);
        chunk = chunk.subarray(end + 1);
      }
    } catch {
      stop();
    }
  });
  void send({ model, api }).catch(stop);
}
