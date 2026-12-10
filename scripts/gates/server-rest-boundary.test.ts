import { expect, test } from "bun:test";
import {
  importedFileOf,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";
import { importsOf } from "./zone-fixture";

const HTTP_IMPORTERS: string[] = [];
const HTTP_ENTRY = /\/host\/(cli|gateway)\.ts$/;
test("case host-http-layer-order: Life uses the voice REST boundary; host/http has named importers", () => {
  const code = readGateCode([
    "apps/server/src",
    "apps/voice/apps/server/src",
    "apps/voice/packages/db/src",
  ]);
  const known = new Set(code.map(({ file }) => file));
  const http: string[] = [];
  const voiceImports: string[] = [];
  for (const { file, source } of code.filter((entry) =>
    entry.file.startsWith("apps/server/src/")
  )) {
    for (const spec of importsOf(source, file)) {
      const resolved = importedFileOf(file, spec, known);
      if (spec.startsWith("@voice/") || resolved?.startsWith("apps/voice/")) {
        voiceImports.push(`${file}: ${spec}`);
      }
      const to = importedFileOf(file, spec, known);
      if (
        file.startsWith("apps/server/src/host/") &&
        to?.startsWith("apps/server/src/host/http/") &&
        !file.startsWith("apps/server/src/host/http/") &&
        !HTTP_ENTRY.test(file)
      ) {
        http.push(`${file} -> ${to}`);
      }
    }
  }
  expect(voiceImports).toEqual([]);
  expect(http.toSorted()).toEqual(HTTP_IMPORTERS);
});

test("voice-reader-route-contract: relative Life imports cannot bypass the voice REST boundary", () => {
  const known = new Set([
    "apps/voice/apps/server/src/app.ts",
    "apps/voice/packages/db/src/index.ts",
    "apps/voice/apps/identity/src/index.ts",
  ]);
  for (const spec of [
    "../../../voice/apps/server/src/app",
    "../../../voice/packages/db/src/index",
    "../../../voice/apps/identity/src/index",
  ]) {
    expect(
      importedFileOf("apps/server/src/host/voice.ts", spec, known)?.startsWith(
        "apps/voice/"
      )
    ).toBe(true);
  }
});
