import Foundation
@testable import FieldDictation
import ServerAPI
import Synchronization
import Testing

/// A failure that passes by itself: Life tries the same recording again while its line shows, and says how it went.
@MainActor
@Suite
internal struct DictationKeepsTryingTests {
    private static let audio: Data = pcm([(2, -20)])
    private typealias Answer = @Sendable () throws -> Dictation.Written

    @MainActor
    private final class Rig {
        internal var settled: [Dictation.Settled] = []
        internal let asked: Mutex<Int> = .init(0)
        internal private(set) var dictation: Dictation

        internal init(_ answers: [Answer]) {
            let asked = asked
            dictation = Dictation(
                begin: { _ in DictationRun(level: { 0.1 }) { DictationKeepsTryingTests.audio } },
                words: { _ in
                    let turn = asked.withLock { count in
                        count += 1
                        return count - 1
                    }
                    return try answers[min(turn, answers.count - 1)]()
                },
                refused: { false })
            dictation.waitForRetry = { _ in try await Task.sleep(for: .milliseconds(5)) }
            dictation.settled = { [weak self] in self?.settled.append($0) }
        }

        internal func say(sending: Bool = false) async throws {
            dictation.tap()
            try await until { self.dictation.phase == .listening }
            if sending { dictation.send() } else { dictation.tap() }
        }
    }

    private static let away: Answer = { throw AppleThenHost.HostFailure(URLError(.cannotConnectToHost)) }
    private static let said: Answer = { .init(text: "Bonjour", isFromHost: true) }

    @Test
    internal func theWordsLandByThemselvesAndNeverSend() async throws {
        let rig: Rig = .init([Self.away, Self.away, Self.said])
        try await rig.say(sending: true)
        try await until { rig.dictation.landed != nil }
        #expect(rig.dictation.landed?.words == "Bonjour" && rig.dictation.landed?.sends == false)
        #expect(rig.dictation.problem == nil && rig.asked.withLock { $0 } == 3)
        #expect(rig.settled == [.failed, .recoveredByItself])
    }

    @Test
    internal func discardEndsTheTries() async throws {
        let rig: Rig = .init([Self.away])
        try await rig.say()
        try await until { rig.dictation.problem == .notReached(Self.audio) }
        rig.dictation.cancel()
        let asked = rig.asked.withLock { $0 }
        try await Task.sleep(for: .milliseconds(40))
        #expect(rig.asked.withLock { $0 } == asked && rig.dictation.problem == nil)
    }

    @Test
    internal func aRefusalWaitsForHim() async throws {
        let refused: Answer = {
            throw AppleThenHost.HostFailure(
                ServerClient.ClientError.server(status: 502, code: "transcription_failed", message: "no"))
        }
        let rig: Rig = .init([refused, refused, Self.said])
        try await rig.say()
        try await until { rig.dictation.problem != nil }
        try await Task.sleep(for: .milliseconds(40))
        #expect(rig.asked.withLock { $0 } == 1 && rig.dictation.problem?.hasSavedAudio == true)
        for _ in 0..<2 {
            rig.dictation.fix {}
            try await until { rig.dictation.phase == .rest }
        }
        #expect(rig.dictation.landed?.words == "Bonjour")
        #expect(rig.settled == [.failed, .retryFailed, .recoveredByRetry])
    }
}
