import Foundation
import Synchronization
import Testing
@testable import LifeThreadState
@testable import LifeWire

/// Rehomes typedWordsGoToLifeAndDoNotAnswerAnOffscreenInterview (Rule 13, #3004).
/// Concurrent task start order is not part of the wire contract; both requests must retain their own words and screen.
@MainActor @Test func typedWordsKeepTheirOwnContextWithoutDependingOnTaskStartOrder() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":4,"text":"Done.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life)
    var setup = Onboarding()
    setup.begin()
    let screen = Onboarding.screen(
        MainSessionScreen(tab: "thread"), asking: setup.next(known: []), isQuestionShown: false)
    #expect(screen.tab == "thread")
    #expect(thread.ask("settings", screen: screen) != nil)
    #expect(thread.ask("How does this work?", screen: screen) != nil)
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    let requests = life.askedRequests.withLock { $0 }
    #expect(Set(requests.compactMap(\.words)) == ["settings", "How does this work?"])
    #expect(requests.allSatisfy { $0.screen?.tab == "thread" })
    #expect(!setup.answered.contains(.setupInterview))
}
