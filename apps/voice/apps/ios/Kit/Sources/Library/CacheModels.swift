import Foundation
import Timeline
import Wire

/// The feed's rows as screens read them (contract "The feed"). Each decodes the row the server sent, kept in
/// `library.sqlite` (`LibraryCache.swift`); nothing here is computed on the phone.
public struct CachedConversation: Sendable, Equatable, Decodable, Identifiable {
    /// Why its words or summary wait (`waiting.reason`).
    public struct Waiting: Sendable, Equatable, Decodable {
        public var reason: WaitingReason
        public var since: Date?
    }

    public struct Retired: Sendable, Equatable, Decodable {
        public var successorId: UUID?
    }

    /// A boundary the summary run was unsure of: the owner splits there or dismisses it.
    public struct SplitSuggestion: Sendable, Equatable, Decodable {
        public var at: Date

        public init(at: Date) {
            self.at = at
        }
    }

    public var id: UUID
    public var startAt: Date
    public var endAt: Date
    public var kind: ConversationKind
    /// Where its words and summary stand; `nil` from a row cached before the feed sent it.
    public var state: ConversationState?
    /// The summary run its title, summary and chapters come from: what Generate says the owner saw.
    public var runId: UUID?
    public var title: String?
    public var ownerTitle: String?
    public var tldr: String?
    public var place: String?
    public var waiting: Waiting?
    public var retired: Retired?
    /// Medium-confidence boundaries, dismissed ones left out (contract "Split suggestions").
    public var splitSuggestions: [SplitSuggestion]?
    /// The grouping edits that made its start and its end, when an edit did (a split, or a merge it holds).
    public var startEdit: UUID?
    public var endEdit: UUID?

    public init(
        id: UUID, startAt: Date, endAt: Date, kind: ConversationKind = .conversation, state: ConversationState? = nil,
        runId: UUID? = nil,
        title: String? = nil, ownerTitle: String? = nil, tldr: String? = nil, place: String? = nil,
        waiting: Waiting? = nil, splitSuggestions: [SplitSuggestion]? = nil, startEdit: UUID? = nil,
        endEdit: UUID? = nil
    ) {
        self.id = id
        self.startAt = startAt
        self.endAt = endAt
        self.kind = kind
        self.state = state
        self.runId = runId
        self.title = title
        self.ownerTitle = ownerTitle
        self.tldr = tldr
        self.place = place
        self.waiting = waiting
        self.splitSuggestions = splitSuggestions
        self.startEdit = startEdit
        self.endEdit = endEdit
    }

    public var range: Range<CaptureInstant> {
        CaptureInstant(startAt)..<max(CaptureInstant(startAt), CaptureInstant(endAt))
    }
}

public enum ConversationKind: String, Sendable, UnknownTolerant {
    case conversation, dictation, silent, imported
    case unknown
}

/// Why a conversation's words or summary wait (`waiting.reason`).
public enum WaitingReason: String, Sendable, UnknownTolerant {
    /// The Mac is away: summaries, or audio past its dictation watermark.
    case macAway
    case creditsOut, transcriptionOff
    /// Heard-through stalled while the Pendant records.
    case phoneQuiet
    case unknown
}

/// Where a conversation stands (contract "App states"): the feed's `state`. Nothing else is decided here.
public enum ConversationState: String, Sendable, UnknownTolerant {
    case uploaded
    case transcribing
    case transcribed
    case summarized
    /// Transcription gave up on its audio (the server's job `failed` after its retries).
    case failed

    /// A state this app doesn't know reads as transcribed.
    public static var unknown: Self { .transcribed }
}
