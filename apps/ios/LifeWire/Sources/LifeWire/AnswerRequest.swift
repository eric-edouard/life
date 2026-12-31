import Foundation
import Wire

/// His mark on how Life did (`MARKS`, `memory/owner-requests/submitted-request-events.ts`).
public enum RatingMark: String, UnknownTolerant, Encodable, Sendable {
    case bad, okay, good
    case unknown
}

/// His answer to one request (`answer_request_for_owner`'s arguments).
public struct AnswerRequest: Codable, Sendable, Equatable {
    public var ref: String
    public var options: [String]
    /// Digest of the card's act-read fields (`RequestForOwner.cardVersion`), sent on acting answers, `edit` and `revise`
    /// (Life refuses a change to words he didn't see); nil on `later`, `undo`, `rate`.
    public var cardVersion: String?
    public var approvedEdit: String?
    public var note: String?
    public var person: String?
    public var name: String?
    /// His Undo of an answer he gave (`answer_request_for_owner`'s `undo`): no options.
    public var undo: Bool?
    /// His mark on how Life did on an answered card ("How am I doing?"): one `rated` line, no options.
    public var rate: RatingMark?
    /// His own words for the card's draft, typed or dictated: the card is replaced by its copy with them.
    public var edit: Edit?
    /// His Later's own time (ISO): the ask comes back then, never Life's pick.
    public var until: String?
    /// His "Change something…": what to change in the card's draft, its agent redoes it in place.
    public var revise: String?
    /// His Stop of that change: the draft stays as it is, and Send is back.
    public var stopRevise: Bool?
    /// His "Send now" on a scheduled message, beside its outgoing option (`sendAtOnce`).
    public var sendAtOnce: Bool?
    /// His Cancel of a scheduled message, alone: the draft waits for him again.
    public var unschedule: Bool?
    /// Set by this iPhone app only after Face ID or passcode passed on a `verifiesOwner` option.
    public var ownerVerified: Bool?
    /// Voice keys from `clips[].voiceKey` (`<jobId> <speakerLabel>`) taken out as a different voice on a mixed voice card.
    public var excludeVoices: [String]?
    /// His Send on a chat page's own draft (`DraftCard`): the chat is on screen, so Life doesn't check who wrote since.
    /// No argument: it travels beside the tap's key (`life/fromChat`), and an answer kept for later loses it.
    public var isFromChat = false

    private enum CodingKeys: String, CodingKey {
        case ref, options, cardVersion, approvedEdit, note, person, name, undo, rate, edit, until, revise, stopRevise
        case ownerVerified, excludeVoices, sendAtOnce, unschedule
    }

    /// His hand edit (`answer_request_for_owner`'s `edit`): every bubble he changed, by its index (a one-text draft's is 0).
    public struct Edit: Codable, Sendable, Equatable {
        public struct Bubble: Codable, Sendable, Equatable {
            public let i: Int
            public let text: String
            /// What he sent with it in his language, for an edited translated bubble; nil: none.
            public let translation: String?

            public init(i: Int, text: String, translation: String? = nil) {
                (self.i, self.text, self.translation) = (i, text, translation)
            }
        }
        public let bubbles: [Bubble]
    }

    public init(
        ref: String, options: [String], note: String? = nil, person: String? = nil, name: String? = nil,
        undo: Bool? = nil, rate: RatingMark? = nil, edit: Edit? = nil, until: Date? = nil,
        cardVersion: String? = nil, ownerVerified: Bool? = nil, excludeVoices: [String]? = nil
    ) {
        (self.ref, self.options, self.cardVersion, self.note) = (ref, options, cardVersion, note)
        (self.person, self.name, self.undo, self.rate, self.edit) = (person, name, undo, rate, edit)
        self.until = until?.formatted(.iso8601)
        self.ownerVerified = ownerVerified
        self.excludeVoices = excludeVoices?.isEmpty == true ? nil : excludeVoices
    }

    /// The same answer for the voices he kept: `voices` (their keys) stay unnamed, asked again on their own.
    public func leavingOut(_ voices: [String]) -> Self {
        var request = self
        request.excludeVoices = voices.isEmpty ? nil : voices
        return request
    }

    /// His mark on how Life did on the answered card `ref`.
    public static func rating(_ ref: String, _ mark: RatingMark) -> Self { Self(ref: ref, options: [], rate: mark) }

    /// One-tap Later on an ask: sends no `until` so Life binds its chosen return time (SHARED-RULES §11).
    public static func later(_ ref: String) -> Self {
        Self(ref: ref, options: ["later"])
    }
    public var isUndo: Bool { undo == true }
    /// Whether the card stays as it was or open after it: his Undo, Later, hand edit, rating or change.
    public var leavesOpen: Bool {
        isUndo || options == ["later"] || edit != nil || rate != nil || revises || unschedule == true
    }
    /// His hand edit or change of a draft: of the words he sees now, so never kept to land on others later;
    /// nor his Cancel of a scheduled message, which would come too late.
    public var changesDraft: Bool { edit != nil || revises || unschedule == true }
    private var revises: Bool { revise != nil || stopRevise == true }
    public static func undoing(_ ref: String) -> Self { Self(ref: ref, options: [], undo: true) }
    /// His hand edit of the draft card `ref`: one call carrying every bubble he changed.
    public static func editing(_ ref: String, bubbles: [Edit.Bubble], cardVersion: String? = nil) -> Self {
        Self(ref: ref, options: [], edit: Edit(bubbles: bubbles), cardVersion: cardVersion)
    }
    /// His "Change something…" on the draft card `ref`: his words, alone, on the version he saw (`cardVersion`).
    public static func revising(_ ref: String, _ words: String, cardVersion: String? = nil) -> Self {
        var request = Self(ref: ref, options: [], cardVersion: cardVersion)
        request.revise = words
        return request
    }
    /// What his Cancel of a scheduled message is kept under as a tap: it picks no option.
    public static let unscheduleTap = "unschedule"
    public static func unscheduling(_ ref: String) -> Self {
        var request = Self(ref: ref, options: [])
        request.unschedule = true
        return request
    }
    /// His Stop while the draft card `ref` is being changed.
    public static func stoppingRevision(_ ref: String) -> Self {
        var request = Self(ref: ref, options: [])
        request.stopRevise = true
        return request
    }
}
