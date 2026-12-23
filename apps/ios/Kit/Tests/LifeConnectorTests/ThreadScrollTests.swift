@testable import LifeThreadState
import Foundation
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
