import Foundation
import ServerAPI

/// One transcription destination for a dictation field (`begin` captures audio, `words` turns it into final text,
/// optional `previewWords` transcribes streaming preview windows/chunks).
public struct DictationDestination {
    /// Opens the microphone and prepares audio in the format this destination expects.
    public let begin: Dictation.Begin
    /// Transcribes a finished recording into final text.
    public let words: Dictation.Words
    /// Transcribes a streaming preview snapshot/chunk; defaults to `words`.
    public let previewWords: Dictation.Words?

    /// Creates a dictation destination pairing a capture starter with its transcriber(s).
    public init(
        begin: @escaping Dictation.Begin, words: @escaping Dictation.Words,
        previewWords: Dictation.Words? = nil
    ) {
        self.begin = begin
        self.words = words
        self.previewWords = previewWords
    }
}

extension Dictation {
    /// Transcribes a finished recording into final text.
    public typealias Words = @Sendable (Data) async throws -> String

    /// Routes this field exclusively to `mode`'s destination, suspending any active run without deleting unlanded
    /// recovery audio on disk.
    public func route(
        to mode: PhoneDictationMode, apple: DictationDestination, host: DictationDestination,
        remote: DictationDestination? = nil, target: ServerClient.DictationTarget = .field
    ) {
        suspend(clearProblem: true)
        self.target = target
        switch mode {
        case .appleOnDevice:
            (isLocal, hasLivePreview, begin, words, previewWords) = (
                true, false, apple.begin, apple.words, nil
            )
        case .pairedHost:
            let hostPreviewIntervalMs: Int = 450
            let isComposer: Bool = target == .composer
            (isLocal, hasLivePreview, previewEvery, begin, words, previewWords) = (
                false, isComposer,
                .milliseconds(hostPreviewIntervalMs),
                host.begin, host.words, host.previewWords ?? host.words
            )
        case .remote:
            let dest: DictationDestination = remote ?? host
            (isLocal, hasLivePreview, begin, words, previewWords) = (
                false, false,
                dest.begin, dest.words, nil
            )
        }
    }
}
