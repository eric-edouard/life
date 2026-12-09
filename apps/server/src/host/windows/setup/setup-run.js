// The Windows setup page's one door to its server: a helper command through the supervisor (`POST /run`) and the
// page's own JSON reads, both behind the key in `S`.

import { S } from "./setup-state.js";

/** One helper command's lines as they come (each to `onLine`), and its exit: `exit: <code>` is the server's last line, an
 * `error:` line carries what the command said of its failure. */
export async function runCommand(args, input, onLine) {
  const reply = await fetch("/run", {
    body: JSON.stringify({ args, input }),
    headers: {
      authorization: `Bearer ${S.key}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  if (!reply.ok) {
    return { code: -1, error: "Life refused that.", lines: [], out: "" };
  }
  const lines = [];
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const keep = (line) => {
    lines.push(line);
    onLine(line);
  };
  for (;;) {
    const read = await reader.read();
    if (read.done) {
      break;
    }
    buffer += decoder.decode(read.value, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const line of parts) {
      keep(line);
    }
  }
  if (buffer) {
    keep(buffer);
  }
  let code = -1;
  let error = "";
  const out = [];
  for (const line of lines) {
    if (line.startsWith("exit: ")) {
      code = Number(line.slice(6));
    } else if (line.startsWith("error: ")) {
      error = line.slice(7);
    } else {
      out.push(line);
    }
  }
  return { code, error, lines: out, out: out.join("\n") };
}

/** A command's JSON answer, or null. */
export function json(out) {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

/** One JSON answer of the page's own server (`/integrations`, `/app`, `/settings`), or null. */
export async function readJson(path) {
  const reply = await fetch(path, {
    headers: { authorization: `Bearer ${S.key}` },
  });
  return reply.ok ? await reply.json() : null;
}
