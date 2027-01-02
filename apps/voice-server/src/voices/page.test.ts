import { expect, test } from "bun:test";

import { z } from "zod";

const ANSWER_KIND = /\banswer\(\s*\{\s*kind:\s*"([^"]+)"/g;
const kindsOf = (source: string) =>
  [...source.matchAll(ANSWER_KIND)].map((match) => match[1]);

const openApiAnswerSchema = z.object({
  paths: z.object({
    "/naming-queue/answer": z.object({
      post: z.object({
        requestBody: z.object({
          content: z.object({
            "application/json": z.object({
              schema: z.object({
                properties: z.object({
                  answer: z.object({
                    oneOf: z.array(
                      z.object({
                        properties: z.object({
                          kind: z.object({ enum: z.array(z.string()) }),
                        }),
                      })
                    ),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    }),
  }),
});

test("voice-reader-route-contract: every voices page answer kind is accepted by the route", async () => {
  const spec = openApiAnswerSchema.parse(
    await Bun.file(new URL("../../openapi.json", import.meta.url)).json()
  );
  const page = await Bun.file(new URL("page.js", import.meta.url)).text();
  const { answer } =
    spec.paths["/naming-queue/answer"].post.requestBody.content[
      "application/json"
    ].schema.properties;
  const kinds = new Set(
    answer.oneOf.flatMap((branch) => branch.properties.kind.enum.slice(0, 1))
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
