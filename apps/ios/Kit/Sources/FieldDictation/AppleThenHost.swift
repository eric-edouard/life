import Foundation
import os
import ServerAPI

/// Apple dictation with his paired computer behind it (the owner's ruling of 21 Dec 2026): the recording goes once to
/// his own computer, in memory, only when Apple could not hear it. That covers an `AppleDictationError`, an empty
/// result of a second or more, or doubtful words (a language other than the phone's). The computer hears it as its own
/// `transcriber` switch says (`POST /dictation/transcript`, so MAI under `hybrid` or `mai`); never Apple's servers.
public enum AppleThenHost {
    /// The host's refusal or failure on a fallback run, kept apart so the field says the host's own reason.
    public struct HostFailure: Error {
        public let underlying: any Error

        public init(_ underlying: any Error) { self.underlying = underlying }
    }

    /// How long the host may take, and what counts as doubtful or as a recording worth asking about.
    public struct Limits: Sendable {
        /// The host's whole answer to Apple's failure, under the field's own 120 s bound, so a slow host says
        /// "did not answer" rather than an on-device problem.
        public var hostWait: Duration = .seconds(90)
        /// How long doubtful Apple words wait for the host's before they land as they are.
        public var doubtfulWait: Duration = .seconds(15)
        /// Below this mean per-word confidence Apple's words are doubtful: in the wrong locale it writes sound-alikes
        /// at about 0.2 to 0.45, against above 0.9 for clear speech in its own (Mac `SpeechTranscriber` probe,
        /// 21 Dec 2026).
        public var doubtfulBelow: Double = 0.5
        /// An empty result shorter than this (an accidental tap) never asks the host: one second of 16 kHz Int16.
        public var shortestAskedBytes: Int = 32_000

        public init() {
            // Defaults above.
        }
    }

    private static let log: Logger = .init(subsystem: "app.life", category: "dictation")

    /// The Apple field's check before the microphone opens: a phone language or device Apple can't hear still records
    /// when `client` (his paired computer) can.
    @preconcurrency
    public static func preflight(
        client: ServerClient?, check: @escaping @Sendable () async throws -> Void
    ) -> @Sendable () async throws -> Void {
        {
            do {
                try await check()
            } catch let failure as AppleDictationError {
                if client == nil { throw failure }
            }
        }
    }

    /// The Apple field's final words: Apple first, then `client` (nil when no computer is paired) at
    /// `/dictation/transcript` with the PCM as `encode` makes it (Ogg Opus).
    @preconcurrency
    public static func fieldWords(
        client: ServerClient?,
        encode: @escaping @Sendable (Data) throws -> Data,
        apple: @escaping @Sendable (Data) async throws -> AppleSpeechDictation.Heard,
        limits: Limits = .init()
    ) -> Dictation.Words {
        var host: (@Sendable (Data) async throws -> String)?
        if let client {
            host = { @Sendable pcm in
                let ogg: Data = try encode(pcm)
                return try await client.dictationWords(ogg, target: .field)
            }
        }
        let paired: (@Sendable (Data) async throws -> String)? = host
        return { pcm in try await words(pcm16kMono: pcm, apple: apple, host: paired, limits: limits) }
    }

    /// The final words for one run's PCM. `host` is nil when no computer is paired: Apple's own result or error stands.
    /// Doubtful words stand when the host can't answer in time; Apple's failure or empty result throws the host's.
    @preconcurrency
    public static func words(
        pcm16kMono pcm: Data,
        apple: @Sendable (Data) async throws -> AppleSpeechDictation.Heard,
        host: (@Sendable (Data) async throws -> String)?,
        limits: Limits = .init()
    ) async throws -> String {
        let heard: AppleSpeechDictation.Heard
        do {
            heard = try await apple(pcm)
        } catch let failure as AppleDictationError {
            guard let host, !pcm.isEmpty else { throw failure }
            return try await ask(host, pcm, within: limits.hostWait, appleFailure: failure)
        }
        guard let host else { return heard.text }
        if heard.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard pcm.count >= limits.shortestAskedBytes else { return heard.text }
            return try await ask(host, pcm, within: limits.hostWait, appleFailure: nil)
        }
        guard let confidence = heard.confidence, confidence < limits.doubtfulBelow else { return heard.text }
        do {
            let words: String = try await answer(host, pcm, within: limits.doubtfulWait)
            return words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? heard.text : words
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            log.notice("dictation host fallback kept Apple's words: \(String(describing: error), privacy: .public)")
            return heard.text
        }
    }

    /// Asks the host for words Apple has none of. A host that hears nothing locally (its speech service busy or off)
    /// leaves Apple's own, more precise error standing.
    private static func ask(
        _ host: @Sendable (Data) async throws -> String, _ pcm: Data, within wait: Duration,
        appleFailure: AppleDictationError?
    ) async throws -> String {
        do {
            return try await answer(host, pcm, within: wait)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            log.notice("dictation host fallback failed: \(String(describing: error), privacy: .public)")
            if let appleFailure, case ServerClient.ClientError.server(503, "identity_busy", _) = error {
                throw appleFailure
            }
            throw HostFailure(error)
        }
    }

    /// The host's answer, or `URLError(.timedOut)` past `wait` (the host's call is cancelled).
    private static func answer(
        _ host: @Sendable (Data) async throws -> String, _ pcm: Data, within wait: Duration
    ) async throws -> String {
        try Task.checkCancellation()
        return try await withoutActuallyEscaping(host) { host in
            try await withThrowingTaskGroup(of: String.self) { group in
                group.addTask { try await host(pcm) }
                group.addTask {
                    try await Task.sleep(for: wait)
                    throw URLError(.timedOut)
                }
                defer { group.cancelAll() }
                guard let first: String = try await group.next() else { throw URLError(.timedOut) }
                return first
            }
        }
    }
}
