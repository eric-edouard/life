import { expect, test } from "bun:test";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";

import notDesigned from "../../../docs/design/not-designed-yet.json";
import { readComponentOverview } from "../../../scripts/gen/component-overview";
import { ComponentOverview } from "./pages/component-overview";

test("the Components page renders every exported drawing and every outstanding Swift view", async () => {
  const library: unknown = await import(
    join(import.meta.dir, "../../../docs/design/system/index.js")
  );
  const markup = renderToStaticMarkup(
    <ComponentOverview
      example={() => null}
      overview={readComponentOverview()}
    />
  );
  const names =
    typeof library === "object" && library !== null ? Object.keys(library) : [];
  for (const name of names) {
    expect(markup).toContain(`>${name}</h2>`);
  }
  for (const [name, file] of Object.entries(notDesigned)) {
    expect(markup).toContain(`>${name}</dt>`);
    expect(markup).toContain(`>${file}</dd>`);
  }
});
