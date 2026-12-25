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
        /// True when the voice is marked as TV, radio, video or an announcement; never true for a named/guessed person.
        public var isMedia: Bool

        public var displayName: String? {
            switch state {
            case .named, .recognized: isOwner ? "You" : name
            case .guess: isOwner ? "Maybe you" : name.map { "Maybe \($0)" }
            case .pending, .unmatched, .tooShort, .unknown: nil
            }
        }

        private enum CodingKeys: String, CodingKey { case state, voice, name, isOwner, match, isMedia }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            state = try c.decode(VoiceState.self, forKey: .state)
            voice = try c.decode(String.self, forKey: .voice)
            name = try c.decodeIfPresent(String.self, forKey: .name)
            isOwner = try c.decode(Bool.self, forKey: .isOwner)
            match = try c.decodeIfPresent(Double.self, forKey: .match)
            isMedia = try c.decodeIfPresent(Bool.self, forKey: .isMedia) ?? false
        }

        public init(
            _ state: VoiceState, voice: String, name: String? = nil, isOwner: Bool = false, match: Double? = nil,
            isMedia: Bool = false
        ) {
            (self.state, self.voice, self.name) = (state, voice, name)
            (self.isOwner, self.match, self.isMedia) = (isOwner, match, isMedia)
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
        public var durationSeconds: Int?
        public var voices: Listening
        public var turns: [Turn]

        public var id: String { jobId }

        public init(
            jobId: String, startAt: Date, durationSeconds: Int? = nil, voices: Listening, turns: [Turn]
        ) {
            (self.jobId, self.startAt, self.durationSeconds, self.voices, self.turns) = (
                jobId, startAt, durationSeconds, voices, turns
            )
        }

        /// True when every visible line in the passage is marked as media/TV and none is a named/guessed person (#3485).
        public var isMediaStretch: Bool {
            let visible = lines
            return !visible.isEmpty && visible.allSatisfy { $0.speaker.isMedia && $0.speaker.displayName == nil }
        }

        /// One-line folded summary for a media stretch ("Sounds like TV, 5 min" or "Sounds like TV").
        public var mediaFoldLabel: String {
            guard let seconds = durationSeconds, seconds >= 60 else { return "Sounds like TV" }
            let minutes = max(1, Int((Double(seconds) / 60.0).rounded()))
            return "Sounds like TV, \(minutes) min"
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
    /// How a "Hey Life" ask just posted ends while this holds its words: transcription off ends it for good. Nil when
    /// nothing named here holds them.
    public var heyLifeEnd: HeyLifeEnd? { self == .transcriptionOff ? .transcriptionOff : nil }
}
