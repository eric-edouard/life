@testable import LifeNavigation
import Foundation
import Testing

// Synthetic regression coverage for R5 direct send-request reveal in `PageShell` / `CardFullScreenView`
// (single-column and Duo split actions pane). Made-up geometry only.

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
    // Editing yields to keyboard scroll and never steals focus.
    #expect(
        !PageDraftReveal.isWaitingOutgoingDraft(
            hasDraft: true, hasOutgoingOption: true, isAnswerable: true, isClosed: false,
            isSent: false, isQueued: false, isDiscarded: false, isAnswering: false, isEditing: true))
}

@Test func targetsWaitingDraftDirectlyInsteadOfTopOfLongContextOrUnrelatedBottom() {
    // Long context above (0..800), waiting draft at 800..1020, unrelated trailing content down to 1800.
    let geometry = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1800, containerHeight: 700, draftMinY: 800, draftMaxY: 1020)
    // Seats draft bottom + 16 pt margin at container bottom (1020 + 16 - 700 = 336), NOT bottom (1100) and NOT 0.
    #expect(PageDraftReveal.targetOffset(for: geometry) == 336)

    var reveal = PageDraftReveal(revealsDraft: true)
    let target = reveal.revealTarget(
        hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
        isUserScrolling: false, geometry: geometry)
    #expect(target == 336)
    #expect(reveal.isAnimatingReveal)
    // Pill does not flash while animating down to the draft.
    #expect(
        !PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: false, isAnimatingReveal: reveal.isAnimatingReveal,
            geometry: geometry))

    // Once settled at y = 336, neither auto-reveal nor pill fires.
    reveal.noteScrollIdle()
    let settled = PageDraftReveal.Geometry(
        offsetY: 336, contentHeight: 1800, containerHeight: 700, draftMinY: 800, draftMaxY: 1020)
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: settled) == nil)
    #expect(
        !PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: false, isAnimatingReveal: false,
            geometry: settled))
}

@Test func multiScreenDraftAlignsToDraftStartInsteadOfOvershootingPastTop() {
    let tallDraft = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 2000, containerHeight: 700, draftMinY: 800, draftMaxY: 1700)
    // Aligns to draftMinY - 16 = 784 instead of jumping to 1016 (which would cut off the start of the draft).
    #expect(PageDraftReveal.targetOffset(for: tallDraft) == 784)
}

@Test func shortRequestAndDuoSplitVisibleActionsPaneDoNotScrollOrShowPill() {
    let shortSingle = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 520, containerHeight: 700, draftMinY: 260, draftMaxY: 480)
    let splitActions = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 420, containerHeight: 620, draftMinY: 8, draftMaxY: 280)

    var reveal = PageDraftReveal(revealsDraft: true)
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: shortSingle) == nil)
    #expect(
        !PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: false, isAnimatingReveal: false,
            geometry: shortSingle))
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: splitActions) == nil)
    #expect(
        !PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: false, isAnimatingReveal: false,
            geometry: splitActions))
}

@Test func lateContentGrowthBeforeManualScrollRevealsDraft() {
    var reveal = PageDraftReveal(revealsDraft: true)
    // Frame 0: async request not loaded yet.
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: false, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: nil) == nil)
    #expect(reveal.isPending)

    // Frame 1: draft mounts before RichVisualView expands (currently visible at y = 0).
    let beforeVisual = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 460, containerHeight: 700, draftMinY: 200, draftMaxY: 420)
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: beforeVisual) == nil)
    #expect(reveal.isPending)

    // Frame 2: RichVisualView expands and pushes DraftCard below the fold -> reveals naturally.
    let afterVisual = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1120, containerHeight: 700, draftMinY: 820, draftMaxY: 1040)
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: afterVisual) == 356)
}

@Test func manualScrollWinsPermanentlyAndSurfacesDraftReadyPill() {
    var reveal = PageDraftReveal(revealsDraft: true)
    let offscreen = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1200, containerHeight: 700, draftMinY: 820, draftMaxY: 1040)

    // User scrolls manually: cancels auto-reveal permanently.
    reveal.noteUserScroll()
    #expect(!reveal.isPending)
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: offscreen) == nil)

    // Existing `Draft ready` pill appears while scrolled above the draft.
    #expect(
        PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: false, isAnimatingReveal: false,
            geometry: offscreen))

    // Tapping the pill animates down without re-enabling automatic future jumps.
    reveal.notePillJump(targetY: 356)
    #expect(!reveal.isPending)
    #expect(reveal.isAnimatingReveal)
    #expect(
        !PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: false, isAnimatingReveal: reveal.isAnimatingReveal,
            geometry: offscreen))
}

@Test func matterPushOverlayAndRotationRestoreNeverAutoScrollOutOfTurn() {
    var reveal = PageDraftReveal(revealsDraft: true)
    let offscreen = PageDraftReveal.Geometry(
        offsetY: 0, contentHeight: 1200, containerHeight: 700, draftMinY: 820, draftMaxY: 1040)

    // Covered by a pushed Matter page (`isTopLayer == false`): no background scroll.
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: false, isRestoringRotation: false,
            isUserScrolling: false, geometry: offscreen) == nil)

    // Mid-rotation restore (`isRestoringRotation == true`): no scroll and no pill flash.
    #expect(
        reveal.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: true,
            isUserScrolling: false, geometry: offscreen) == nil)
    #expect(
        !PageDraftReveal.showsDraftPill(
            hasWaitingDraft: true, isRestoringRotation: true, isAnimatingReveal: false,
            geometry: offscreen))

    // Other PageShell pages (`revealsDraft: false`) never auto-reveal.
    var otherPage = PageDraftReveal(revealsDraft: false)
    #expect(
        otherPage.revealTarget(
            hasWaitingDraft: true, isTopLayer: true, isRestoringRotation: false,
            isUserScrolling: false, geometry: offscreen) == nil)
}
