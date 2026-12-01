import Foundation
import LifeConnector
import Testing

@Test func newestIntentOwnsTheScroll() {
    let a = UUID(), b = UUID()
    var scroll = ThreadScroll()
    scroll.go(.follow(a))
    #expect(
        scroll.move(latest: a, frame: ThreadScroll.Frame(top: 100, height: 20), viewport: 600)?.destination
            == .bottom)
    #expect(
        scroll.move(latest: a, frame: ThreadScroll.Frame(top: 100, height: 800), viewport: 600)?.destination
            == .offset(100))
    scroll.go(.focus("card/b"))
    let focus = scroll.move(latest: a, frame: ThreadScroll.Frame(top: 100, height: 800), viewport: 600)
    #expect(focus?.destination == .offset(100))
    scroll.paused = true
    #expect(scroll.move(latest: a, frame: ThreadScroll.Frame(top: 100, height: 800), viewport: 600) == nil)
    scroll.go(.focus("card/b"))
    #expect(scroll.move(latest: a, frame: ThreadScroll.Frame(top: 100, height: 800), viewport: 600) != focus)
    scroll.go(.pendingFocus)
    let pending = scroll.request
    scroll.go(.follow(b))
    scroll.resolve("card/b", request: pending)
    #expect(scroll.move(latest: b, frame: nil, viewport: 600)?.destination == .bottom)
    #expect(scroll.answerID(latest: a) == b)
}

@Test func anAskFromHiddenHistoryOrAVoiceGroupGetsItsOwnFocus() {
    var scroll = ThreadScroll()
    scroll.go(.focus("voice/grouped"))
    #expect(scroll.move(latest: nil, frame: nil, viewport: 600) == nil)
    let frame = ThreadScroll.Frame(top: 900, height: 300)
    #expect(scroll.move(latest: nil, frame: frame, viewport: 600)?.destination == .offset(900))
}

@Test func setupAppendsAfterHandScrollWithoutTakingFocus() {
    var scroll = ThreadScroll()
    let before = scroll.move(latest: nil, frame: nil, viewport: 600)
    #expect(before?.destination == .bottom)
    scroll.paused = true
    // Setup adds its turn to the thread's content, not a new navigation intent.
    #expect(scroll.move(latest: nil, frame: nil, viewport: 600) == nil)
    scroll.go(.focus("card/new"))
    let frame = ThreadScroll.Frame(top: 800, height: 100)
    #expect(scroll.move(latest: nil, frame: frame, viewport: 600)?.destination == .offset(800))
}

@Test func missedNotificationResumesFollowingWithoutJumping() {
    var scroll = ThreadScroll()
    scroll.go(.pendingFocus)
    let pending = scroll.request
    #expect(scroll.move(latest: nil, frame: nil, viewport: 600) == nil)
    scroll.resolve(nil, request: pending)
    let resumed = scroll.move(latest: nil, frame: nil, viewport: 600)
    #expect(resumed?.destination == .bottom)
    #expect(scroll.destination(of: resumed, after: nil) == nil)
    let latest = UUID()
    let next = scroll.move(latest: latest, frame: .init(top: 300, height: 800), viewport: 600)
    #expect(scroll.destination(of: next, after: resumed) == .offset(300))
}

@MainActor @Test func repeatingFocusKeepsTheExistingEditableRow() {
    let rows = ThreadRowSlots()
    let original = UUID(), duplicate = UUID()
    rows.register("card/a", id: original)
    var scroll = ThreadScroll()
    scroll.go(.focus("card/a"))
    rows.register("card/a", id: duplicate)
    let request = scroll.request
    scroll.go(.focus("card/a"))
    #expect(scroll.request != request)
    #expect(rows.owner("card/a") == original)
    rows.unregister("card/a", id: duplicate)
    scroll.go(.follow(nil))
    #expect(rows.owner("card/a") == original)
    rows.unregister("card/a", id: original)
    #expect(rows.owner("card/a") == nil)
}

@MainActor @Test func closingOrLeavingAnOpenedRowRestoresTheOtherVisibleRow() {
    let rows = ThreadRowSlots()
    let a = UUID(), b = UUID()
    rows.register("card/a", id: a)
    rows.register("card/b", id: b)
    rows.visibleOpen("card/a", id: a)
    rows.visibleOpen("card/b", id: b)
    #expect(rows.opened == "card/b")
    rows.visibleOpen(nil, id: b)
    #expect(rows.opened == "card/a")
    rows.visibleOpen("card/b", id: b)
    rows.unregister("card/b", id: b)
    #expect(rows.opened == "card/a")
    rows.visibleOpen(nil, id: a)
    #expect(rows.opened == nil)
}
