# Faster Life server reads [VERIFYING]
Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/server-read-performance

Reduce elapsed time, CPU and peak resident memory for search, day, matter and people reads. Attribute the gap between connector and tool timings. Keep agent judgment, model choice, startup, answer generation, UI, permissions and data contracts unchanged. Owner authorized implementation with no regression.

## Milestones
- [x] Establish matched measurements · D01
- [x] Separate connector costs · D02
- [x] Reduce search and day work · D03
- [x] Reduce matter and people work · D04
- [ ] Verify on the installed host · D05

## Method and decisions

1. Pin installed and candidate revisions. Include the merged collection selector on both sides when evaluating incremental changes. Keep real inputs and measurements private. Repeat identical queries on an isolated current copy with synthetic controls. Measure first use separately from ten warm reads, interleave baseline and candidate, record idle load and test two concurrent requests. Keep connector, main and worker samples separate. Correlate by trace, measure wall time, process CPU, peak and settled RSS, result bytes and row counts. Distinguish missing CPU observations from zero. Exclude only caller-requested waits. Record errors separately.
2. First isolate transport with small unchanged reads and larger replies. Compare equivalent authorized local and external calls where possible. Time client round trip, ingress, auth, queue, handler, serialization and response flush using existing spans first. Treat unobserved time as unassigned. Check connection reuse. Change only a measured, Life-controlled cost. Preserve admission, cancellation, progress, timeouts and stream backpressure.
3. Prioritize search for frequency and day reads for CPU. Separate worker queue from actual search phases, ranking and hydration. Test recent narrow, multi-month and older cross-source searches. For day summaries, selected sections and full days, trace which data is built before projection. Keep every section, the full version and the nightly dayRecords digest and input unchanged. Compare ranked IDs, evidence, dates, source visibility and paging across sparse and dense days, including a time-zone boundary.
4. Trace single detail and running, open, filtered and closed matter reads. Inspect existing row reuse, invalidation, per-row request matching and version computation. Compare compact and detailed costs independently. For people, compare exact lookup, ambiguous names and directory pages. Measure work before visibility and paging, then avoid repeated joins or unnecessary enrichment if dominant. Check hidden and deleted rows, updates between calls, day rollover, per-agent scope, counts, cursors and unchanged-version replies. No speculative cache or forced model path.
5. Ship independently measurable changes in order of time saved per typical workload. Compare full output equivalence on fixed inputs and check errors and parallel isolation. Require improvement beyond baseline variation with no unexplained CPU, memory, latency or completeness regression. Revert changes that fail. Check shared host paths on Linux CI and macOS, report untested Windows coverage. Repeat matched read-only probes after confirming the installed revision. Report each before/after pair and residual external costs separately.

The installed host still needs verification after promotion. No live writes, stored changes or new external services.

## Decisions after profiling
D01 and D02 are measurement only. Record cold, ten warm, invalidated and concurrent conditions separately. Include event-loop holds and process RSS. On the private copy check dependencies and reject degraded search as end-to-end proof. Report isolated component timings separately. Compare the same ordered outputs and versions on a fixed snapshot. Preserve the existing permission checks for each caller, hidden and deleted sources, withheld payments, and changed and unchanged reads. No new caller-specific cache. Live probes use owner calls with known hits only, allowing normal logging and index upkeep. Agent review probes stay on the copy.

D02 uses client elapsed time and server logs for serialized calls and curl timing of the same anonymous denial over reused loopback and public connections. No claim of exact attribution across unauthenticated and authenticated paths. Leave residual time unassigned. If pursuing a transport change, first isolate auth and response completion using temporary content-free request IDs and monotonic phase timings on the copy. No production transport change on present evidence.

D03. Day profiles show settings reads inside every chat filter. Read the Life chat setting once per synchronous between batch, preserve mail and automation checks, range and order, and verify setting changes between calls. Target 50% lower filter CPU. Search profiles show a point query sorting vector blobs in a temporary B-tree. Try sorting rowids alone via an indexed subquery in scanVectorRows, preserving rowid order and all hashes, ties and missing rows. Leave partition scans and scoring alone. Target 10% lower point lookup time or peak memory, verify same ranked results around the lookup boundary and across groups.

D04. The book repeatedly checks each ledger entry for every matter. Move invariant isListed, stands and instruction filtering to indexOf once, leaving per-matter membership, made items and ordering intact. Check a multi-matter book with shared and unrelated entries, and retirement. Target 50% less ledger filtering CPU. The directory reparses a multi-megabyte derived exchange file each time. Use keptReader with one entry for the last timestamp per ref only, shared by person and directory standing. Leave the full reader for writer and detail callers intact. Check missing, invalid, replaced and removed files, multiple refs and exact timestamp order. Target 75% lower warm timestamp lookup cost. Keep only changes with repeatable benefit and no material aggregate regression.

## Isolated macOS results
Two fresh processes per build in ABBA order, five warm samples per process. All 120 serialized results had one hash per workload. The mixed requests and reads after a log append and exchange file stamp change matched too.

| Read | Median elapsed ms, before → after | Median process CPU ms, before → after |
| --- | --- | --- |
| Day | 406.5 → 291 | 435 → 318.5 |
| Search | 276 → 214.5 | 291.5 → 234.5 |
| People | 161.5 → 128.5 | 181 → 137 |
| Open matters | 138 → 127.5 | 156.5 → 144.5 |
| Matter detail | 125 → 117.5 | 130 → 124 |

The chat filter used 85% less CPU, vector lookup took 56% less time and warm timestamp lookup dropped from 29 ms to under 0.01 ms. A synthetic 150-matter book used 47% less CPU overall. The ledger filter alone was not timed. Detail timing may be noise. Resident memory rose around 3% during warm sampling while separate runs showed slightly lower peaks. No reliable RAM saving.

A reused public connection took a median 417 ms to reject an anonymous request versus under 1 ms locally. This is consistent with the previously observed connector gap. It gives no exact attribution for authenticated calls. Search was measured at the worker function. These results do not cover the installed gateway, every caller or Windows.
