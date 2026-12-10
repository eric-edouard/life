@testable import LifeMessaging
@testable import LifeNavigation
@testable import LifeWire
import Foundation
import Synchronization
import Testing

// Case `draft-ready-opens-chat` (the Kit half): the landing resolver ends, always. Made-up chat: Mai's.

@MainActor private final class FakeReach {
    var why: String?
}

@MainActor private func landing(_ read: Held<String?>, _ clock: FakeClock, _ reach: FakeReach) -> DraftLanding<String> {
    DraftLanding(read: { try await read.wait() }, whyOutOfReach: { reach.why }, sleep: clock.sleep)
}

@MainActor @Test func anAnswerLandsAndNilIsGone() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    let found = landing(read, clock, reach)
    await settle()
    guard case .resolving = found.state else { Issue.record("not resolving first"); return }
    read.give(.success("chat:whatsapp|mai"))
    await settle()
    guard case .landed("chat:whatsapp|mai") = found.state else {
        Issue.record("\(String(describing: found.state))"); return
    }
    #expect(clock.slept.withLock { $0 } == [.seconds(15)])

    let gone = landing(read, clock, reach)
    await settle()
    read.give(.success(nil))
    await settle()
    guard case .gone = gone.state else { Issue.record("\(String(describing: gone.state))"); return }
    #expect(DraftReadyNotification.handled == "That draft was already handled")
}

@MainActor @Test func outOfReachShowsTheNoticeAndReadsAgainOnceOnReach() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    reach.why = "Your Mac isn't answering"
    let resolver = landing(read, clock, reach)
    await settle()
    guard case .outOfReach(why: "Your Mac isn't answering") = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
    #expect(read.calls == 0)
    resolver.noteReach()  // still out of reach: nothing
    #expect(read.calls == 0)
    reach.why = nil
    resolver.noteReach()
    await settle()
    #expect(read.calls == 1)
    read.give(.success("chat:whatsapp|mai"))
    await settle()
    guard case .landed = resolver.state else { Issue.record("\(String(describing: resolver.state))"); return }
}

@MainActor @Test func aReadThatFindsLifeOutOfReachWaitsThenEndsIfReachGoesAgain() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    let resolver = landing(read, clock, reach)
    await settle()
    reach.why = "You're offline"
    read.give(.failure(MCPError.offline))
    await settle()
    guard case .outOfReach(why: "You're offline") = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
    reach.why = nil
    resolver.noteReach()
    await settle()
    reach.why = "You're offline"
    read.give(.failure(MCPError.offline))
    await settle()
    guard case .ended("Couldn’t open that draft: You're offline") = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
    resolver.noteReach()
    #expect(read.calls == 2)
}

@MainActor @Test func anUnreachableReadIsOutOfReachEvenBeforeTheSeamKnows() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    let resolver = landing(read, clock, reach)
    await settle()
    read.give(.failure(MCPError.unreachable))  // earlier reads were good: the seam still says nil, and never changes
    await settle()
    guard case .outOfReach(why: MCPError.unreachable.reason) = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
    #expect(read.calls == 1)
    clock.advance()  // no change of the seam comes: 15 s on, it reads again
    await settle()
    #expect(read.calls == 2)
    read.give(.success("chat:whatsapp|mai"))
    await settle()
    guard case .landed = resolver.state else { Issue.record("\(String(describing: resolver.state))"); return }
}

@MainActor @Test func noAnswerIn15SecondsWhileOutOfReachShowsTheNotice() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    let resolver = landing(read, clock, reach)
    await settle()
    reach.why = "Your Mac isn't answering"
    clock.advance()
    await settle()
    guard case .outOfReach(why: "Your Mac isn't answering") = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
}

@MainActor @Test func aFailedReadInReachEndsWithItsReason() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    let resolver = landing(read, clock, reach)
    await settle()
    read.give(.failure(MCPError.refused("No such card")))
    await settle()
    guard case .ended("Couldn’t open that draft: No such card") = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
}

@MainActor @Test func fifteenSecondsWithNoAnswerEnds() async {
    let (read, clock, reach) = (Held<String?>(), FakeClock(), FakeReach())
    let resolver = landing(read, clock, reach)
    await settle()
    clock.advance()
    await settle()
    guard case .ended("Couldn’t open that draft: Life did not answer in time.") = resolver.state else {
        Issue.record("\(String(describing: resolver.state))"); return
    }
    #expect(read.waiting == 0)  // the read was let go
}

@MainActor @Test func aCardOutOfReachWaitsForReachThenOpensItsChat() async {
    let (read, clock, reach) = (Held<NotifiedDraft?>(), FakeClock(), FakeReach())
    let mai = NotifiedDraft.chat(.chat(ChatRef(source: "whatsapp", key: "mai")), name: "Mai", composer: nil)
    let resolver = DraftLanding(read: { try await read.wait() }, whyOutOfReach: { reach.why }, sleep: clock.sleep)
    await settle()
    reach.why = "Your Mac isn't answering"
    read.give(.failure(MCPError.unreachable))
    await settle()
    #expect(resolver.end(isCard: true) == nil)  // never the card page while out of reach
    reach.why = nil
    resolver.noteReach()
    await settle()
    read.give(.success(mai))
    await settle()
    #expect(resolver.end(isCard: true) == .to(mai))

    let gone = DraftLanding(read: { try await read.wait() }, whyOutOfReach: { reach.why }, sleep: clock.sleep)
    await settle()
    read.give(.success(nil))
    await settle()
    #expect(
        gone.end(isCard: true) == .to(.card) && gone.end(isCard: false) == .list(line: DraftReadyNotification.handled))
}
