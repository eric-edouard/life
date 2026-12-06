import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The install page's server (`install-phone-ota.ts` copies this file beside its `config.json` and runs it under
// launchd): the page, the manifest, the build's .ipa, and `status.json`, what the page shows. It sees what an iPhone
// does with an install: the manifest read once he taps Install (`asked`), the .ipa sent (`downloading`), then all of it
// (`downloaded`, the last step it can see; iOS installs it after). Standalone: it imports nothing of the repo.

export interface OtaBuild {
  build: string;
  builtAt: string;
  bytes: number;
  changes: { at: string; sha: string; subject: string }[];
  commit: string;
  installUrl: string;
  notes?: string;
}

export interface OtaEvent {
  at: string;
  build: string;
  commit?: string;
  kind: "asked" | "cut" | "downloaded" | "downloading";
}

export interface OtaStatus {
  /** The last build whose .ipa an iPhone took whole: as near as the Mac can see to what his phone runs. */
  installed: { at: string; build: string; commit?: string } | null;
  latest: OtaBuild | null;
  /** The install under way: its last step, when, and how much of the .ipa went. */
  progress: {
    at: string;
    kind: OtaEvent["kind"];
    sent?: number;
    total?: number;
  } | null;
}

/** An install's steps older than this are over, whatever the last one was. */
const PROGRESS_MS = 5 * 60 * 1000;

export function statusOf(
  latest: OtaBuild | null,
  events: OtaEvent[],
  now: number,
  sending: { sent: number; total: number } | null
): OtaStatus {
  const done = events.findLast((e) => e.kind === "downloaded");
  const last = events.at(-1);
  const isUnderWay =
    last !== undefined &&
    last.kind !== "downloaded" &&
    now - Date.parse(last.at) < PROGRESS_MS;
  return {
    installed: done
      ? { at: done.at, build: done.build, commit: done.commit }
      : null,
    latest,
    progress: isUnderWay
      ? { at: last.at, kind: last.kind, ...(sending ?? {}) }
      : null,
  };
}

function serve() {
  const config = JSON.parse(
    readFileSync(join(import.meta.dir, "config.json"), "utf8")
  ) as {
    eventsPath: string;
    ipaPrefix: string;
    port: number;
    publicDir: string;
  };
  const ipa = new RegExp(`^/${config.ipaPrefix}-[0-9.]+\\.ipa$`);
  const noStore = { "cache-control": "no-store" };
  let sending: { sent: number; total: number } | null = null;

  const readLatest = (): OtaBuild | null => {
    const path = join(config.publicDir, "build.json");
    return existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as OtaBuild)
      : null;
  };
  const readEvents = (): OtaEvent[] =>
    existsSync(config.eventsPath)
      ? readFileSync(config.eventsPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as OtaEvent)
      : [];
  const note = (kind: OtaEvent["kind"]) => {
    const latest = readLatest();
    const event: OtaEvent = {
      at: new Date().toISOString(),
      build: latest?.build ?? "",
      commit: latest?.commit,
      kind,
    };
    appendFileSync(config.eventsPath, `${JSON.stringify(event)}\n`);
  };

  /** The .ipa as a stream that counts what went, noting when all of it did or the iPhone hung up. */
  const counted = (file: Blob): ReadableStream<Uint8Array> => {
    const reader = file.stream().getReader();
    const total = file.size;
    sending = { sent: 0, total };
    note("downloading");
    return new ReadableStream({
      cancel() {
        sending = null;
        note("cut");
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          sending = null;
          note("downloaded");
          controller.close();
          return;
        }
        if (sending) {
          sending.sent += value.byteLength;
        }
        controller.enqueue(value);
      },
    });
  };

  Bun.serve({
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/health") {
        return new Response("ok\n");
      }
      if (path === "/" || path === "/index.html") {
        return new Response(Bun.file(join(config.publicDir, "index.html")), {
          headers: { ...noStore, "content-type": "text/html; charset=utf-8" },
        });
      }
      if (path === "/status.json") {
        return Response.json(
          statusOf(readLatest(), readEvents(), Date.now(), sending),
          { headers: noStore }
        );
      }
      if (path === "/manifest.plist") {
        note("asked");
        return new Response(
          Bun.file(join(config.publicDir, "manifest.plist")),
          {
            headers: {
              ...noStore,
              "content-type": "application/xml; charset=utf-8",
            },
          }
        );
      }
      if (ipa.test(path)) {
        const file = Bun.file(join(config.publicDir, path.slice(1)));
        if (await file.exists()) {
          return new Response(counted(file), {
            headers: {
              ...noStore,
              "content-length": String(file.size),
              "content-type": "application/octet-stream",
            },
          });
        }
      }
      return new Response("not found\n", { status: 404 });
    },
    hostname: "127.0.0.1",
    port: config.port,
  });
}

if (import.meta.main) {
  serve();
}
