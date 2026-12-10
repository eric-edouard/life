import Foundation
import Testing

@testable import ServerAPI

// Regression case `host-down-notified`: the Mac went silent and nothing told him, nor when it came back.

private let start = Date(timeIntervalSince1970: 1_800_000_000)
private func at(_ seconds: TimeInterval) -> Date { start.addingTimeInterval(seconds) }
private let timeout = URLError(.timedOut)
private func reply(_ status: Int, _ code: String? = nil) -> ServerClient.ClientError {
    .server(status: status, code: code, message: "")
}

/// Hears each outcome in turn, telling (posting) every change it returns, as the notifier does.
private func told(_ outcomes: [(error: (any Error)?, seconds: TimeInterval)], hasPath: Bool = true) -> [MacReach.Change]
{
    var reach = MacReach()
    return outcomes.compactMap { outcome in
        let change = reach.heard(outcome.error, hasPath: hasPath, at: at(outcome.seconds))
        if let change { reach.told(change) }
        return change
    }
}

@Test func silentForTwoMinutesTellsDownOnceThenBackOnce() {
    #expect(
        told([
            (timeout, 0), (URLError(.cannotConnectToHost), 119), (timeout, 120), (timeout, 600), (nil, 601), (nil, 602),
        ])
            == [.down, .back])
}

@Test func anyAnswerOfTheMacBreaksTheSilence() {
    // A success, or the Mac's own refusal or error (it carries its code), is the Mac answering.
    for answer: (any Error)? in [nil, reply(401, "unauthorized"), reply(503, "audio_store_unavailable")] {
        #expect(told([(timeout, 0), (answer, 90), (timeout, 121)]).isEmpty)
    }
}

@Test func thePhoneOfflineBreaksTheSilenceAndNeverCounts() {
    #expect(told([(timeout, 0), (URLError(.notConnectedToInternet), 60), (timeout, 121)]).isEmpty)
    #expect(told([(timeout, 0), (timeout, 300)], hasPath: false).isEmpty)
}

@Test func aTunnelSayingTheMacIsGoneCountsAndACancelSaysNothing() {
    #expect(told([(reply(530), 0), (CancellationError(), 60), (reply(502), 120)]) == [.down])
    #expect(told([(reply(404), 0), (reply(404), 300)]).isEmpty)
}

@Test func aDownNotPostedIsAskedAgainAndALateOutcomeChangesNothing() {
    var reach = MacReach()
    _ = reach.heard(timeout, hasPath: true, at: at(0))
    #expect(reach.heard(timeout, hasPath: true, at: at(120)) == .down)
    // Not posted (no permission, the app ended first): the next silence asks again.
    #expect(reach.heard(timeout, hasPath: true, at: at(130)) == .down)
    reach.told(.down)
    #expect(reach.heard(nil, hasPath: true, at: at(100)) == nil)
    #expect(reach.heard(nil, hasPath: true, at: at(140)) == .back)
}

@Test func itSurvivesARelaunch() throws {
    var reach = MacReach()
    _ = reach.heard(timeout, hasPath: true, at: at(0))
    var relaunched = try JSONDecoder().decode(MacReach.self, from: JSONEncoder().encode(reach))
    #expect(relaunched.heard(timeout, hasPath: true, at: at(120)) == .down)
}
