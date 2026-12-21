import Foundation

/// Apple dictation with his paired computer behind it (the owner's ruling of 21 Dec 2026): the recording goes once to
/// his own computer, in memory, only when Apple could not hear it. That covers an `AppleDictationError`, an empty
/// result, or doubtful words (a language other than the phone's). The computer hears it as its own `transcriber`
/// switch says (`POST /dictation/transcript`); never Apple's servers.
public enum AppleThenHost {
    /// The host's refusal or failure on a fallback run, kept apart so the field says the host's own reason.
    public struct HostFailure: Error {
        public let underlying: any Error

        public init(_ underlying: any Error) { self.underlying = underlying }
    }

    /// Below this mean per-word confidence Apple's words are doubtful: in the wrong locale it writes sound-alikes at
    /// about 0.2 to 0.45, against above 0.9 for clear speech in its own (Mac `SpeechTranscriber` probe, 21 Dec 2026).
    public static let doubtfulBelow: Double = 0.5

    /// The final words for one run's PCM. `host` is nil when no computer is paired: Apple's own result or error stands.
    /// Doubtful words stand when the host can't answer; Apple's failure or empty result throws the host's error.
    @preconcurrency
    public static func words(
        pcm16kMono pcm: Data,
        apple: @Sendable (Data) async throws -> AppleSpeechDictation.Heard,
        host: (@Sendable (Data) async throws -> String)?
    ) async throws -> String {
        let heard: AppleSpeechDictation.Heard
        do {
            heard = try await apple(pcm)
        } catch let failure as AppleDictationError {
            guard let host, !pcm.isEmpty else { throw failure }
            return try await ask(host, pcm)
        }
        guard let host, !pcm.isEmpty else { return heard.text }
        if heard.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return try await ask(host, pcm)
        }
        guard let confidence = heard.confidence, confidence < doubtfulBelow else { return heard.text }
        do {
            let words: String = try await host(pcm)
            return words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? heard.text : words
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return heard.text
        }
    }

    private static func ask(_ host: @Sendable (Data) async throws -> String, _ pcm: Data) async throws -> String {
        try Task.checkCancellation()
        do {
            return try await host(pcm)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw HostFailure(error)
        }
    }
}
