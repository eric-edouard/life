# Remember and verify evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J025

Search recorded words and memory, then check a citation

Evidence: [search-in-worker.ts](../../../apps/server/src/host/search/search-in-worker.ts), [search.ts](../../../apps/server/src/memory/search/search.ts), [memory-read-tools.ts](../../../apps/server/src/host/http/tools/memory-read-tools.ts), [LinkAction.swift](../../../apps/ios/Kit/Sources/LifeNavigation/Navigation/LinkAction.swift)

Related tests: [search.test.ts](../../../apps/server/src/memory/search/search.test.ts), [voice-server-feed.test.ts](../../../apps/server/src/sources/voice-server/voice-server-feed.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `voice-server-feed.test.ts`.

iOS examples: `testAMessageLinkOpensEvidence`, `testAQuoteSaysWhereItCameFrom`, `testTheFactLeadsAndItsWebSourceOpens`.

## LIFE-J026

Review people, places and the matters they relate to

Evidence: [matter.ts](../../../apps/server/src/records/matter.ts), [MatterEvidenceRow.swift](../../../apps/ios/Life/Items/MatterEvidenceRow.swift), [MatterFullScreenView.swift](../../../apps/ios/Life/Items/MatterFullScreenView.swift)

Related tests: [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

iOS examples: `testAPlaceOpensInTheMapsAppThePhoneHas`, `testPersonAndMatterPages`, `testUnderWayRowOpensItsMatter`.

## LIFE-J027

Reconstruct a day and review the nightly report

Evidence: [episode.ts](../../../apps/server/src/records/episode.ts), [episodes.ts](../../../apps/server/src/memory/episodes/episodes.ts), [processing-steps.ts](../../../apps/server/src/host/night/processing-steps.ts), [report.ts](../../../apps/server/src/host/outputs/report.ts), [life-status-tools.ts](../../../apps/server/src/host/http/tools/life-status-tools.ts)

Related tests: [e2e-key-flows.test.ts](../../../scripts/e2e/e2e-key-flows.test.ts), [report.test.ts](../../../apps/server/src/host/outputs/report.test.ts)

## LIFE-J060

Review available photos, descriptions and payment evidence

Evidence: [photos.ts](../../../apps/server/src/sources/photos/photos.ts)

Related tests: [photos.test.ts](../../../apps/server/src/sources/photos/photos.test.ts), [describe-photos.test.ts](../../../apps/server/src/host/watcher/describe-photos.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `photos.test.ts`, `describe-photos.test.ts`.

## LIFE-J028

See past episodes in a calendar without editing unrelated events

Evidence: [episode.ts](../../../apps/server/src/records/episode.ts), [past-calendar.ts](../../../apps/server/src/host/outputs/past-calendar.ts), [past-events.ts](../../../apps/server/src/memory/reads/past-events.ts)

Related tests: [past-calendar.test.ts](../../../apps/server/src/host/outputs/past-calendar.test.ts), [calendar-events.test.ts](../../../apps/server/src/memory/appointments/calendar-events.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `past-calendar.test.ts`, `calendar-events.test.ts`.

## LIFE-J029

Save a statement or correct a fact

Evidence: [correction.ts](../../../apps/server/src/records/correction.ts), [record-corrections.ts](../../../apps/server/src/memory/corrections/record-corrections.ts), [told-life.ts](../../../apps/server/src/memory/units/told-life.ts), [memory-correction-tools.ts](../../../apps/server/src/host/http/tools/memory-correction-tools.ts), [instruction-tools.ts](../../../apps/server/src/host/http/tools/instruction-tools.ts), [directory-tools.ts](../../../apps/server/src/host/http/tools/directory-tools.ts)

Related tests: [correction-writes.test.ts](../../../apps/server/src/memory/corrections/correction-writes.test.ts)

## LIFE-J030

Preview and remove selected records or words

Evidence: [deletion-targets.ts](../../../apps/server/src/memory/corrections/deletion-targets.ts), [memory-correction-tools.ts](../../../apps/server/src/host/http/tools/memory-correction-tools.ts), [delete-from-memory.ts](../../../apps/server/src/memory/corrections/delete-from-memory.ts)

Related tests: [deletion-door.test.ts](../../../apps/server/src/host/acts/deletion-door.test.ts)

## LIFE-J004

Identify a person, skip the question or dismiss it permanently

Evidence: [AskActionsSection.swift](../../../apps/ios/Life/Items/AskActionsSection.swift), [memory-correction-tools.ts](../../../apps/server/src/host/http/tools/memory-correction-tools.ts)

Related tests: [owner-requests-dismissed.test.ts](../../../apps/server/src/memory/owner-requests/owner-requests-dismissed.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

Case notes: [Reconciliation](../../../docs/research/2026-12-12-product-discovery/reconciliation.md#life-j004).

iOS examples: `testPersonAsTheAnswer`, `testSkipAWhoCard`.

## LIFE-J031

Maintain people, projects and areas in the directory

Evidence: [change-directory-entry.ts](../../../apps/server/src/host/acts/change-directory-entry.ts), [directory-tools.ts](../../../apps/server/src/host/http/tools/directory-tools.ts)

Related tests: [directory-owner.test.ts](../../../apps/server/src/host/acts/directory-owner.test.ts), [directory-people.test.ts](../../../apps/server/src/host/acts/directory-people.test.ts), [directory-projects.test.ts](../../../apps/server/src/host/acts/directory-projects.test.ts)
