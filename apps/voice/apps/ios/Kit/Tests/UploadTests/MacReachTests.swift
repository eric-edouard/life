import Foundation
import Testing

@testable import ServerAPI

// Regression case `host-down-notified`: the Mac went silent and nothing told him, nor when it came back.

private let start = Date(timeIntervalSince1970: 1_800_000_000)
private func at(_ seconds: TimeInterval) -> Date { start.addingTimeInterval(seconds) }

@Test func silentForTwoMinutesTellsDownOnceThenBackOnce() {
    var reach = MacReach()
    #expect(reach.failed(URLError(.timedOut), hasPath: true, at: at(0)) == nil)
    #expect(reach.failed(URLError(.cannotConnectToHost), hasPath: true, at: at(119)) == nil)
    #expect(reach.failed(URLError(.timedOut), hasPath: true, at: at(120)) == .down)
    #expect(reach.failed(URLError(.timedOut), hasPath: true, at: at(600)) == nil)
    #expect(reach.answered() == .back)
    #expect(reach.answered() == nil)
}

@Test func anAnswerWithinTwoMinutesTellsNothing() {
    var reach = MacReach()
    _ = reach.failed(URLError(.timedOut), hasPath: true, at: at(0))
    #expect(reach.answered() == nil)
    #expect(reach.failed(URLError(.timedOut), hasPath: true, at: at(130)) == nil)
}

@Test func onlyTheMacsSilenceCounts() {
    var reach = MacReach()
    let notSilence: [any Error] = [
        URLError(.notConnectedToInternet), URLError(.cancelled), CancellationError(),
        ServerClient.ClientError.server(status: 500, code: nil, message: "boom"),
        ServerClient.ClientError.server(status: 401, code: nil, message: "no"),
    ]
    for (i, error) in notSilence.enumerated() {
        #expect(reach.failed(error, hasPath: true, at: at(Double(i) * 200)) == nil)
    }
    // No network on the phone: its own fault, never the Mac's.
    _ = reach.failed(URLError(.timedOut), hasPath: false, at: at(0))
    #expect(reach.failed(URLError(.timedOut), hasPath: false, at: at(300)) == nil)
    // The tunnel saying the Mac is gone counts.
    _ = reach.failed(ServerClient.ClientError.server(status: 503, code: nil, message: ""), hasPath: true, at: at(0))
    #expect(reach.failed(URLError(.timedOut), hasPath: true, at: at(200)) == .down)
}
