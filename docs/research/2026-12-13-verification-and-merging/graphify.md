# Reference for the Graphify dependency spike

Graphify found all nine direct imports of the spending module in a small Life sample. It found none of the three selected dependencies that rely on file reads or prompt verification. Use it to find likely callers and review scope. A missing edge is not a reason to skip a check.

Measured 13 December 2026 on [4b0b145d1](https://github.com/eric-edouard/life/tree/4b0b145d1059733c73ffff93da61d556df4b823f) with locally installed [Graphify](https://github.com/Graphify-Labs/graphify) 0.9.129. Code-only extraction produced 287 nodes and 534 edges from 17 files. No semantic model, project integration or full-repo scan was used.

| Dependency checked against source                              | Direct link in the sample                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Nine TypeScript importers of spending-stop.ts, including tests | 9 of 9 through imports. Calls included claim to recordSpendingStopDecision and wake to spendingGateOf. |
| style-refresh.ts calling readLogSince in jsonl.ts              | Both the import and a call were present.                                                               |
| LifesEnumsTests.swift reading server/src/core/runtimes.ts      | No file-to-file link                                                                                   |
| ContractTests.swift reading voice-server/openapi.json          | No file-to-file link                                                                                   |
| prompt-versions.ts hashing spending-stop.ts                    | No direct link to that file. A dynamic import resolved only to a module label.                         |

## Reproduce in an empty temporary directory

Run from the repository root with the recorded Graphify version. The command copies only the selected tracked files. The graph remains outside the repository.

```sh
rev=4b0b145d1059733c73ffff93da61d556df4b823f
d=$(mktemp -d)
mkdir "$d/src"
git grep -l 'from .*spending-stop' "$rev" -- apps/server/src | cut -d: -f2- > "$d/inputs"
printf '%s\n' \
  apps/server/src/agent-service/owner-requests/spending-stop.ts \
  apps/server/src/core/jsonl.ts apps/server/src/core/runtimes.ts \
  apps/server/src/host/watcher/style-refresh.ts \
  apps/ios/Kit/Tests/LifeConnectorTests/LifesEnumsTests.swift \
  apps/ios/Kit/Tests/UploadTests/ContractTests.swift \
  apps/voice-server/openapi.json scripts/evals/prompt-versions.ts >> "$d/inputs"
git archive "$rev" $(cat "$d/inputs") | tar -xf - -C "$d/src"
cd "$d/src"
env -i HOME="$d" PATH="$PATH" "$(command -v graphify)" update . --no-cluster
python3 - <<'PY'
import json
with open("graphify-out/graph.json") as data:
    graph = json.load(data)
files = {n["id"]: n.get("source_file") for n in graph["nodes"]}
edges = graph.get("links", graph.get("edges"))
for source, relation, target in sorted({
    (files[e["source"]], e["relation"], files[e["target"]])
    for e in edges if files.get(e["source"]) and files.get(e["target"])
    and files[e["source"]] != files[e["target"]]
}):
    print(source, relation, target)
PY
```

## What this proves

The sample was chosen to exercise known hard cases. It is too small to estimate repository-wide recall or token savings. Graphify reported partial Swift parsing at line 73 of ContractTests.swift and no symbols for two TypeScript test files. The imports from those files were still present. A missing direct edge does not rule out an indirect path in a larger graph.

Life already uses [Bun’s change selection](../../../scripts/gates/check-scope.ts), [Swift file-read discovery](../../../scripts/gates/check-swift-targets.ts) and [explicit prompt inputs](../../../scripts/evals/prompt-versions.ts). Keep those as authoritative evidence. Compare Graphify against plain search and the installed Fallow symbol-impact command before adding a required tool. Test whether it saves time finding callers, overlapping PRs, architecture boundaries and review context. Retain revision, provenance and confidence on every derived edge. Keep inferred edges advisory and invalidate stale graph data after base changes.

Next experiment: replay representative merged changes with and without graph-assisted discovery. Record missed consumers, extra candidates, cold and warm query time, agent context consumed and index maintenance cost. A graph cannot diagnose a spinning worker, guarantee reproducibility or protect main from concurrent writes.
