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

    private final class Asked: Sendable {
        private let times: Mutex<Int> = .init(0)
        fileprivate var count: Int { times.withLock { $0 } }

        /// This ask's place, from 0.
        fileprivate func next() -> Int {
            times.withLock { count in
                count += 1
                return count - 1
            }
        }

        deinit { _ = () }
    }

    @MainActor
    private final class Rig {
        fileprivate var settled: [Dictation.Settled] = []
        fileprivate let asked: Asked = .init()
        fileprivate private(set) var dictation: Dictation

        fileprivate init(_ answers: [Answer]) {
            let asked = asked
            dictation = Dictation(
                begin: { _ in DictationRun(level: { 0.1 }) { DictationKeepsTryingTests.audio } },
                words: { _ in
                    try answers[min(asked.next(), answers.count - 1)]()
                },
                refused: { false })
            dictation.waitForRetry = { _ in try await Task.sleep(for: .milliseconds(5)) }
            dictation.settled = { [weak self] in self?.settled.append($0) }
        }

        fileprivate func say(sending: Bool = false) async throws {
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
        #expect(rig.dictation.problem == nil && rig.asked.count == 3)
        #expect(rig.settled == [.failed, .recoveredByItself])
    }

    @Test
    internal func lifeStopsTryingAndSaysSo() async throws {
        let rig: Rig = .init([Self.away])
        try await rig.say()
        try await until { rig.settled.count == 2 }
        #expect(rig.asked.count == 1 + Dictation.ownTries)
        #expect(rig.dictation.problem == .notWrittenRetry(Self.audio))
        #expect(rig.settled == [.failed, .retryFailed])
    }

    @Test
    internal func aTryThatFindsALastingFailureIsReported() async throws {
        let off: Answer = {
            throw AppleThenHost.HostFailure(
                ServerClient.ClientError.server(status: 503, code: "transcription_off", message: "off"))
        }
        let rig: Rig = .init([Self.away, off])
        try await rig.say()
        try await until { rig.settled.count == 2 }
        #expect(rig.dictation.problem == .hostOff(Self.audio) && rig.asked.count == 2)
        #expect(rig.settled == [.failed, .retryFailed])
    }

    @Test
    internal func discardEndsTheTries() async throws {
        let rig: Rig = .init([Self.away])
        try await rig.say()
        try await until { rig.dictation.problem == .notReached(Self.audio) }
        rig.dictation.cancel()
        let asked = rig.asked.count
        try await Task.sleep(for: .milliseconds(40))
        #expect(rig.asked.count == asked && rig.dictation.problem == nil)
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
        #expect(rig.asked.count == 1 && rig.dictation.problem?.hasSavedAudio == true)
        for _ in 0..<2 {
            rig.dictation.fix {}
            try await until { rig.dictation.phase == .rest }
        }
        #expect(rig.dictation.landed?.words == "Bonjour")
        #expect(rig.settled == [.failed, .retryFailed, .recoveredByRetry])
    }

    /// A page opened while the words are written points the field at a new listener: this recording's own one is told.
    @Test
    internal func aReportIsAboutItsOwnRecording() async throws {
        let (gate, open) = AsyncStream.makeStream(of: Void.self)
        let isAsked: Mutex<Bool> = .init(false)
        var told: [String] = []
        let dictation = Dictation(
            begin: { _ in DictationRun(level: { 0.1 }) { Self.audio } },
            words: { _ in
                isAsked.withLock { $0 = true }
                for await _ in gate { break }
                throw AppleDictationError.transcriptionFailed
            },
            refused: { false })
        dictation.settled = { _ in told.append("its own") }
        dictation.tap()
        try await until { dictation.phase == .listening }
        dictation.tap()
        // The gate's words are asked before the page opens.
        try await until { isAsked.withLock { $0 } }
        dictation.configure(
            for: .composer, begin: { _ in DictationRun(level: { 0.1 }) { Self.audio } },
            words: { _ in .init(text: "") }, suspending: false)
        dictation.settled = { _ in told.append("the new page's") }
        open.yield()
        try await until { dictation.problem != nil }
        try await until { !told.isEmpty }
        #expect(told == ["its own"])
    }
}
