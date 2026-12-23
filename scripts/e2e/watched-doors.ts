// A loopback MCP front for the warm session's live check (`t3-warm-live.test.ts`): each request is recorded with its key
// and whether its answer is still open, then served by `serve`. Life's own spending reports are answered, not recorded.

/** One request a door heard. */
export interface DoorRequest {
  isOpen: boolean;
  key: string;
  method: string;
  path: string;
}

const methodOf = (body: string) => {
  const parsed: unknown = body === "" ? undefined : JSON.parse(body);
  return typeof parsed === "object" && parsed !== null && "method" in parsed
    ? String(parsed.method)
    : "";
};

export function watchedDoors(
  serve: (req: Request, at: { key: string; path: string }) => Promise<Response>
) {
  const heard: DoorRequest[] = [];
  const server = Bun.serve({
    async fetch(req) {
      const body = await req.text();
      const path = new URL(req.url).pathname.split("/")[1] ?? "";
      if (path === "spending") {
        return Response.json({ stop: null });
      }
      const key = (req.headers.get("authorization") ?? "").slice(
        "Bearer ".length
      );
      const entry = { isOpen: true, key, method: methodOf(body), path };
      heard.push(entry);
      const close = () => {
        entry.isOpen = false;
      };
      const res = await serve(
        new Request(req.url, {
          body: req.method === "POST" ? body : undefined,
          headers: req.headers,
          method: req.method,
        }),
        { key, path }
      );
      if (!res.body) {
        close();
        return res;
      }
      const closing: Transformer<Uint8Array, Uint8Array> & {
        cancel: () => void;
      } = { cancel: close, flush: close };
      return new Response(
        res.body.pipeThrough(new TransformStream(closing)),
        res
      );
    },
    idleTimeout: 255,
    port: 0,
  });
  return {
    heard,
    /** Leaves the ended turn's session alone long enough for Claude to open a stream again, were it going to. */
    quietAfterTurn: () => Bun.sleep(6000),
    server,
    url: `http://127.0.0.1:${server.port}`,
  };
}
