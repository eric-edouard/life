import Foundation
import Wire

/// What `answer_request_for_owner` returns (`host/answer-result.ts`): the proof that his answer was written, what a send did and
/// whether the asker was told. A field Life adds is ignored; the inbox is read again after every answer.
public struct AnswerResult: Decodable, Sendable, Equatable {
    public enum SendState: String, UnknownTolerant, Sendable {
        case sent, pending
        case notSent = "not_sent"
        case mayHaveGone = "may_have_gone"
        case unknown
    }

    public struct Send: Decodable, Sendable, Equatable {
        public let state: SendState
        public let at: Date?
        public let reason: String?
        /// A `not sent` the same tap may be tried again after; `mayHaveGone` never is.
        public let canRetry: Bool?
        /// A `not sent` because someone wrote in the chat since the card was asked: the message that refused it (`submitted-requests.ts`'s `notSentOf`).
        public let wrote: ActionFailure.Wrote?
        public let channel: String?
        public let to: String?
    }

    public struct Asker: Decodable, Sendable, Equatable {
        public let name: String?
        /// `recorded`, `queued`, `woken`, `on_its_next_poll`, `not_yet`, `not_told`.
        public let told: String?
        public let why: String?
    }

    /// What changed, for a voice named: the clips and conversations that now carry the name.
    public struct Changed: Decodable, Sendable, Equatable {
        public let voices: Int?
        public let conversations: Int?
        /// The person a typed name was read as. Picked from the card, or no person: absent.
        public let recordedAs: String?
        /// An `ends` answer's end of its step or matter: `error`, Life's reason when it did not end as asked. No end: absent.
        public let ended: Ended?
        /// "Not now" on a your move card: the local day (`YYYY-MM-DD`) it is back in his inbox. Any other answer: absent.
        public let until: String?
        /// An `adds` answer's calendar event: its id, or the error it failed with. No event written: absent.
        public let added: Outcome?
        /// A `runs` answer's Apify run: its id, or the error it failed with. No run started: absent.
        public let ran: Outcome?

        /// What "Not now" says back: "Snoozed until Tue 24 Nov." (a new step on its matter can bring it back sooner).
        public func snoozed(locale: Locale = .current, timeZone: TimeZone = .current) -> String? {
            until.flatMap { SaidWords.parse($0, timeZone: timeZone) }.map {
                "Snoozed until \(SaidWords.day($0.date, locale: locale, timeZone: timeZone))."
            }
        }
    }

    /// What an `adds` or `runs` answer did (`added`, `ran`, `memory/owner-requests/submitted-request-events.ts`): written once, never retried.
    public struct Outcome: Decodable, Sendable, Equatable {
        public let at: Date?
        public let error: String?
        /// The calendar event's id (`adds`).
        public let eventId: String?
        /// The Apify run's id (`runs`).
        public let runId: String?
    }

    /// A line his answer wrote (`done`, the proof): its kind (`answered`, `sent`, `added`, `ran`, `rated`, `ended`…); a
    /// new matter's own line has none.
    public struct Line: Decodable, Sendable, Equatable {
        public let kind: String?
        public let at: Date?
        public let error: String?
        public let eventId: String?
        public let runId: String?
        /// A `rated` line's mark.
        public let mark: RatingMark?
    }

    public struct Ended: Decodable, Sendable, Equatable {
        public let error: String?
    }

    /// A draft's messages stopped after `sent` of `of` went (`why`): `remainder`, the card holding the unsent ones, which
    /// Try again answers; none when the next may have gone (he reads the chat first).
    public struct Stopped: Decodable, Sendable, Equatable {
        public let sent: Int
        public let of: Int
        public let remainder: String?
        public let remainderCardVersion: String?
        public let why: String
    }

    /// The copy a hand edit replaced the card with (`kind == "edited"`): its `ref` and `cardVersion`.
    public struct EditedCard: Sendable, Equatable {
        public let ref: String
        public let cardVersion: String

        public init(ref: String, cardVersion: String) {
            (self.ref, self.cardVersion) = (ref, cardVersion)
        }
    }

    public let ref: String
    public let kind: String
    /// Present on `kind == "edited"`: the replacement card's `cardVersion` to send next.
    public let cardVersion: String?
    public let changed: Changed?
    /// Nothing to send: absent.
    public let send: Send?
    /// His Send of a draft's messages that stopped partway. Anything else: absent.
    public let stopped: Stopped?
    public let asker: Asker?
    /// A new matter's Start: the agent service's start, as `change_registered_agent` gives it. Nothing started: absent.
    public let start: AgentChangeResult?
    /// "I've paid": Life's look for the step done, `seen` or `not_found`, beside the answer. No look: absent.
    public let doneSeen: RequestForOwner.DoneSeen?
    /// The lines the answer wrote, in order.
    public let done: [Line]?

    /// His hand edit's new card (`kind` `edited`), the one to answer next, never the withdrawn one; nil for any other answer.
    public var editedRef: String? { kind == "edited" ? ref : nil }

    /// His hand edit's new card with its `cardVersion`; nil for any other answer.
    public var editedCard: EditedCard? {
        kind == "edited" ? cardVersion.map { EditedCard(ref: ref, cardVersion: $0) } : nil
    }

    /// Whether Life kept the ask open after it: a look that saw nothing sure (he reads its line and may tap again).
    public var leavesOpen: Bool { doneSeen.map { $0.state != .seen } ?? false }
}
