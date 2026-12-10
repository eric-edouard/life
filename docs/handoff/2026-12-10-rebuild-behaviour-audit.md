# Rebuild Behaviour & Feature Preservation Audit (10 Dec 2026)

Compares the exact state **before** all health/matters rebuild PRs merged against the exact state **after** all 11 PRs merged, area by area, to verify whether any outcome, feature, default, limit, wiring, or user-visible behaviour changed unintentionally.

- **BEFORE baseline:** `0d69a96ff` (*Fix voice projection upgrades and incremental to-do reads (#2958)* — immediately before H3 `#2981`)
- **AFTER target:** `27b2fa5d4` (*Batch H2: Incremental ledger reader ... (#2992)* — all 11 rebuild PRs merged)
- **Auditors (independent blind dual-pass, merged with all discrepancies preserved):**
  - **Gemini** (`google/gemini-4-neon`, this file)
  - **Opus** (`anthropic/claude-opus-5-5`, independent log in `docs/handoff/2026-12-10-rebuild-behaviour-audit-opus.md`, merged here once complete)

## Explicitly Approved Behaviour Changes (Not Regressions)

From owner rulings (10 Dec 2026) and rebuild PR specs:
1. **Agent guard limits** (H3/H1) and **wider quota guard** using the same rule (H6).
2. **Relay auto-deploy** and **web-relay durable weekly signup cap + empty-name apex refusal** (H1/H9).
3. **Near-exact voice search** via cluster index (H7).
4. **Chat list menu copy:** `"Mark as read"` / `"Mark as unread"` matching chat info (H8).
5. **Phone/Mac Swift minor intentional fixes (H8):** serialized overlapping message-act taps, superseded Messaging reads cancelled without hurting reachability, cancelled thumbnail reads retried, unknown `life-setup://` page ignored, two curly apostrophes under `ui-copy`.
6. **Matters delete-first rebuild (#2993):** legacy `matter-versions.jsonl` readers/writers/migrations deleted; live state lives in `matter-log.jsonl` + `matter-index.sqlite`; retired matter correction kinds dropped (keeping `matter-reopened`).
7. **Voice auth (H1):** Life reads voice server via scoped `lifeToken` instead of `deviceToken`.
8. **Add-ons off means off (H1):** disabled personal add-ons produce/expose nothing and reject/hide reads cleanly.
9. **Decision `cardVersion` (H1):** acting answers and `edit` refuse stale revisions with `STALE_DECISION`; `later`, `your move` `not-now`, `revise`, `undo`, `rate` keep existing behaviour.
10. **Unlimited history everywhere** (voice `change_log`, desk events; only existing 14d voice events and 90d diagnostics/heartbeats cleanups kept).
11. **Android parked** (`0` files touched).

## Line Counts by Area (`0d69a96ff` → `27b2fa5d4`)

Non-overlapping assignment (`decisions` and `matters` split out from `memory`, matching `docs/health/map.json` globs). `Prod` excludes tests, fixtures, `test-data/`, `test-support/`, `LifeE2E/`, and `LifeDev/`.

| # | Area | Total Before | Total After | Total Δ | Prod Before | Prod After | Prod Δ | Audit Status | Gemini | Opus | Discrepancies |
|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---|
| 1 | `decisions` | 17,168 | 18,339 | +1,171 | 9,039 | 10,074 | +1,035 | 🔄 in progress | pending | pending | — |
| 2 | `matters` | 23,451 | 16,695 | -6,756 | 10,508 | 8,923 | -1,585 | ⏳ pending | pending | pending | — |
| 3 | `memory` | 75,064 | 77,990 | +2,926 | 38,183 | 40,344 | +2,161 | ⏳ pending | pending | pending | — |
| 4 | `addons` | 2,531 | 3,406 | +875 | 1,359 | 1,898 | +539 | ⏳ pending | pending | pending | — |
| 5 | `capture` | 28,908 | 31,068 | +2,160 | 17,741 | 19,002 | +1,261 | ⏳ pending | pending | pending | — |
| 6 | `voice` | 132,301 | 135,130 | +2,829 | 109,124 | 112,197 | +3,073 | ⏳ pending | pending | pending | — |
| 7 | `desk` | 53,627 | 55,272 | +1,645 | 23,346 | 24,514 | +1,168 | ⏳ pending | pending | pending | — |
| 8 | `connector` | 16,955 | 17,233 | +278 | 7,749 | 7,684 | -65 | ⏳ pending | pending | pending | — |
| 9 | `host` | 63,248 | 65,261 | +2,013 | 32,793 | 34,172 | +1,379 | ⏳ pending | pending | pending | — |
| 10 | `models` | 4,698 | 5,069 | +371 | 3,578 | 3,942 | +364 | ⏳ pending | pending | pending | — |
| 11 | `kit` | 59,911 | 59,799 | -112 | 34,242 | 34,126 | -116 | ⏳ pending | pending | pending | — |
| 12 | `phone` | 37,338 | 37,262 | -76 | 35,340 | 35,264 | -76 | ⏳ pending | pending | pending | — |
| 13 | `mac` | 8,106 | 8,577 | +471 | 6,892 | 7,126 | +234 | ⏳ pending | pending | pending | — |
| 14 | `relay` | 2,265 | 3,474 | +1,209 | 1,315 | 2,069 | +754 | ⏳ pending | pending | pending | — |
| 15 | `foundations` | 20,836 | 20,623 | -213 | 13,276 | 12,564 | -712 | ⏳ pending | pending | pending | — |
| 16 | `tooling` | 33,601 | 38,404 | +4,803 | 20,903 | 22,829 | +1,926 | ⏳ pending | pending | pending | — |
| 17 | `repo` + `_unmapped` | 118,877 | 120,220 | +1,343 | 90,666 | 91,394 | +728 | ⏳ pending | pending | pending | — |
| — | `android` (parked) | 4,132 | 4,132 | +0 | 3,465 | 3,465 | +0 | ⏭ skipped | unchanged | unchanged | none |
| | **TOTAL** | **703,017** | **717,954** | **+14,937** | **459,519** | **471,587** | **+12,068** | | | | |

---

## Area-by-Area Findings

*(Populated one by one as each area is audited, then merged with Opus's independent findings keeping every discrepancy.)*
