import { dirname, relative, resolve } from "node:path";

const heading = /^## /mu;
const link = /\]\((?<url>[^)]+)\)/gu;
const sources = /^Evidence: .+$/mu;
const tests = /^Related tests: .+$/mu;
const links = (row: string, file: string): string[] =>
  Array.from(row.matchAll(link), (match) => {
    const path = relative(
      ".",
      resolve(dirname(file), match[1]?.split("#")[0] ?? "")
    );
    if (!path || path.startsWith("..")) {
      throw new Error(`Invalid evidence link in ${file}`);
    }
    return path;
  });
interface Evidence {
  note: string;
  sources: string[];
  targets: string[];
  tests: string[];
}
const evidenceOf = (text: string, file: string): Map<string, Evidence> => {
  const result = new Map<string, Evidence>();
  for (const note of text.split(heading).slice(1)) {
    const [id] = note.split("\n");
    if (id === undefined || id === "" || result.has(id)) {
      throw new Error(`Invalid or duplicate journey in ${file}`);
    }
    result.set(id, {
      note,
      sources: links(sources.exec(note)?.[0] ?? "", file),
      tests: links(tests.exec(note)?.[0] ?? "", file),
      targets: links(note, file),
    });
  }
  return result;
};

export { evidenceOf };
