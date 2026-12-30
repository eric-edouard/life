# Fast matter lists [DONE]
Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/fast-matter-collections

A request for all open matters hit the agent character cap, triggering repeated filtered reads and long generation. Let the model choose a compact read_matters view and request an entire list in a short life:items selector. Keep ordinary reads and blocks unchanged. Expand only in the main answer path to existing linked Markdown server-side (items arrays cap at eight and cards depend on client state). Use the same ordered visible rows, validated open/running filters and no hidden override. Escape labels and validate ids. No new action, prompt version, cache, storage or client protocol. Advertise through tool help. Preserve errors and empty results explicitly and avoid stale or partial lists. Verify streaming and saved reply parity, invalid filters, hidden rows, overlap, a filtered list and a large list. Measure size and latency separately from model time.

## Milestones
- [x] Compact read · D01
- [x] Expand collection · D02
- [x] Test and deliver · D03

Independent review conditions accepted. Recognize a strict selector before parseBlock, never change the items wire. Expand in ordered streaming with the generation guard and in checkedTextOf only for main follow-ups and parts. Use separate authenticated POST with isolated worker reads and unchanged bare GET. Validate open/running, area, project, person and noProject, refuse invalid filters. Always apply hidden visibility to compact and displayed lists. Main compact read supplies a ready fence. Server counts and groups Needs you then Also open, ranked within groups, with escaped names and short next steps. Validate ids, fail visibly on incomplete fences or errors and state empty matches. Preserve whole-reply deletion and preview protections through refs. Check concurrent scopes, bare GET, failure, stale generations, worker exclusion, compact budget, refs and follow-up parity.

Synthetic proof with 138 rows on macOS. Local gateway and worker returned all rows in 309 ms cold and 2.5 and 1.8 ms warm. Rendering and extracting refs with rows supplied took 0.6 ms. These measurements exclude model time. Focused server tests covered visibility, scope, errors, streaming, refs and retirement.
