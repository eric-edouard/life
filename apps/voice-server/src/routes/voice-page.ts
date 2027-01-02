// Static, data-free assets bundled beside `index.js` (`scripts/build-server.ts`) or read directly in dev.
import { isAbsolute, resolve } from "node:path";

import plotly from "../../assets/plotly-4.0.0.min.js" with { type: "file" };
import cloud from "../voices/cloud.js" with { type: "file" };
import page from "../voices/index.html" with { type: "file" };
import script from "../voices/page.js" with { type: "file" };
import { router } from "./common";

// `bun build --target=bun` emits relative `./<hash>` paths for `type: "file"` imports; resolve against
// `import.meta.dir` so `/voices` works regardless of the server process's working directory.
const assetPath = (file: string) =>
  isAbsolute(file) ? file : resolve(import.meta.dir, file);

// Plotly lives in `assets/`, outside `src/voices/`; injecting its `<script>` here keeps Fallow from
// flagging a missing sibling file in `index.html` while preserving the `/voices/plotly-4.0.0.min.js` URL.
const PLOTLY_SCRIPT_TAG = '<script defer src="./plotly-4.0.0.min.js"></script>';

const pageHeaders = (contentType: string) => ({
  // Plotly's WebGL bundle compiles shaders locally. No remote scripts, fonts or requests.
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src blob:; worker-src blob:; base-uri 'self'; frame-ancestors 'none'; form-action 'none'",
  "Content-Type": contentType,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
});

export function voicePageRoutes() {
  const routes = router();
  routes.get("/voices", async () => {
    const html = (await Bun.file(assetPath(page)).text()).replace(
      "<!--plotly-script-->",
      PLOTLY_SCRIPT_TAG
    );
    return new Response(html, {
      headers: pageHeaders("text/html; charset=utf-8"),
    });
  });
  for (const [path, file, contentType] of [
    ["/voices/cloud.js", cloud, "text/javascript; charset=utf-8"],
    ["/voices/page.js", script, "text/javascript; charset=utf-8"],
    ["/voices/plotly-4.0.0.min.js", plotly, "text/javascript; charset=utf-8"],
  ] as const) {
    routes.get(
      path,
      () =>
        new Response(Bun.file(assetPath(file)), {
          headers: pageHeaders(contentType),
        })
    );
  }
  return routes;
}
