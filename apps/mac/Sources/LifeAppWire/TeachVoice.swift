import Foundation

// Setup's voice step as the server says it: its words (`TEACH_VOICE_WORDS`, in `life app`'s setup catalog) and the
// answers of `life voice owner-…`.

public struct TeachVoiceWords: Codable, Equatable, Sendable {
    public struct Listen: Codable, Equatable, Sendable {
        public let title, lead, hint, waiting, again, wait, privacy, skip: String
    }

    public struct Confirm: Codable, Equatable, Sendable {
        public let title, lead, heard, play, yes, no: String
    }

    public struct Known: Codable, Equatable, Sendable {
        public let title, lead, label, value, answer: String
    }

    /// What the step says instead of plainly listening.
    public struct Notice: Codable, Equatable, Sendable {
        public let title, lead: String
        /// The cream answer, on a notice that opens voice setup.
        public let button: String?
        /// Whether Life still listens for the sentence, which then shows again.
        public let isListening: Bool
    }

    public let listen: Listen
    public let confirm: Confirm
    public let known: Known
    public let notices: [String: Notice]
    public let notSaved: String
    public let sentence: String
}

/// One sentence his pendant heard (`owner-turns`' `candidates`); `start` and `end` go back as they came.
public struct OwnerVoiceTurn: Codable, Equatable, Sendable {
    public let jobId: String
    public let turnIndex: Int
    public let start, end: Double
    public let text: String
}

/// `life voice owner-turns <since>` (`readOwnerVoiceStep`).
public struct OwnerVoiceHeard: Decodable, Sendable {
    public struct Notice: Decodable, Equatable, Sendable {
        public let id: String
        public let line: String?
        public init(id: String, line: String? = nil) { (self.id, self.line) = (id, line) }
    }

    public let state: String
    public let candidates: [OwnerVoiceTurn]
    /// Every recording is transcribed on this computer (`isVoiceKeptHere`).
    public let isKeptHere: Bool?
    public let notice: Notice?
}

/// `life voice owner-state` (`readOwnerVoiceKnown`).
public struct OwnerVoiceKnown: Decodable, Sendable { public let isKnown: Bool }

/// `life voice owner-clip`: the WAV to play.
public struct OwnerVoiceClip: Decodable, Sendable { public let wav: Data }

/// `life voice owner-confirm`: `added`, or `refused` and why.
public struct OwnerVoiceConfirmed: Decodable, Sendable {
    public let state: String
    public let reason: String?
}
