import { expect, test } from "bun:test";

const ANSWER_KIND = /\banswer\(\s*\{\s*kind:\s*"([^"]+)"/g;
const kindsOf = (source: string) =>
  [...source.matchAll(ANSWER_KIND)].map((match) => match[1]);

test("voice-reader-route-contract: every voices page answer kind is accepted by the route", async () => {
  const spec = await Bun.file(
    new URL("../../openapi.json", import.meta.url)
  ).json();
  const page = await Bun.file(new URL("page.js", import.meta.url)).text();
  const { answer } =
    spec.paths["/naming-queue/answer"].post.requestBody.content[
      "application/json"
    ].schema.properties;
  const mapped: unknown = answer.oneOf.map(
    (branch: { properties: { kind: { enum: string[] } } }) =>
      branch.properties.kind.enum[0]
  );
  const kinds = new Set(
    Array.isArray(mapped)
      ? mapped.filter((kind): kind is string => typeof kind === "string")
      : []
  );
  const unsupported = (source: string) =>
    kindsOf(source).filter((kind) => kind === undefined || !kinds.has(kind));
  expect(kindsOf(page).length).toBeGreaterThanOrEqual(5);
  expect(kindsOf(page)).toContain("stranger");
  expect(unsupported(page)).toEqual([]);
  expect(
    unsupported(page.replace('kind: "stranger"', 'kind: "ignore"'))
  ).toEqual(["ignore"]);
});
