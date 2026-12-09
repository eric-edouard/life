export const meta = {
  name: 'life-architecture-audit',
  description: 'Deep read-only audit of Life architecture, folders and debt per area, adversarially verified, then synthesized',
  phases: [
    { title: 'Audit', detail: 'one auditor per area' },
    { title: 'Verify', detail: 'one skeptic per area tries to refute the top findings' },
    { title: 'Synthesize', detail: 'cross-area picture, ratings, fix themes' },
  ],
}

// Re-run (Claude Code): check out origin/main detached in a fresh worktree, then run the saved workflow
// `life-architecture-audit` with args {root: "<that worktree>", previous: "docs/plans/<date>-architecture-audit/report.md"}.
// Save the synthesis as docs/plans/<date>-architecture-audit/report.md. 17 agents: 8 auditors, 8 skeptics, 1 synthesis.
const ROOT = args.root
const PREVIOUS = args.previous
const COMMON = `You audit the Life repo, READ ONLY, at ${ROOT} (a detached worktree of origin/main; never edit, commit, push, run bun install, or run the full check; reading, rg, wc, git log/blame and running a single small test file are fine). Start from AGENTS.md, docs/architecture.md (its "The code" layers), docs/glossary.md, .claude/rules/one-way.md and the rule file for your area. The project's standard: one way to do each thing, dependencies point one way, names from the glossary, files under 800 lines, negative technical debt, the best architecture over minimizing migrations.

Judge your area for: (1) architecture: is the shape right, are the responsibilities and boundaries clear, does data flow one way; (2) folder architecture: does the folder layout say what the code does, are files in the folder they belong to, are there grab-bag folders or misplaced files; (3) debt and spaghetti: tangled control flow, god files/functions, circular or sideways dependencies, duplicated logic (two ways to do one thing), dead code, legacy/compat paths left behind, boolean-flag soup, functions with many params threaded through layers, names that disagree with the glossary, comments that excuse complexity (ponytail notes that have outgrown their ceiling). (4) long-term scalability (the owner's ruling of 10 Dec 2026): Life must survive 20 years of one person's data with no slowdown and no cost growth, on reads and on writes. Look for: reads that scan a whole file, folder or table instead of an index, cursor or window (.claude/rules/memory.md, "Reading"); work or model calls that grow with total history instead of with what is new; files that grow forever and are rewritten or re-parsed whole; per-request or per-tick cost proportional to all data; caches with no bound; prompts whose input grows with the years. Estimate each hot path at 20 years (say 20x today's volume) and name the first thing that breaks. (5) reuse and composability (the owner's ruling of 10 Dec 2026): no duplicated logic; one helper per job (docs/helpers.md), small composable pieces over copies. For UI (Swift, apps/design): a strong design system with progressive granularity (atomic design: tokens, then atoms, molecules, organisms, screens), every color, font, spacing, radius and motion value taken or derived from the design system's tokens, never a literal in a view; repeated view shapes are one component. (6) separation of concerns and modularization (the owner's ruling of 10 Dec 2026): each module has one job and a narrow public surface; I/O, policy and presentation live apart (pure xOf logic separate from readX disk/network reads and from writers); no module reaches into another's internals; cohesion high, coupling low (measure fan-in/fan-out with rg). (7) gating (the owner's ruling of 10 Dec 2026): is each of the angles above enforced by a check that fails the gate (bun run check: fallow zones, scripts/imports.test.ts, lint rules, scripts/*.test.ts guards, Swift checks), ideally deterministic, so a regression cannot land unnoticed? Name every angle in your area that relies on review or memory alone, and the cheapest deterministic check that would catch it (a lint rule, an import test, a size cap, a literal-color scan, a read-path test at 20x data).

Be concrete and evidence-based: every finding cites file:line and what you read there. Prefer fewer, deeper findings over many shallow ones (aim 6 to 12), ranked by how much they hurt. Measure where you can (file sizes, fan-in/fan-out via rg import counts, function lengths). Name real strengths too. Give the area a rating out of 10 (10 = clean shape a new engineer grasps in an hour) with a one-line reason, and separately a scale rating, a reuse rating, a modularity rating and a gating rating out of 10 (judged on (4), (5), (6) and (7); for an area where one of them does not apply, say so and rate it on what does). The area's rating can never be above the lowest of those four by more than 2. Personal data rule: never quote the owner's personal data; this repo has none, keep it that way.`

const AREAS = [
  { key: 'capture', scope: 'Capture: how data enters Life. apps/server/src/sources/ (every source, the contract, archive, imports, sends per source), apps/server/src/apify, web-search, payments, todo-list. Rule files: .claude/rules/sources.md, acts-and-sends.md. Check the source contract: is adding a source one obvious path, or does each source wire itself in several places?' },
  { key: 'voice', scope: 'Voice capture: apps/voice/apps/server (the voice server: pendant pipeline, transcription, chapters), apps/voice/apps/mac-quiet, apps/voice/apps/identity, and their contract with Life (apps/voice/apps/server/openapi.json, apps/server/src/host/voice.ts). Read apps/voice/AGENTS.md. Check the boundary: does Life only use the REST contract, does the voice server reach into Life beyond core/?' },
  { key: 'memory', focus: 'Weigh scale hardest here: memory is the layer that grows for 20 years. ', scope: 'Memory pipeline: apps/server/src/memory/ EXCLUDING memory/matters/ (units, episodes, observations, people, area pages, deletions, corrections, drafts and sends, decisions, reads). Rule files: .claude/rules/memory.md, derived.md. It is ~52k lines: map its sub-areas first, then judge whether memory/ is one folder doing too many jobs (flat folder of many files?) and where the seams should be.' },
  { key: 'matters', focus: 'Weigh scale hard: the matter log is append-only forever. ', scope: 'Matters: apps/server/src/memory/matters/ (matter log, index, folds, steps, legacy, list, arrival, sweep, reread) and how desk wakes and the phone read them. Matters were recently rebuilt (log, index, legacy carry-over, migrations): look hard for legacy/compat paths left behind, two stores, and fold logic duplicated across files.' },
  { key: 'agents', scope: 'Agents (the desk): apps/server/src/desk/ (wakes, runtimes claude/codex/pi, door, main session, send guard, assignments, store and its steps). Rule file: .claude/rules/desk.md, docs/tasks.md. ~22k lines. Check the dispatcher shape, runtime abstraction (one interface, three implementations, or leaks), and the wake rules.' },
  { key: 'host', scope: 'The host shell and foundations: apps/server/src/host/ (~30k lines: http, cli, integrations, schedule, reports, corrections, backfill), apps/server/src/core/, records/, models/, personal/. Check whether host/ is a grab-bag, whether records/ and core/ hold only what they should, and the layer rule from docs/architecture.md (scripts/imports.test.ts).' },
  { key: 'ios', focus: 'Weigh reuse hardest here: the design system (tokens in Kit and docs/design, atomic layers, literals in views; rg for Color(, .font(.system, hex and numeric paddings outside the token files). ', scope: 'The iPhone app and other clients: apps/voice/apps/ios (Life app, Kit packages, Widgets, Watch, NotificationContent/Service, LifeE2E), plus apps/mac (Swift) at a lighter level. ~71k lines of Swift. Read the life-design skill rules only as needed. Check view/model separation, Kit module boundaries, giant views, duplicated wire models, state management, and folder layout.' },
  { key: 'plugin', scope: 'Extension points ("plugin system"): apps/claude-plugin (the Life plugin for Claude), the desk door (apps/server/src/desk/door/), the connector MCP (apps/server/src/host/http/mcp*.ts and its tools), personal add-ons (apps/server/src/personal/), skills, and how a new integration/agent/tool is added. Also apps/design, scripts/ and tools/ briefly. Check: is there one clear extension contract per kind, or ad-hoc wiring; are connector tools defined once.' },
]

const FINDINGS = {
  type: 'object',
  properties: {
    area: { type: 'string' },
    rating: { type: 'number' },
    ratingWhy: { type: 'string' },
    scaleRating: { type: 'number', description: 'out of 10: survives 20 years of data on reads and writes, cost flat' },
    reuseRating: { type: 'number', description: 'out of 10: no duplicated logic; for UI, everything from the design system' },
    modularityRating: { type: 'number', description: 'out of 10: one job per module, I/O, policy and presentation apart, narrow surfaces' },
    gatingRating: { type: 'number', description: 'out of 10: every angle enforced by a deterministic check in bun run check' },
    ungated: { type: 'array', items: { type: 'string' }, description: 'each angle held only by review, with the cheapest deterministic check that would gate it' },
    scaleAt20Years: { type: 'string', description: 'the first thing that breaks or costs more at 20x today, with file:line' },
    shape: { type: 'string', description: '3-6 sentences: what the area is, how it is shaped today, the folder layout verdict' },
    strengths: { type: 'array', items: { type: 'string' } },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'area-N' },
          title: { type: 'string' },
          kind: { type: 'string', enum: ['architecture', 'folders', 'spaghetti', 'duplication', 'layering', 'dead-or-legacy', 'naming', 'size', 'tests', 'scalability', 'design-system', 'modularity', 'gating'] },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          evidence: { type: 'string', description: 'file:line citations and what is there' },
          fix: { type: 'string', description: 'the target shape, concretely' },
          effort: { type: 'string', enum: ['S', 'M', 'L', 'XL'] },
          files: { type: 'array', items: { type: 'string' }, description: 'every file the fix touches (repo-relative)' },
        },
        required: ['id', 'title', 'kind', 'severity', 'evidence', 'fix', 'effort', 'files'],
      },
    },
  },
  required: ['area', 'rating', 'ratingWhy', 'scaleRating', 'reuseRating', 'modularityRating', 'gatingRating', 'ungated', 'scaleAt20Years', 'shape', 'strengths', 'findings'],
}

const VERDICTS = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          holds: { type: 'boolean' },
          note: { type: 'string', description: 'why it holds or not; corrected evidence or fix if the original was off' },
        },
        required: ['id', 'holds', 'note'],
      },
    },
    missed: { type: 'array', items: { type: 'string' }, description: 'up to 3 serious issues the auditor missed, with file:line' },
    ratingFair: { type: 'number', description: 'your own rating out of 10' },
    scaleFair: { type: 'number', description: 'your own scale rating out of 10' },
    reuseFair: { type: 'number', description: 'your own reuse rating out of 10' },
    modularityFair: { type: 'number', description: 'your own modularity rating out of 10' },
    gatingFair: { type: 'number', description: 'your own gating rating out of 10' },
  },
  required: ['verdicts', 'missed', 'ratingFair', 'scaleFair', 'reuseFair', 'modularityFair', 'gatingFair'],
}

const results = await pipeline(
  AREAS,
  a => agent(`${COMMON}\n\nYour area: ${a.focus || ''}${a.scope}`, { label: `audit:${a.key}`, phase: 'Audit', schema: FINDINGS }),
  (r, a) => r && agent(`${COMMON}\n\nYou are a skeptic. Another auditor reported these findings on the area "${a.key}" (${a.scope}). For EACH finding, go to the cited code and try to refute it: is the evidence real and current, is it really debt (or a deliberate, documented decision in AGENTS.md/docs/design/philosophy.md/rule files), is the proposed fix the right shape? Default to holds=false when the evidence does not check out. For each ungated item, check it is not already enforced in bun run check, and drop it if it is. Then name up to 3 serious issues they missed, and give your own five ratings (overall, scale, reuse, modularity, gating), with the same cap: the overall rating at most 2 above the lowest of the other four.\n\nFindings:\n${JSON.stringify(r, null, 1)}`, { label: `verify:${a.key}`, phase: 'Verify', schema: VERDICTS })
      .then(v => ({ ...r, verify: v })),
)

const areas = results.filter(Boolean)
log(`${areas.length}/${AREAS.length} areas audited and verified`)

phase('Synthesize')
const synthesis = await agent(`${COMMON}\n\nYou synthesize a verified architecture audit of the whole repo. Below are per-area audits, each with a skeptic's verdicts (drop findings with holds=false; use the skeptic's corrected notes; include the skeptic's "missed" items as findings if credible). Produce Markdown:\n1. One table: area | auditor rating | skeptic rating | final rating /10 | scale /10 | reuse /10 | modularity /10 | gating /10 | one-line why. Each of the five final columns is its own angle, and the final rating keeps the same cap (at most 2 above the lowest of the other four): the audit's goal is every angle of every area at 8 or more.\n2. Overall rating /10 and a 5-line overall picture (the repo-wide shape, the top structural problems that cross areas).\n2a. Gates to add: every ungated item and every gating finding across areas, deduplicated into the fewest deterministic checks (each: what it checks, where it runs in bun run check, which areas it covers), ranked by how many regressions it would block.
2b. Scale at 20 years: per area, the first thing that breaks or costs more, ranked across the repo.
3. Cross-cutting themes (patterns repeated across areas: e.g. flat mega-folders, legacy paths, duplicated folds, naming drift), each with the areas and citations.\n4. Per area: verified findings ranked, each one line: [severity][effort] title: fix (file refs).\nGive each skeptic's missed item an id <area>-mN (with the files its fix touches) and each 2a gate an id gate-N, and use them in 5 and 6.\n5. Ranked fixes: one list across all areas, highest priority first. Priority = (how many angles below 8 it lifts, and by how much) x (risk if left: data loss, then scale at 20 years, then the rest) / effort. Each line: rank, finding id, the angles it lifts, risk, effort, the files it touches.\n6. Proposed batches: group the ranked fixes into PR-sized batches (one PR each, about a day of work or less). Fixes that touch the same files go in the same batch; two batches that touch the same files are ordered, never run side by side. The 2a gates come first, as their own batches, so each later fix lands already guarded. Each batch: title, the fix ids, the files it touches, track (strict when it touches desk/, host/http/, send paths, memory writers, migrations or prompts/; else default), whether it needs the owner's OK (a migration of stored data), what it waits on, and which batches can run in parallel with it. Order batches by the summed priority of their fixes.\n${PREVIOUS ? `7. Since the last audit (read ${ROOT}/${PREVIOUS}): per area its old and new rating, which of its findings are fixed, still open or worse.\n` : ''}Be direct; no filler.\n\n${JSON.stringify(areas, null, 1)}`, { label: 'synthesize', phase: 'Synthesize' })

return { synthesis, areas }