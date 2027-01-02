import Foundation
import LifeThreadState
import LifeWire
import Testing
import Wire

@MainActor private func failedAsk(
    _ action: String = "sign_in_on_computer", more: String = "", words: String = "What is left?"
) throws -> ThreadEntry {
    let json =
        #"{"id":5,"at":"2026-01-01T10:00:00Z","words":"\#(words)","error":"Sign in, then ask again.","failureAction":"\#(action)"\#(more),"handed":[],"refs":[],"reactions":[]}"#
    let thread = LifeThread(api: FakeLife())
    thread.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))])
    return try #require(thread.entries.first)
}

@MainActor @Test func onlyARefusedSignInWithNoAccountInSignsInHere() throws {
    let (refused, unavailable) = (try failedAsk(), try failedAsk("open_ai_accounts"))
    for isLatest in [true, false] {
        for wasMissing in [true, false] {
            func step(_ ask: ThreadEntry, _ status: MacStep.Status?) -> FailedAskAccountStep {
                .init(ask, status: status, wasMissing: wasMissing, isLatest: isLatest)
            }
            #expect(step(refused, .needed) == .signInHere)
            for other in [MacStep.Status.broken, .waiting, .unknown, nil] {
                #expect(step(refused, other) == .atComputer)
            }
            // An outage or a safety check that can't run, even with the step needed: signing in here fixes neither.
            for any in [MacStep.Status.needed, .broken, .waiting, .done, .unknown, nil] {
                #expect(step(unavailable, any) == .atComputer)
            }
        }
    }
}

@MainActor @Test func aRepairedAskAlwaysKeepsAWorkingButton() throws {
    func step(_ ask: ThreadEntry, wasMissing: Bool = true, isLatest: Bool = true) -> FailedAskAccountStep {
        .init(ask, status: .done, wasMissing: wasMissing, isLatest: isLatest)
    }
    let spoken = #","spoken":{"opening":"Hey Life"}"#
    let press = #","pressId":"press-1""#
    let ways: [(String, FailedAskAccountStep)] = [("", .askAgain), (spoken, .edit), (press, .edit)]
    for (more, again) in ways {
        let ask = try failedAsk(more: more)
        #expect(step(ask) == again)
        #expect(step(ask, isLatest: false) == .atComputer)
        #expect(step(ask, wasMissing: false) == .atComputer)
    }
    #expect(step(try failedAsk(more: press, words: "")) == .atComputer)
    #expect(step(try failedAsk(more: spoken, words: "")) == .atComputer)
    #expect(step(try failedAsk(more: #","isBlocked":true"#)) == .atComputer)
}

@Test func onlyTheComputersStepKeepsItsDirections() {
    #expect(FailedAskAccountStep.atComputer.words == nil)
    for step in [FailedAskAccountStep.signInHere, .askAgain, .edit] { #expect(step.words != nil) }
}
