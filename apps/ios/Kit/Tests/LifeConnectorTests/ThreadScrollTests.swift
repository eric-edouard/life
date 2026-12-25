@testable import LifeThreadState
import Foundation
import Glance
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

@Test func scrollStateEnforcesAcceptanceCriteria1Through7() {
    let firstTurn = UUID()
    let secondTurn = UUID()

    // #1 & #2: Starts at .bottom, anchoring size changes (keyboard open / composer expand) to bottom.
    var state = ThreadScrollState()
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges == true)
    #expect(state.pinnedTurnID(lastTurnID: firstTurn) == nil)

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

    // #5 & #6: Sending a message pins the new bubble to the top; streaming & rich visual growth never break the pin
    // (whether short and geometrically touching bottom, or tall and growing below the fold).
    state.applyJump(.pin(firstTurn))
    #expect(state.mode == .pinned(firstTurn))
    #expect(state.hasUserScrolled == false)
    #expect(state.anchorsBottomOnSizeChanges == false)
    #expect(state.pinnedTurnID(lastTurnID: firstTurn) == firstTurn)

    // Short answer touches bottom: geometry reports fact only, never breaks .pinned.
    state.applyGeometry(isAtBottom: true)
    #expect(state.mode == .pinned(firstTurn))
    #expect(state.anchorsBottomOnSizeChanges == false)

    // Long streaming answer or rich visual grows past viewport: stays .pinned and top-anchored (no auto-follow).
    state.applyGeometry(isAtBottom: false)
    state.settleScrollIdle()
    #expect(state.mode == .pinned(firstTurn))
    #expect(state.anchorsBottomOnSizeChanges == false)

    // #7: Sending a second message replaces the pin cleanly with the new turn.
    state.applyJump(.pin(secondTurn))
    #expect(state.mode == .pinned(secondTurn))
    #expect(state.pinnedTurnID(lastTurnID: firstTurn) == nil)
    #expect(state.pinnedTurnID(lastTurnID: secondTurn) == secondTurn)

    // #7: Life's first message comes in under the pinned turn, which keeps its room until the jump takes it.
    #expect(state.pinnedTurnID(lastTurnID: firstTurn, jump: .firstMessage) == secondTurn)
    var spokenTo = state
    spokenTo.applyJump(.firstMessage)
    #expect(spokenTo.mode == .bottom)

    // #7: User drags away while pinned — does not collapse minHeight during active drag, releases to .reading on idle.
    state.beginUserDrag()
    #expect(state.mode == .pinned(secondTurn))
    state.applyGeometry(isAtBottom: false)
    state.settleScrollIdle()
    #expect(state.mode == .reading)
    #expect(state.pinnedTurnID(lastTurnID: secondTurn) == nil)
    #expect(state.anchorsBottomOnSizeChanges == false)

    // Reaching bottom again from .reading automatically re-engages .bottom.
    state.applyGeometry(isAtBottom: true)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges == true)

    // Jumping to a historical entry enters .reading (top-anchored).
    state.applyJump(.entry(firstTurn))
    #expect(state.mode == .reading)
    #expect(state.anchorsBottomOnSizeChanges == false)
}

/// #6 and #7: what he adds to a sent "Hey Life" request is no turn until it goes. It shows in the composer alone, so the
/// request keeps its place at the top.
@MainActor @Test func hisNewWordsToLifeNeverReleaseThePin() throws {
    let start = Date(timeIntervalSinceReferenceDate: 787_924_900)
    var time = start.addingTimeInterval(3)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { time })
    let calendar = Calendar(identifier: .gregorian)
    thread.noteSpokenWake(start: start, end: start.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    thread.heardWords("Hey Life, add test oat milk", start: start, end: time, ask: ask)
    thread.speechEnded(wakeStart: start, at: time)
    let sent = try #require(thread.sendHeyLifeWords("Hey Life, add test oat milk", ask: ask, speechEnd: time))
    var state = ThreadScrollState()
    state.applyJump(try #require(thread.scroll.jump?.target))
    #expect(state.pinnedTurnID(in: thread.timeline(calendar: calendar)) == sent)

    time = start.addingTimeInterval(6)
    thread.heardLevel(0.8, at: time)
    thread.heardWords("and test bread", start: start.addingTimeInterval(5), end: time, ask: ask)
    let speaking = thread.timeline(calendar: calendar)
    #expect(speaking.lines.last == .spokenWake(ask))
    #expect(state.pinnedTurnID(in: speaking) == sent)

    // Sent, they are a turn of their own: the new bubble takes the pin.
    thread.speechEnded(wakeStart: start, at: time)
    let added = try #require(thread.sendHeyLifeWords("and test bread", ask: ask, speechEnd: time))
    #expect(state.pinnedTurnID(in: thread.timeline(calendar: calendar)) == nil)
    state.applyJump(try #require(thread.scroll.jump?.target))
    #expect(state.pinnedTurnID(in: thread.timeline(calendar: calendar)) == added)
}

/// Dedicated scroll-to-bottom taps always issue a fresh `.bottom` token: never blocked by a stale pending `.bottom`
/// jump, interrupted jumps, pinned turns, late arrivals, or repeated taps, while stale yielded tasks cannot clear or
/// stomp newer jumps or user drags.
@MainActor @Test func scrollToBottomAlwaysIssuesFreshTokensAndHandlesInterruptionsAndPinnedTurns() throws {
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

    // Pinned turn (short or tall): tapping scroll-to-bottom issues a fresh `.bottom` jump and releases the pin.
    let pinnedID = UUID()
    state.applyJump(.pin(pinnedID))
    #expect(state.mode == .pinned(pinnedID))
    #expect(!state.anchorsBottomOnSizeChanges)
    thread.scroll.go(.bottom)
    let unpinJump = try #require(thread.scroll.jump)
    #expect(unpinJump.target == .bottom)
    state.applyJump(unpinJump.target)
    #expect(state.mode == .bottom)
    #expect(state.anchorsBottomOnSizeChanges)
    thread.scroll.clear(unpinJump.token)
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
