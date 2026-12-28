@testable import LifeNavigation
import Foundation
import Testing

// Synthetic regression coverage for `PageDraftReveal` in `PageShell` / `CardFullScreenView`
// (single-column, Duo split actions pane, and Mac). Made-up geometry only.

@Test func waitingOutgoingDraftEligibilityExcludesClosedQueuedSentAndNonOutgoingRequests() {
    #expect(
        PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: false))

    // Non-draft or non-outgoing card.
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: false, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: false))
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: false, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: false))

    // Closed, sent, queued, discarded, answering, or non-answerable requests.
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: false, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: false))
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: true,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: false))
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: true, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: false))
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: true, isDiscarded: false, isAnswering: false, isEditing: false))
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: true, isAnswering: false, isEditing: false))
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: true, isEditing: false))
    // Editing yields to keyboard scroll.
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: true))
}

@Test func pillHiddenWhenDraftIsFullyVisibleIncludingNearBottomEdge() {
    let midScreen = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 520, containerHeight: 700, draftMinY: 260, draftMaxY: 480)
    // Draft ends 2 pt above the fold: old rule showed the pill because targetOffset (14) > tolerance (12).
    let nearBottom = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 900, containerHeight: 700, draftMinY: 480, draftMaxY: 698)
    let splitActions = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 420, containerHeight: 620, draftMinY: 8, draftMaxY: 280)

    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: midScreen))
    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: nearBottom))
    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: splitActions))
}

@Test func pillHiddenAsSoonAsFirstLineIsVisible() {
    // Only the top 20 pt (first line) of the draft is inside the 700 pt viewport; old rule showed the pill.
    let firstLineInView = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1200, containerHeight: 700, draftMinY: 680, draftMaxY: 920)
    // One pixel inside the viewport.
    let onePointInView = PageDraftReveal.Geometry(
        offsetY: 100, contentHeight: 1400, containerHeight: 700, draftMinY: 799, draftMaxY: 1020)

    #expect(
        !PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: firstLineInView))
    #expect(
        !PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: onePointInView))
}

@Test func pillShownOnlyWhenDraftIsCompletelyBelowTheFold() {
    let flushBelowFold = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1200, containerHeight: 700, draftMinY: 700, draftMaxY: 920)
    let wellBelowFold = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1800, containerHeight: 700, draftMinY: 820, draftMaxY: 1040)

    #expect(PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: flushBelowFold))
    #expect(PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: wellBelowFold))
    // Suppressed during rotation restore or when no waiting draft exists.
    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: true, geometry: wellBelowFold))
    #expect(
        !PageDraftReveal.showsDraftPill(hasWaitingDraft: false, isRestoringRotation: false, geometry: wellBelowFold))
}

@Test func pillHiddenWhenDraftIsAboveTheViewport() {
    let scrolledPast = PageDraftReveal.Geometry(
        offsetY: 600, contentHeight: 1600, containerHeight: 700, draftMinY: 200, draftMaxY: 480)
    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: scrolledPast))
}

@Test func pillHandlesDraftTallerThanScreen() {
    // Tall draft starts on screen and runs past the fold: visible, so pill stays hidden (old rule showed it).
    let startsOnScreen = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1800, containerHeight: 700, draftMinY: 200, draftMaxY: 1100)
    // Tall draft spans the entire viewport (top above, bottom below).
    let spansViewport = PageDraftReveal.Geometry(
        offsetY: 400, contentHeight: 1800, containerHeight: 700, draftMinY: 200, draftMaxY: 1200)
    // Tall draft completely below the fold: pill shows.
    let tallBelowFold = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 2000, containerHeight: 700, draftMinY: 750, draftMaxY: 1750)

    #expect(
        !PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: startsOnScreen))
    #expect(
        !PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: spansViewport))
    #expect(PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: tallBelowFold))
}

@Test func pillHiddenWhenGeometryMissingOrDegenerate() {
    let zeroContainer = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1200, containerHeight: 0, draftMinY: 800, draftMaxY: 1000)
    let emptyDraft = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1200, containerHeight: 700, draftMinY: 800, draftMaxY: 800)

    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: nil))
    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: zeroContainer))
    #expect(!PageDraftReveal.showsDraftPill(hasWaitingDraft: true, isRestoringRotation: false, geometry: emptyDraft))
}

@Test func tapTargetBringsDraftIntoViewWithoutOvershootingTallDraft() {
    let normalDraft = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1800, containerHeight: 700, draftMinY: 800, draftMaxY: 1020)
    #expect(PageDraftReveal.targetOffset(for: normalDraft) == 336)

    let tallDraft = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 2000, containerHeight: 700, draftMinY: 800, draftMaxY: 1700)
    #expect(PageDraftReveal.targetOffset(for: tallDraft) == 784)
}
