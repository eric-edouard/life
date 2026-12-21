import Foundation
import Glance
import Wire

/// What the voice server heard last, for the Pendant's page (`GET /turns/latest`): the newest passages, newest first, who
/// speaks as far as it knows, and the speech it holds without words yet. A bounded window, never the archive.
public struct LatestTurns: Sendable, Equatable, Decodable {
    /// How far the server got with a passage's voices: it listens to all of them at once.
    public enum Listening: String, Sendable, UnknownTolerant {
        case waiting, identifying, done
        /// Recognition is off.
        case off
        case unknown
    }

    /// How a speaker is known.
    public enum VoiceState: String, Sendable, UnknownTolerant {
        /// Its passage was not listened to yet.
        case pending
        /// The owner said who it is.
        case named
        /// Matched by sound to someone he named.
        case recognized
        /// Sounds most like someone, not enough to name them.
        case guess
        /// No name for it: like nobody he named, or its sound can't be judged.
        case unmatched
        /// Too little speech to tell.
        case tooShort = "too_short"
        case unknown
    }

    public struct Speaker: Sendable, Equatable, Decodable {
        public var state: VoiceState
        /// The same for every turn of one voice: a person, an unnamed voice heard before, or this passage's own.
        public var voice: String
        public var name: String?
        public var isOwner: Bool
        /// Likeness to that person's voice, 0 to 1, when sound decided.
        public var match: Double?

        public var displayName: String? {
            switch state {
            case .named, .recognized: isOwner ? "You" : name
            case .guess: isOwner ? "Maybe you" : name.map { "Maybe \($0)" }
            case .pending, .unmatched, .tooShort, .unknown: nil
            }
        }

        public init(
            _ state: VoiceState, voice: String, name: String? = nil, isOwner: Bool = false, match: Double? = nil
        ) {
            (self.state, self.voice, self.name) = (state, voice, name)
            (self.isOwner, self.match) = (isOwner, match)
        }
    }

    public struct Turn: Sendable, Equatable, Decodable, Identifiable {
        public var turnIndex: Int
        public var text: String
        public var speaker: Speaker

        public var id: Int { turnIndex }

        public init(turnIndex: Int, text: String, speaker: Speaker) {
            (self.turnIndex, self.text, self.speaker) = (turnIndex, text, speaker)
        }
    }

    /// Speech that got its words together, in the order spoken: a couple of minutes at most.
    public struct Passage: Sendable, Equatable, Decodable, Identifiable {
        public var jobId: String
        public var startAt: Date
        public var voices: Listening
        public var turns: [Turn]

        public var id: String { jobId }

        public init(jobId: String, startAt: Date, voices: Listening, turns: [Turn]) {
            (self.jobId, self.startAt, self.voices, self.turns) = (jobId, startAt, voices, turns)
        }

        /// The turns as they read: what one voice says in a row is one turn, under its first one's id.
        public var lines: [Turn] {
            var lines: [Turn] = []
            var previous: Speaker?
            for var turn in turns {
                turn.text = turn.text.trimmingCharacters(in: .whitespacesAndNewlines)
                let punctuation = turn.text.allSatisfy { $0.isPunctuation || $0.isWhitespace }
                // A stray mark from another voice still breaks the run. Never lend it to a neighbour.
                if previous == turn.speaker {
                    lines[lines.count - 1].text += (punctuation ? "" : " ") + turn.text
                } else if !punctuation {
                    lines.append(turn)
                } else {
                    previous = nil
                    continue
                }
                previous = turn.speaker
            }
            return lines
        }
    }

    /// Speech the server holds that has no words yet.
    public struct Wordless: Sendable, Equatable, Decodable {
        public enum Blocker: String, Sendable, UnknownTolerant {
            case transcriptionOff = "transcription_off"
            /// The Mac has not said yet what of it was dictation.
            case macAway = "mac_away"
            case unknown
        }

        /// Arrived, its passage not over yet.
        public var gatheringSeconds: Double
        /// Waiting its turn.
        public var queuedSeconds: Double
        /// Being written down now.
        public var writingSeconds: Double
        public var blockedBy: Blocker?
        /// Since when the oldest of it has been here: long means something holds it, named or not.
        public var waitingSince: Date?
        /// Speech of the last day whose words will never come.
        public var gaveUpSeconds: Double

        public var seconds: Double { gatheringSeconds + queuedSeconds + writingSeconds }

        public init(
            gatheringSeconds: Double = 0, queuedSeconds: Double = 0, writingSeconds: Double = 0,
            blockedBy: Blocker? = nil, waitingSince: Date? = nil, gaveUpSeconds: Double = 0
        ) {
            (self.gatheringSeconds, self.queuedSeconds) = (gatheringSeconds, queuedSeconds)
            (self.writingSeconds, self.blockedBy) = (writingSeconds, blockedBy)
            (self.waitingSince, self.gaveUpSeconds) = (waitingSince, gaveUpSeconds)
        }
    }

    public var passages: [Passage]
    public var wordless: Wordless

    public init(passages: [Passage], wordless: Wordless) {
        (self.passages, self.wordless) = (passages, wordless)
    }
}

extension LatestTurns.Wordless.Blocker {
    /// How a "Hey Life" ask just posted ends while this holds its words: transcription off ends it for good; the Mac
    /// holding speech back (a capture event it refused blocks the server's watermark, `mac_away`) only delays it, so a
    /// later entry still moves the ask on. Nil when nothing holds them.
    public var heyLifeEnd: HeyLifeEnd? {
        switch self {
        case .transcriptionOff: .transcriptionOff
        case .macAway: .macBehind
        case .unknown: nil
        }
    }
}

extension HeyLifeEnd {
    /// How a "Hey Life" ask just posted ends, from what holds the voice server's words (`read`): a final end at once; a
    /// delay (`macBehind`) only if a second read `HeyLifeEnd.holds` later (`wait`) still says it, since the Mac may be
    /// catching up already. Nil when nothing holds them.
    @preconcurrency
    public static func confirmed(
        read: @Sendable () async throws -> LatestTurns.Wordless.Blocker?,
        wait: @Sendable (TimeInterval) async throws -> Void
    ) async throws -> HeyLifeEnd? {
        guard let end = try await read()?.heyLifeEnd else { return nil }
        if end.isFinal { return end }
        try await wait(holds)
        return try await read()?.heyLifeEnd == end ? end : nil
    }
}
