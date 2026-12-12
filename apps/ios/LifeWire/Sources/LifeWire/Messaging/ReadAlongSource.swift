import Foundation
import Wire

/// What a read-along plays and lights (§10.6): a voice clip's span of its job's audio, or a chat's voice note by its
/// file token, with its words and their timings (contract `TimedWords`, from the passage's start). The lit word and a
/// tapped word's time are Wire's `spokenIndex(at:)` and `words[i][0]`: no timing of its own.
public struct ReadAlongSource: Sendable, Equatable {
    public enum Audio: Sendable, Equatable {
        /// A voice-server job's audio, from `from` to `to` seconds into it.
        case clip(UUID, from: Double, to: Double)
        /// A chat file, read as `form=playable` and played from memory (`MemoryAudioAsset`).
        case chatFile(String)
    }

    /// `nil`: only words, nothing to play.
    public var audio: Audio?
    public var text: String
    public var words: [[Int64]]?

    public init(audio: Audio?, text: String, words: [[Int64]]?) {
        (self.audio, self.text, self.words) = (audio, text, words)
    }

    /// A card's clip, as it read along before chat notes.
    public init(_ clip: RequestForOwner.Clip) {
        let job = clip.audio.flatMap { audio in UUID(uuidString: audio.jobId).map { (audio, $0) } }
        self.init(
            audio: job.map { .clip($0.1, from: $0.0.start, to: $0.0.end) }, text: clip.text, words: clip.words)
    }

    /// Where the passage begins in its audio, in seconds: a clip's span start, a note's 0.
    public var start: Double {
        if case .clip(_, let from, _) = audio { from } else { 0 }
    }

    /// The word heard `millis` into the passage; `nil` before the first or without timings.
    public func litWord(at millis: Int64) -> Int? { words?.spokenIndex(at: millis) }

    /// Where word `i` begins, in seconds into the passage.
    public func seekTime(ofWord i: Int) -> Double? {
        guard let words, words.indices.contains(i), let start = words[i].first else { return nil }
        return Double(start) / 1000
    }
}
