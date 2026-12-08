import { z } from "zod";
import { readResourceSamples } from "../../memory/run-log";
import { integrationsNow } from "../integrations";
import { hisOnly, type LifeServer, tool } from "./mcp-tool";

// The connector's reads of his Mac's setup, his token only: `read_integrations` (`host/integrations.ts`), for his app's
// setup and onboarding, the same read Life.app's menu and setup and `bun life bridge` use; and `read_resource_samples`,
// what loads his Mac. Nothing stored.

export function integrationsTool(server: LifeServer) {
  tool(server, {
    access: "read",
    input: z.object({}),
    name: "read_integrations",
    run: hisOnly(() => integrationsNow()),
    says: [
      "His token only. What he can turn on and where each stands, for his app's setup and onboarding (JSON array): each one's group, name, what leaves the computer, its requirements in order, `state` and `why`, and the AI's `howFarBack` choices (picked with `change_setting {backfillFrom}`). Fields: `fetch(\"ask/read_integrations\")`.",
      "His token only. What he can turn on and where each stands, for his app's setup and onboarding (JSON array): `id` (`ai`, `voice`, `pendant`, `source:<name>`, `network:<name>`), `group` (`ai`, `voice`, `sources`, `messaging`, `phone`), `name`, `icon` (an asset name both apps ship), `value` (`ask` and `answer`: one example), `privacy` (what leaves the computer, to whom, how to turn it off), `requirements` in the order he meets them, each with `done` (`permission` `check`; `sign_in` `with`; `key` `name`, `opens` the page where it is made; `credits` `with`; `install` `what`; `device` `what`), `state` (`off`, `waiting_on_user`, `connecting`, `working`, `broken`) and `why` (plain words, for waiting_on_user and broken); a source's `holds` (what it holds, as one line) and `backfill` (how far its backfill reads, or that its import is paused); the AI's `howFarBack` (`choices`, each a `from` day, a `label`, its `tokens`, `hours` and `usd` when billed, and the `picked` day, written with `change_setting {backfillFrom}`).",
    ],
  });
  tool(server, {
    access: "read",
    input: z.object({}),
    name: "read_resource_samples",
    run: hisOnly(async () => readResourceSamples()),
    says: [
      "His token only. What loads his Mac, for his app, not questions about his life (JSON): the last hour's samples, one a minute, and `latest`: CPU and memory per group of Life's processes, load, free memory, swap, disk, battery, power, thermal; null where its tool failed. Fields: `fetch(\"ask/read_resource_samples\")`.",
      "His token only. What loads his Mac, for his app, not for questions about his life (JSON): `hour`, the last hour's samples at one a minute, oldest first, and `latest`. A sample: `time`; `procs`, per group of Life's processes (`life.<command>`, `voice.<helper>`, `embedder`, `describer`, `homeserver`, `bridge.<network>`, `agent.<id>`) `[cpu %, rss MB]`; `load` (1, 5, 15 min), `memFree` (%), `swapMb`, `diskFreeGb`, `battery` (%), `power` (`ac`, `battery`), `thermal` (`nominal` or a warning level); any of them null when its tool failed.",
    ],
  });
}
