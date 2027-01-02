import { parse } from "yaml";

/** The YAML header prefix, shared by readers and formatting-preserving writers. */
export const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

/** Header text for an editor, strict YAML data for its schema and the untouched Markdown body. */
export function parseFrontmatter(text: string) {
  const match = FRONTMATTER.exec(text);
  if (!match) {
    return undefined;
  }
  const head = match[1] ?? "";
  const raw: unknown = parse(head);
  const data =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? Object.fromEntries<unknown>(Object.entries(raw))
      : undefined;
  return { body: text.slice(match[0].length), data, head };
}
