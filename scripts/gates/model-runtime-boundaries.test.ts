import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { nodesOf, TEST_FILE, textOf } from "./gate-source.test";

const ENDPOINT =
  /\/(?:v\d+\/)?(?:chat\/completions|responses)(?:[/?#]|$)|\/v\d+\/messages(?:[/?#]|$)/u;
const WEB_FETCH = /export async function webFetch\(/u;
const WEB_IMPORT = /import.*webFetch.*from/u;

const code = async (): Promise<(readonly [string, string])[]> =>
  Promise.all(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts"])
      .filter((file) => !TEST_FILE.test(file))
      .map(
        async (file): Promise<readonly [string, string]> => [
          file,
          await Bun.file(join(LIFE_CODE_DIR, file)).text(),
        ]
      )
  );

describe("model and runtime boundaries", () => {
  it("models-http-provider-only: model HTTP endpoints belong only to model providers", async (): Promise<void> => {
    const offenders = (await code())
      .filter(
        ([file, text]) =>
          !file.startsWith("apps/server/src/models/providers/") &&
          nodesOf(text, file).some((node) => {
            const value = textOf(node);
            return value !== undefined && ENDPOINT.test(value);
          })
      )
      .map(([file]) => file);
    expect(offenders).toStrictEqual([]);
  });

  it("desk-web-fetch-shared-home: shared web fetching lives above runtime-specific adapters", async (): Promise<void> => {
    expect(
      (await code())
        .filter(([, text]) => WEB_FETCH.test(text))
        .map(([file]) => file)
    ).toStrictEqual(["apps/server/src/desk/runtimes/web-fetch.ts"]);
    expect(
      (await code())
        .filter(([, text]) => WEB_IMPORT.test(text))
        .map(([file]) => file)
    ).toStrictEqual(["apps/server/src/desk/runtimes/pi/web-tools.ts"]);
  });
});
