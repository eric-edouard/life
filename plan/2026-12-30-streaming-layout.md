# Streaming layout [MEASURED]
Created: 2026-12-30
Updated: 2026-12-30
Branch: perf/streaming-layout

Reduce CPU, allocations and stalls in long streaming threads while preserving pixels, selection, links, Dynamic Type, gestures, keyboard, send and reveal transitions. No timing changes. Use the existing stable IDs, mounted pages and anchoring. Profile before and after on the same physical phone with saved and live answers. Separate XCTest overlap. Check layout equality, selection, invalidation and tab return. Keep a signed baseline to restore if needed.

## Milestones
- [x] Baseline · Compare the installed build with main and save a trace.
- [x] Text · Avoid redundant TextKit probes, reuse inline faces per render and remove temporary arrays.
- [ ] Layout · Isolate stable rows or chunks from stream updates. Reuse measurement only within compatible layout proposals and reset on invalidation. Avoid irrelevant hidden-tab work without deferring data or losing focus.
- [ ] Verify · Exercise focused regression tests, then install and compare on device. Reject regressions and report inconclusive results. No wire or Android behavior change.

## Review amendments

The signed baseline and base have identical iOS and font trees (including the previous table fix). Compare optimized Release builds with identical synthetic replay, same type size and conditions, alternating order, then check on the physical phone. Report thermal state if accessible. Count hitches separately from time in TextLayout and alignment, flag test overlap. A changed live response is not a controlled comparison. Reject a repeatable slowdown, stale output or changed geometry and restore if necessary.

1. TextKit measured probes must keep exact widths and actual drawing width sync on resize, including A/B/A and subpoint widths. Avoid container mutations for speculative cached widths, never for a real resize. Check selection and wrapping.
2. Keep UnchangedTurn and the real stack. Avoid unused settled lookup while writing and isolate finished attributed runs. Preserve links, draft targets, colors, style, live versus settled controls and word reveal.
3. Reuse child natural size and explicit guide only for identical proposals, reset on subview changes. Recompute viewport-dependent output and write the room flag every placement. Reject stale keyboard or pin geometry.
4. Share faces within a render only. Check styled lists, headings, quotes, links and Dynamic Type.
5. Check hidden samples first. Never gate on isTopLayer, pause data, replace mounted views or defer updates during navigation. Skip any unsupported optimization. Verify return from other tabs.
6. Build runs linearly and avoid duplicated arrays. Check order, spacing and IDs.
Verify send, keyboard, scrolling up, return, selection and transition behavior. Identify untested cases. Review found no need for a redesign.

## Results

1. Cached width probes no longer rewrap the drawing view. All 11 hosted text height tests passed, including selection, fractional widths, live to settled height, and word reveal.
2. Keep the existing turn comparisons. Skip settled lookup during writing and reuse a passage while its attributed string identity and reveal mode match.
3. No new layout cache. The trace showed 183 samples measuring the child and 199 looking up its explicit guide. These are separate operations. It did not establish repeated work on unchanged geometry. Caching across changes risks stale scroll anchoring.
4. Reuse prose faces within one render and resolve the code font only when needed.
5. No tab changes. The streaming trace showed one sample each in the chat cell and search settings. A visibility gate risks a jump when returning.
6. Accumulate contiguous blocks in one pass and enumerate without copying arrays.

On the iPhone 17, an isolated Release app rendered two saved answers and one growing answer during programmatic scrolling. Each trial streamed for three seconds then scrolled for two more. The display link ran at 60 Hz with nominal thermal state, Large text and identical final height (3902 points). Times below are callback intervals, not a count of presented frames. Memory is process footprint at trial end in a shared process.

| Trial | Version | CPU seconds | p95 ms | Worst ms | Gaps over 20.84 ms | MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Base | 1.683 | 21.42 | 49.99 | 17 | 75 |
| 2 | Change | 1.513 | 20.15 | 25.74 | 10 | 74 |
| 3 | Change | 1.484 | 20.33 | 39.81 | 12 | 78 |
| 4 | Base | 1.697 | 20.96 | 42.77 | 15 | 71 |
| 5 | Change | 1.483 | 19.88 | 38.31 | 12 | 71 |
| 6 | Base | 1.730 | 20.89 | 43.30 | 15 | 69 |
| 7 | Base | 1.701 | 20.61 | 43.75 | 13 | 69 |
| 8 | Change | 1.479 | 20.54 | 40.49 | 12 | 69 |

The simulator mixed prose and table benchmark matched heights across 216 measured updates per version. Median update time fell from 0.555 to 0.429 ms. No separate post-change alignment or TextLayout profile. The 120 Hz run was deferred to keep the phone free. Full app transitions, mid-stream type changes, links, keyboard, tabs, Mac and Duo remain unverified. No change to those controls or to streaming cadence.
