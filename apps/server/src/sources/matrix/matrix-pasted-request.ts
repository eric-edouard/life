/** What he pastes to sign a bridge in: a copied request's cookies and headers. Pure text, nothing read or sent. */

// A curl argument as Chrome and Safari copy it: '…', "…", or $'…' (bash's escapes, when a value holds ! ' or a control).
const ARGUMENT = String.raw`(\$?)(['"])((?:\\.|(?!\2).)*)\2`;
const HEADER = new RegExp(String.raw`(?:-H|--header)\s+${ARGUMENT}`, "g");
const COOKIE_FLAG = new RegExp(String.raw`(?:-b|--cookie)\s+${ARGUMENT}`, "g");
const ESCAPE = /\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g;

/** An argument's text: a $'…' one with its escapes undone (\', \\, \n, \xHH, \uHHHH). */
const unquote = (ansi: string, body: string) =>
  ansi
    ? body.replace(ESCAPE, (_, e: string) => {
        if (e.length > 1) {
          return String.fromCharCode(Number.parseInt(e.slice(1), 16));
        }
        return e === "n" ? "\n" : e;
      })
    : body;

/**
 * A request he pasted, as its cookies and headers by name: a "Copy as cURL" (its `Cookie` header or `-b`), or a JSON
 * object of names and values. Nothing for anything else.
 */
export function pastedValues(pasted: string) {
  const text = pasted.trim();
  if (text.startsWith("{")) {
    try {
      const raw: unknown = JSON.parse(text);
      if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
        return {
          cookies: new Map(Object.entries(raw).map(([k, v]) => [k, String(v)])),
          headers: new Map<string, string>(),
        };
      }
    } catch {
      // Not JSON after all: read it as a request.
    }
  }
  const headers = new Map(
    [...text.matchAll(HEADER)].flatMap((m) => {
      const header = unquote(`${m[1]}`, `${m[3]}`);
      const at = header.indexOf(":");
      return at > 0
        ? [
            [
              header.slice(0, at).trim().toLowerCase(),
              header.slice(at + 1).trim(),
            ] as const,
          ]
        : [];
    })
  );
  const jar = [
    headers.get("cookie") ?? "",
    ...[...text.matchAll(COOKIE_FLAG)].map((m) =>
      unquote(`${m[1]}`, `${m[3]}`)
    ),
  ]
    .join(";")
    .split(";")
    .map((c) => c.trim().split("="))
    .filter(([name]) => name !== undefined && name !== "");
  const cookies = new Map(
    jar.map(([name, ...value]) => [`${name}`, value.join("=")])
  );
  return { cookies, headers };
}

/** What he pasted, as its cookies and headers by name. */
export type PastedRequest = ReturnType<typeof pastedValues>;
