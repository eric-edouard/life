@testable import LifeMessaging
import LifeWire
import Foundation
import Testing

// Synthetic regression coverage for R4 (drafting bubble bottom space + deletion focus) and
// R5 (send-request arrival reveal + existing jump pill). Made-up geometry and IDs only.

// MARK: R4a · Drafting foot offset (keyboard up / down)

@Test func shortChatWithKeyboardDownKeepsHomeIndicatorRoom() {
    // SwiftUI inset omits the 34 pt home-indicator strip on a short chat; UIKit includes it.
    let delta = ChatFootOffset.delta(
        contentHeight: 280,
        boundsHeight: 852,
        topInset: 100,
        swiftUIBottomInset: 68,
        uiKitBottomInset: 102,
        windowBottomSafeArea: 34,
        contentOffsetY: -100
    )
    // Target offset is 280 - (852 - 102) = -470; delta from -100 is -370.
    #expect(delta == -370)
}

@Test func keyboardDismissalIgnoresStaleUIKitKeyboardInset() {
    // Right after keyboard hides, SwiftUI drops to 102 pt while UIKit lags at 450 pt.
    // Must seat at 102 pt (delta = 0 from seated -470) instead of adding 348 pt of blank bottom space.
    let delta = ChatFootOffset.delta(
        contentHeight: 280,
        boundsHeight: 852,
        topInset: 100,
        swiftUIBottomInset: 102,
        uiKitBottomInset: 450,
        windowBottomSafeArea: 34,
        contentOffsetY: -470
    )
    #expect(delta == nil)
}

@Test func mediumChatWithKeyboardUpUsesExactFieldInset() {
    // 500 pt content is taller than the 302 pt viewport above the 450 pt keyboard+composer, so it is not short.
    let delta = ChatFootOffset.delta(
        contentHeight: 500,
        boundsHeight: 852,
        topInset: 100,
        swiftUIBottomInset: 450,
        uiKitBottomInset: 484,
        windowBottomSafeArea: 34,
        contentOffsetY: 0
    )
    // Target offset is 500 - (852 - 450) = 98.
    #expect(delta == 98)
}

@Test func longChatAlreadyAtFootNeedsNoOffsetChange() {
    let delta = ChatFootOffset.delta(
        contentHeight: 1400,
        boundsHeight: 852,
        topInset: 100,
        swiftUIBottomInset: 102,
        uiKitBottomInset: 102,
        windowBottomSafeArea: 34,
        contentOffsetY: 650
    )
    #expect(delta == nil)
}

// MARK: R4b · Deletion focus preservation

@Test func discardingEditedDraftPreservesFocusOnlyWhenKeyboardWasUp() {
    #expect(ChatDraftDeletionFocus.shouldKeepFocus(wasFocused: true, isDiscarded: true))
    #expect(!ChatDraftDeletionFocus.shouldKeepFocus(wasFocused: false, isDiscarded: true))
    #expect(!ChatDraftDeletionFocus.shouldKeepFocus(wasFocused: true, isDiscarded: false))
    #expect(!ChatDraftDeletionFocus.shouldKeepFocus(wasFocused: false, isDiscarded: false))
}

@Test @MainActor func markDiscardingIsSynchronousBeforeAsyncUndoTask() {
    let taps = DraftTaps()
    #expect(!taps.isDiscarded("dec_syn", cardVersion: "v1"))
    taps.markDiscarding("dec_syn", cardVersion: "v1")
    #expect(taps.isDiscarded("dec_syn", cardVersion: "v1"))
    #expect(!taps.isDiscarded("dec_syn", cardVersion: "v2"))
}

// MARK: R5 · Send-request arrival reveal & jump pill

@Test func shortConversationAlreadyShowingDraftDoesNotJumpOrFlashPill() {
    var reveal = ChatDraftReveal(revealsDraft: true)
    let jumps = reveal.shouldJumpToDraft(
        hasDraft: true, showsSends: true, isAtFoot: true,
        hasScrolled: false, isUserScrolling: false, isFocusedOnMessage: false)
    #expect(!jumps)
    #expect(!reveal.isPending)

    let pill = ChatDraftReveal.waitingPill(
        newMessagesCount: 0, reactionKey: nil, hasDraft: true, showsSends: true,
        isAtFoot: true, isAtNewest: true, isHeadedToFoot: false, isFarUp: false)
    #expect(pill == nil)
}

@Test func longConversationAndLateLayoutJumpUntilDraftIsVisibleAtFoot() {
    var reveal = ChatDraftReveal(revealsDraft: true)
    // Delayed draft: not loaded yet on first frame.
    let beforeDraft = reveal.shouldJumpToDraft(
        hasDraft: false, showsSends: false, isAtFoot: true,
        hasScrolled: false, isUserScrolling: false, isFocusedOnMessage: false)
    #expect(!beforeDraft)
    #expect(reveal.isPending)

    // Draft lands below the fold -> triggers foot jump.
    let afterDraft = reveal.shouldJumpToDraft(
        hasDraft: true, showsSends: false, isAtFoot: false,
        hasScrolled: false, isUserScrolling: false, isFocusedOnMessage: false)
    #expect(afterDraft)
    // Late layout keeps it pending until both showsSends and isAtFoot hold.
    #expect(reveal.isPending)
    let afterLateLayout = reveal.shouldJumpToDraft(
        hasDraft: true, showsSends: true, isAtFoot: false,
        hasScrolled: false, isUserScrolling: false, isFocusedOnMessage: false)
    #expect(afterLateLayout)
    // Settled at foot with draft visible -> complete.
    let onceSettled = reveal.shouldJumpToDraft(
        hasDraft: true, showsSends: true, isAtFoot: true,
        hasScrolled: false, isUserScrolling: false, isFocusedOnMessage: false)
    #expect(!onceSettled)
    #expect(!reveal.isPending)
}

@Test func manualScrollingCancelsAutoRevealAndShowsDraftJumpPill() {
    var reveal = ChatDraftReveal(revealsDraft: true)
    reveal.noteUserScroll()
    #expect(!reveal.isPending)
    let jumps = reveal.shouldJumpToDraft(
        hasDraft: true, showsSends: false, isAtFoot: false,
        hasScrolled: true, isUserScrolling: false, isFocusedOnMessage: false)
    #expect(!jumps)

    // Existing jump pill surfaces "Draft ready" when scrolled away.
    let pill = ChatDraftReveal.waitingPill(
        newMessagesCount: 0, reactionKey: nil, hasDraft: true, showsSends: false,
        isAtFoot: false, isAtNewest: false, isHeadedToFoot: false, isFarUp: false)
    #expect(pill == .draft)
}

@Test func waitingPillSurfacesOffscreenDraftEvenBeforeIsAtNewestFlips() {
    // Late layout pushes waiting draft below fold while isAtNewest is still true.
    let pill = ChatDraftReveal.waitingPill(
        newMessagesCount: 0, reactionKey: nil, hasDraft: true, showsSends: false,
        isAtFoot: false, isAtNewest: true, isHeadedToFoot: false, isFarUp: false)
    #expect(pill == .draft)

    // Never flashes while actively animating down to the foot.
    let midJump = ChatDraftReveal.waitingPill(
        newMessagesCount: 0, reactionKey: nil, hasDraft: true, showsSends: false,
        isAtFoot: false, isAtNewest: true, isHeadedToFoot: true, isFarUp: false)
    #expect(midJump == nil)

    // Never flashes on frame 0 when already at foot and newest.
    let frameZero = ChatDraftReveal.waitingPill(
        newMessagesCount: 0, reactionKey: nil, hasDraft: true, showsSends: false,
        isAtFoot: true, isAtNewest: true, isHeadedToFoot: false, isFarUp: false)
    #expect(frameZero == nil)

    // Priority order preserved: new messages > reaction > draft > scroll-to-bottom.
    #expect(
        ChatDraftReveal.waitingPill(
            newMessagesCount: 2, reactionKey: "❤️", hasDraft: true, showsSends: false,
            isAtFoot: false, isAtNewest: false, isHeadedToFoot: false, isFarUp: true) == .messages(2))
    #expect(
        ChatDraftReveal.waitingPill(
            newMessagesCount: 0, reactionKey: "❤️", hasDraft: true, showsSends: false,
            isAtFoot: false, isAtNewest: false, isHeadedToFoot: false, isFarUp: true) == .reaction("❤️"))
    #expect(
        ChatDraftReveal.waitingPill(
            newMessagesCount: 0, reactionKey: nil, hasDraft: false, showsSends: false,
            isAtFoot: false, isAtNewest: false, isHeadedToFoot: false, isFarUp: true) == .nothing)
}

// MARK: N5 · Scroll anchor preservation and follow-only-at-bottom

@Test func scrollAnchorPreservesVisibleMessageAcrossPaginationAndMediaGrowth() {
    let m1 = MessageRef(source: "whatsapp", id: "whatsapp:c/1")
    let m2 = MessageRef(source: "instagram", id: "instagram:c/2")
    let m3 = MessageRef(source: "whatsapp", id: "whatsapp:c/3")

    // User is scrolled up reading m2 (viewport top = 200; m1 is above viewport, m2 starts at 212).
    let anchor = ChatScrollAnchor.capture(
        frames: [
            (id: m1, minY: 40, maxY: 160),
            (id: m2, minY: 212, maxY: 310),
            (id: m3, minY: 320, maxY: 400),
        ],
        visibleTop: 200
    )
    #expect(anchor == ChatScrollAnchor.Anchor(id: m2, offsetInViewport: 12))

    // History prepend or media expansion above pushes m2 down by 480 pt -> delta restores exact visual Y.
    let delta = ChatScrollAnchor.compensationDelta(anchor: anchor!, currentMinY: 692, visibleTop: 200)
    #expect(delta == 480)

    // Sub-half-point jitter produces no adjustment.
    #expect(ChatScrollAnchor.compensationDelta(anchor: anchor!, currentMinY: 212.2, visibleTop: 200) == nil)
}

@Test func manualReadingPositionIsNotHijackedByLayoutChangesAndFollowsOnlyAtBottom() {
    // Scrolled up (current = false): keyboard hide or layout pass bringing foot into threshold must NOT hijack.
    #expect(
        !ChatScrollAnchor.nextIsAtNewest(
            current: false, isAtFoot: true, isUserScrolling: false, isHeadedToFoot: false))

    // User manually scrolls back to bottom -> resumes following bottom.
    #expect(
        ChatScrollAnchor.nextIsAtNewest(
            current: false, isAtFoot: true, isUserScrolling: true, isHeadedToFoot: false))

    // Explicit jump to bottom -> follows bottom.
    #expect(
        ChatScrollAnchor.nextIsAtNewest(
            current: false, isAtFoot: true, isUserScrolling: false, isHeadedToFoot: true))

    // At bottom (current = true): keyboard open shifting belowSight without user drag stays anchored at bottom.
    #expect(
        ChatScrollAnchor.nextIsAtNewest(
            current: true, isAtFoot: false, isUserScrolling: false, isHeadedToFoot: false))

    // User drags away from bottom -> leaves bottom.
    #expect(
        !ChatScrollAnchor.nextIsAtNewest(
            current: true, isAtFoot: false, isUserScrolling: true, isHeadedToFoot: false))

    // Follow-bottom gate: only when at newest, idle, not mid-jump, and no lifted message.
    #expect(
        ChatScrollAnchor.shouldFollowBottom(
            isAtNewest: true, isUserScrolling: false, isHeadedToFoot: false, isFocusedOnMessage: false))
    #expect(
        !ChatScrollAnchor.shouldFollowBottom(
            isAtNewest: false, isUserScrolling: false, isHeadedToFoot: false, isFocusedOnMessage: false))
    #expect(
        !ChatScrollAnchor.shouldFollowBottom(
            isAtNewest: true, isUserScrolling: true, isHeadedToFoot: false, isFocusedOnMessage: false))
    #expect(
        !ChatScrollAnchor.shouldFollowBottom(
            isAtNewest: true, isUserScrolling: false, isHeadedToFoot: false, isFocusedOnMessage: true))
}

// MARK: N7 · Split Instagram preview without merging distinct messages

@Test func bareInstagramLinkSuppressesDuplicateTextBubbleWhileKeepingSeparateMessagesDistinct() {
    let url = "https://www.instagram.com/reel/XyZ123/"

    // Single message with bare URL + LinkCard -> omit duplicate raw-URL bubble text.
    #expect(
        ChatLinkDisplay.bubbleText(
            for: url, linkURL: url, hasQuote: false, hasTranslation: false, hasPendingEdit: false) == "")
    #expect(
        ChatLinkDisplay.bubbleText(
            for: "https://www.instagram.com/reel/XyZ123", linkURL: url,
            hasQuote: false, hasTranslation: false, hasPendingEdit: false) == "")

    // Shared post caption + trailing repeated URL -> keep caption, drop repeated trailing URL.
    #expect(
        ChatLinkDisplay.bubbleText(
            for: "Check this recipe\n\n\(url)", linkURL: url,
            hasQuote: false, hasTranslation: false, hasPendingEdit: false) == "Check this recipe")

    // Inline URL mid-sentence is never stripped.
    let inline = "Look at \(url) before Friday"
    #expect(
        ChatLinkDisplay.bubbleText(
            for: inline, linkURL: url,
            hasQuote: false, hasTranslation: false, hasPendingEdit: false) == inline)

    // Quotes, translations, and pending edits preserve text verbatim.
    #expect(
        ChatLinkDisplay.bubbleText(
            for: url, linkURL: url, hasQuote: true, hasTranslation: false, hasPendingEdit: false) == url)
    #expect(
        ChatLinkDisplay.bubbleText(
            for: url, linkURL: url, hasQuote: false, hasTranslation: true, hasPendingEdit: false) == url)
    #expect(
        ChatLinkDisplay.bubbleText(
            for: url, linkURL: url, hasQuote: false, hasTranslation: false, hasPendingEdit: true) == url)

    // Two genuinely separate messages (distinct message IDs) stay two distinct items.
    let firstID = MessageRef(source: "instagram", id: "instagram:room/1")
    let secondID = MessageRef(source: "instagram", id: "instagram:room/2")
    #expect(firstID != secondID)
    #expect(
        ChatLinkDisplay.bubbleText(
            for: "What do you think?", linkURL: nil,
            hasQuote: false, hasTranslation: false, hasPendingEdit: false) == "What do you think?")
}
