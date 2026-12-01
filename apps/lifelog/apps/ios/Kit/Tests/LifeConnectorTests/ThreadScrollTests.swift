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
    scroll.go(.focus(nil))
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
