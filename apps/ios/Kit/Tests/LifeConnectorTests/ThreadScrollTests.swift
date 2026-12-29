@testable import LifeThreadState
import Foundation
import Glance
import LifeWire
import Testing

@Test func scrollJumpsCarryUniqueTokensEvenForTheSameEntry() throws {
    let entryID = UUID()
    var scroll = ThreadScroll()
    #expect(scroll.jump == nil)

    scroll.go(.entry(entryID))
    let first = try #require(scroll.jump)
    #expect(first.target == .entry(entryID))

    // Repeat notification tap to the same entry UUID generates a fresh token so SwiftUI `.onChange` fires again.
    scroll.go(.entry(entryID))
    let second = try #require(scroll.jump)
    #expect(second.target == .entry(entryID))
    #expect(second.token != first.token)

    // Clearing an old token never clears a newer jump.
    scroll.clear(first.token)
    #expect(scroll.jump == second)
    scroll.clear(second.token)
    #expect(scroll.jump == nil)

    scroll.go(.bottom)
    #expect(scroll.jump?.target == .bottom)
}

@Test func answerRoomHeightRule() {
    let v = 600.0
    let p = ThreadAnswerRoom.sentEndInset
    let gap = 28.0
    let thinking = 20.0

    // 1-line bubble (48 pt), 10-line bubble (260 pt), taller-than-screen bubble (720 pt):
    // thinking line always starts at the exact same y below the visible top.
    for bubbleHeight in [48.0, 260.0, 720.0] {
        let end = 1000.0 + bubbleHeight
        let natural = end + gap + thinking
        let height = ThreadAnswerRoom.contentHeight(
            naturalHeight: natural, sentBubbleEnd: end, viewportHeight: v, sentEndInset: p)
        let visibleTop = max(0, height - v)
        #expect(end - visibleTop == p)
        #expect((end + gap) - visibleTop == p + gap)
    }

    // Answer shorter, equal, and taller than the room.
    let end = 1048.0
    let fullRoom = end + v - p
    #expect(
        ThreadAnswerRoom.contentHeight(
            naturalHeight: fullRoom - 100, sentBubbleEnd: end, viewportHeight: v, sentEndInset: p)
            == fullRoom)
    #expect(
        ThreadAnswerRoom.contentHeight(naturalHeight: fullRoom, sentBubbleEnd: end, viewportHeight: v, sentEndInset: p)
            == fullRoom)
    #expect(
        ThreadAnswerRoom.contentHeight(
            naturalHeight: fullRoom + 250, sentBubbleEnd: end, viewportHeight: v, sentEndInset: p)
            == fullRoom + 250)

    // Second snug bubble moves E down and keeps the same thinking start below it.
    let secondEnd = end + 12.0 + 48.0
    let secondHeight = ThreadAnswerRoom.contentHeight(
        naturalHeight: secondEnd + gap + thinking, sentBubbleEnd: secondEnd, viewportHeight: v, sentEndInset: p)
    #expect(secondEnd - (secondHeight - v) == p)

    // Keyboard shrinks viewport: answer fits -> bubble end stays at P; answer taller -> natural height wins.
    let vKeyboard = 300.0
    let shortNatural = end + 120.0
    let hFit = ThreadAnswerRoom.contentHeight(
        naturalHeight: shortNatural, sentBubbleEnd: end, viewportHeight: vKeyboard, sentEndInset: p)
    #expect(end - (hFit - vKeyboard) == p)
    let tallNatural = end + 400.0
    #expect(
        ThreadAnswerRoom.contentHeight(
            naturalHeight: tallNatural, sentBubbleEnd: end, viewportHeight: vKeyboard, sentEndInset: p)
            == tallNatural)

    // No owner bubble: no room.
    #expect(
        ThreadAnswerRoom.contentHeight(naturalHeight: 420, sentBubbleEnd: nil, viewportHeight: v, sentEndInset: p)
            == 420)
}

@Test func scrollStateEnforcesAcceptanceCriteria1Through7() {
    let firstTurn = UUID()
    let secondTurn = UUID()

    // #1 & #2: Starts at .bottom, anchoring size changes (keyboard open / composer expand) to bottom.
    var state = ThreadScrollState()
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges == true)

    // #3: Drag starting from .bottom and settling scrolled up switches to .reading (top-anchored on keyboard focus).
    state.beginUserDrag()
    #expect(state.mode == .bottom)  // still at bottom when finger first touched down
    state.applyGeometry(isAtBottom: false)
    state.settleScrollIdle()
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)

    // #8: A fling that leaves the bottom reads at once, not only when it ends; growth alone never leaves the bottom.
    var flung = ThreadScrollState()
    flung.applyGeometry(isAtBottom: false)
    #expect(flung.mode == .bottom)
    flung.beginUserDrag()
    flung.applyGeometry(isAtBottom: false, isHisScroll: true)
    #expect(flung.mode == .reading)

    // #4: Returning to bottom via scroll or ↓ tap restores .bottom anchoring.
    state.applyJump(.bottom)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges == true)

    // #5 & #6: Sending a message holds position (.reading) so streaming & rich visual growth never auto-follow.
    state.applyJump(.sent(firstTurn))
    #expect(state.mode == .reading)
    #expect(state.hasUserScrolled == false)
    #expect(state.anchorsBottomOnSizeChanges == false)

    // Short answer still streaming inside the room: scrolling up and back never re-enables auto-follow.
    state.beginUserDrag()
    state.applyGeometry(isAtBottom: false, isHisScroll: true, holdsAnswerRoom: true)
    state.settleScrollIdle()
    state.applyGeometry(isAtBottom: true, isHisScroll: false, holdsAnswerRoom: true)
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)
    state.applyJump(.bottom, holdsAnswerRoom: true)
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)

    // Long streaming answer grows past viewport: stays .reading (no auto-follow).
    state.applyGeometry(isAtBottom: false, holdsAnswerRoom: false)
    state.settleScrollIdle()
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)

    // #7: Once the answer is taller than the screen (no room left), going to the real bottom follows again.
    state.applyGeometry(isAtBottom: true, holdsAnswerRoom: false)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges == true)

    // Offline ask drops to .waiting and is answered later: stays .reading, never followed.
    var afterSend = ThreadScrollState()
    afterSend.applyJump(.sent(firstTurn))
    afterSend.applyGeometry(isAtBottom: true, holdsAnswerRoom: false)
    #expect(afterSend.mode == .reading)
    #expect(afterSend.anchorsBottomOnSizeChanges == false)

    // Inline question reply holds position without scrolling.
    state.applyJump(.hold)
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)

    // Sending a second message holds again.
    state.applyJump(.sent(secondTurn))
    #expect(state.mode == .reading)
    #expect(state.hasUserScrolled == false)

    // Jumping to a historical entry enters .reading (top-anchored).
    state.applyJump(.entry(firstTurn))
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)
}

@Test func pillOverlapDetectsOpenCardAnswersInBottomStrip() {
    // Viewport [100, 800] (height 700), bottom pill strip [688, 800].
    #expect(ThreadPillOverlap.overlaps(bandMinY: 660, bandMaxY: 740, viewportTop: 100, viewportHeight: 700) == true)
    // Scrolled clear above the strip (maxY <= 688).
    #expect(ThreadPillOverlap.overlaps(bandMinY: 500, bandMaxY: 620, viewportTop: 100, viewportHeight: 700) == false)
    // Below the visible viewport (minY >= 800).
    #expect(ThreadPillOverlap.overlaps(bandMinY: 820, bandMaxY: 920, viewportTop: 100, viewportHeight: 700) == false)
    // Degenerate viewport or band never hides pills.
    #expect(ThreadPillOverlap.overlaps(bandMinY: 660, bandMaxY: 740, viewportTop: 100, viewportHeight: 0) == false)
    #expect(ThreadPillOverlap.overlaps(bandMinY: 700, bandMaxY: 700, viewportTop: 100, viewportHeight: 700) == false)
}

@Test func callCardInChatShortensToOneLineAndDropsExtraContext() throws {
    let json = """
        {
          "kind": "ask",
          "ref": "dec_call_1",
          "at": "2026-12-28T10:00:00Z",
          "state": "needs_you",
          "isOpen": true,
          "requestForOwner": {
            "ref": "dec_call_1",
            "cardVersion": "v1",
            "isWaitingOnOwner": true,
            "group": "agent question",
            "title": "Call the bike shop",
            "question": "Ask whether the rear wheel is trued.\\n\\nAlso ask about the brake pads and pickup time.",
            "asker": "agent",
            "context": "Long extra context paragraph 1.\\n\\nLong extra context paragraph 2.",
            "clips": [],
            "likelyPeople": [],
            "links": [],
            "needs": [{ "kind": "call", "line": "Call Harbor Bikes", "name": "Harbor Bikes", "phone": "+33 1 23 45 67 89" }],
            "options": [
              { "id": "called", "label": "I called" },
              { "id": "no_answer", "label": "No answer" }
            ]
          }
        }
        """
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    let item = try decoder.decode(RequestThreadItem.self, from: Data(json.utf8))
    let presentation = ThreadRequestPresentation.evaluate(
        ask: item, latestRef: "dec_call_1", isWithdrawn: false, isQueued: false, isDiscarded: false)
    guard case .inlineAction(let info) = presentation else {
        Issue.record("expected inlineAction for call card, got \(presentation)")
        return
    }
    #expect(info.kind == ThreadRequestPresentation.InlineAction.Kind.call)
    #expect(info.context == nil)
    #expect(info.question?.contains("\n") == false)
    #expect(info.needsExpansionBeforeApproval == false)
}

/// Dedicated scroll-to-bottom taps always issue a fresh `.bottom` token: never blocked by a stale pending `.bottom`
/// jump, interrupted jumps, active sends, late arrivals, or repeated taps, while stale yielded tasks cannot clear or
/// stomp newer jumps or user drags.
@MainActor @Test func scrollToBottomAlwaysIssuesFreshTokensAndHandlesInterruptions() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil)
    var state = ThreadScrollState()

    // Scrolled up in reading mode (including after late arrivals): first tap queues `.bottom`.
    thread.isAtBottom = false
    thread.keepsBottomOnGrowth = false
    state.beginUserDrag()
    state.applyGeometry(isAtBottom: false, isHisScroll: true)
    #expect(state.mode == .reading)

    thread.scroll.go(.bottom)
    let firstJump = try #require(thread.scroll.jump)
    #expect(firstJump.target == .bottom)

    // Repeated tap while previous `.bottom` jump is still pending (stale/unconsumed): issues a fresh token so SwiftUI
    // `.onChange` fires again, and the superseded token cannot clear the newer jump.
    thread.scroll.go(.bottom)
    let secondJump = try #require(thread.scroll.jump)
    #expect(secondJump.target == .bottom)
    #expect(secondJump.token != firstJump.token)
    thread.scroll.clear(firstJump.token)
    #expect(thread.scroll.jump == secondJump)

    // User interrupts the jump with a drag before the yielded scroll task fires: clears pending jump and stays reading.
    let movesBeforeDrag = thread.scroll.moves
    thread.scroll.dragged()
    #expect(thread.scroll.jump == nil)
    #expect(thread.scroll.moves == movesBeforeDrag + 1)
    state.beginUserDrag()
    state.applyGeometry(isAtBottom: false, isHisScroll: true)
    #expect(state.mode == .reading)

    // Subsequent tap after interruption works immediately.
    thread.scroll.go(.bottom)
    let thirdJump = try #require(thread.scroll.jump)
    #expect(thirdJump.target == .bottom)
    state.applyJump(thirdJump.target)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges)
    thread.scroll.clear(thirdJump.token)
    #expect(thread.scroll.jump == nil)

    // Active send whose answer exceeded the screen: tapping scroll-to-bottom switches to .bottom.
    state.applyJump(.sent(UUID()))
    #expect(state.mode == .reading)
    #expect(!state.anchorsBottomOnSizeChanges)
    thread.scroll.go(.bottom)
    let followJump = try #require(thread.scroll.jump)
    #expect(followJump.target == .bottom)
    state.applyJump(followJump.target, holdsAnswerRoom: false)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges)
    thread.scroll.clear(followJump.token)
    #expect(thread.scroll.jump == nil)
}

@Test func scrollBottomOffsetAccountsForInsetsAndShortContent() {
    // Tall thread scrolled up above composer + compact tabs bottom inset.
    #expect(
        ThreadScrollBottom.offsetY(contentHeight: 2400, boundsHeight: 844, topInset: 98, bottomInset: 132)
            == 1688
    )
    // Keyboard raised: larger bottom inset shifts target offset further down so newest turn stays above composer.
    #expect(
        ThreadScrollBottom.offsetY(contentHeight: 2400, boundsHeight: 844, topInset: 98, bottomInset: 420)
            == 1976
    )
    // Short thread fitting inside the viewport clamps to the top inset rather than scrolling past top.
    #expect(
        ThreadScrollBottom.offsetY(contentHeight: 200, boundsHeight: 844, topInset: 98, bottomInset: 132)
            == -98
    )
}

@Test func bottomJumpDuringDecelerationDoesNotRevertToReadingWhenNotPlacedByUser() {
    var state = ThreadScrollState()
    state.beginUserDrag()
    state.applyGeometry(isAtBottom: false, isHisScroll: true)
    #expect(state.mode == .reading)

    // User taps explicit ↓ while still decelerating: `isPlacedByHim` becomes false, so leftover deceleration ticks
    // report `isHisScroll: false` and cannot revert `.bottom` back to `.reading`.
    state.applyJump(.bottom)
    #expect(state.mode == .bottom)
    state.applyGeometry(isAtBottom: false, isHisScroll: false)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges)
}
