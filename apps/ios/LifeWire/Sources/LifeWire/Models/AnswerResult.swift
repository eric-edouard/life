import Foundation
import Wire

/// What `answer_request_for_owner` returns (`host/answer-result.ts`): the proof that his answer was written, what a send did and
/// whether the asker was told. A field Life adds is ignored; the open requests are read again after every answer.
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
        /// A `not sent` because Google refused this account, the draft's own sender: the one to sign in to again.
        public let googleAddress: String?
        /// A `not sent` because macOS won't let Life use this app: the one to allow.
        public let automationTarget: AutomationTarget?
        public let channel: String?, to: String?
    }

    /// The Mac app a refused send goes through, which Life must be allowed to use (Privacy & Security, Automation).
    public enum AutomationTarget: String, UnknownTolerant, Sendable {
        case messages, mail
        case unknown

        /// Nil for an app this version has no words for: it offers nothing.
        public var known: Self? { self == .unknown ? nil : self }

        /// As macOS lists it under Life.
        public var appName: String {
            switch self {
            case .messages: "Messages"
            case .mail: "Mail"
            case .unknown: "the app"
            }
        }
    }

    public struct Asker: Decodable, Sendable, Equatable {
        public let name: String?
        /// `recorded`, `queued`, `woken`, `on_its_next_poll`, `not_yet`, `not_told`.
        public let told: String?
        public let why: String?
    }

    /// Distinct semantic outcome of a draft card's non-sending answer (`draftReplyOutcomeOf`, `submitted-request-state.ts`).
    public enum ReplyOutcome: String, UnknownTolerant, Sendable {
        case discarded
        case noReplyNeeded = "no_reply_needed"
        case unknown
    }

    public struct Changed: Decodable, Sendable, Equatable {
        /// Later can have no date. Undo returns the same request to the open state.
        public let answer: String?, state: String?
        public let voices: Int?, conversations: Int?
        /// The person a typed name was read as. Picked from the card, or no person: absent.
        public let recordedAs: String?
        /// An `ends` answer's end of its step or matter: `error`, Life's reason when it did not end as asked. No end: absent.
        public let ended: Ended?
        /// "Not yet" or Later on a card: the instant or local day (`YYYY-MM-DD`) it asks again. Any other answer: absent.
        public let until: String?
        /// Draft card semantic outcome (`discarded` for Discard; `no_reply_needed` for "No reply needed"). Absent on other answers.
        public let outcome: ReplyOutcome?
        /// An `adds` answer's calendar event: its id, or the error it failed with. No event written: absent.
        public let added: Outcome?

        /// What "Not yet" or Later says back when Life returns `changed.until`:
        /// - Date-only (`YYYY-MM-DD`): "Back Tue 24 Nov." / "Life asks again Tue 24 Nov."
        /// - Instant (`ISO-8601`): includes the server's chosen time ("Back tomorrow 09:00." when `now` is given, else
        ///   "Back Sat 19 Dec, 09:00."), never "Snoozed" (SHARED-RULES §2, §11).
        public func askAgainLine(
            now: Date? = nil, locale: Locale = .current, timeZone: TimeZone = .current
        ) -> String? {
            guard let parsed = until.flatMap({ SaidWords.parse($0, timeZone: timeZone) }) else { return nil }
            let isLater: Bool = answer == OwnerRequestNotification.later
            if isLater, !parsed.isDay, let now {
                // The same words as under Later before the tap, on his own clock (`LaterWords`).
                var calendar = Calendar.autoupdatingCurrent
                calendar.timeZone = timeZone
                return LaterWords.backLine(parsed.date, now: now, calendar: calendar, locale: locale) + "."
            }
            let when: String
            if parsed.isDay {
                when = SaidWords.day(parsed.date, locale: locale, timeZone: timeZone)
            } else if let now {
                when = parsed.date.relativeDay(now: now, withTime: true)
            } else {
                when = SaidWords.moment(parsed.date, locale: locale, timeZone: timeZone)
            }
            return isLater ? "Back \(when)." : "Life asks again \(when)."
        }
    }

    /// What an `adds` answer did (`added`, `memory/owner-requests/submitted-request-events.ts`): written once, never retried.
    public struct Outcome: Decodable, Sendable, Equatable {
        public let at: Date?
        public let error: String?
        /// The calendar event's id (`adds`).
        public let eventId: String?
        public let popupsConfirmed: Bool?
    }

    /// A line his answer wrote (`done`, the proof): its kind (`answered`, `sent`, `added`, `rated`, `ended`…); a
    /// line of the agent service has none.
    public struct Line: Decodable, Sendable, Equatable {
        public let kind: String?
        public let at: Date?
        public let error: String?
        public let eventId: String?
        /// A `rated` line's mark.
        public let mark: RatingMark?
    }

    public struct Ended: Decodable, Sendable, Equatable {
        public let error: String?
    }

    /// A draft's messages stopped after `sent` of `of` went (`why`): `remainder`, the card holding the unsent ones, which
    /// Try again answers; none when the next may have gone (he reads the chat first).
    public struct Stopped: Decodable, Sendable, Equatable {
        public let sent: Int, of: Int
        public let remainder: String?
        public let remainderCardVersion: String?
        public let why: String
    }

    /// The copy a hand edit replaced the card with (`kind == "edited"`): its `ref` and `cardVersion`.
    public struct EditedCard: Sendable, Equatable {
        public let ref: String
        public let cardVersion: String

        public init(ref: String, cardVersion: String) { (self.ref, self.cardVersion) = (ref, cardVersion) }
    }

    public let ref: String
    public let kind: String
    /// Present on `kind == "edited"`: the replacement card's `cardVersion` to send next.
    public let cardVersion: String?
    public let changed: Changed?
    /// Nothing to send: absent.
    public let send: Send?
    /// His Send of a card with a time still ahead: when Life sends it. Nothing went yet.
    public let scheduledFor: Date?
    /// His Send of a draft's messages that stopped partway. Anything else: absent.
    public let stopped: Stopped?
    public let asker: Asker?
    /// A Hand over: the agent service's start, as `change_registered_agent` gives it. Nothing started: absent.
    public let start: AgentChangeResult?
    /// "I've paid": Life's look for the step done, `seen` or `not_found`, beside the answer. No look: absent.
    public let doneSeen: RequestForOwner.DoneSeen?
    /// "Show on my computer": acknowledgement state from Life's menu bar on his computer (`pending` or `shown`).
    public let computerHandoff: RequestForOwner.ComputerHandoff?
    /// The lines the answer wrote, in order.
    public let done: [Line]?

    /// His hand edit's new card (`kind` `edited`), the one to answer next, never the withdrawn one; nil for any other answer.
    public var editedRef: String? { kind == "edited" ? ref : nil }

    /// His hand edit's new card with its `cardVersion`; nil for any other answer.
    public var editedCard: EditedCard? {
        kind == "edited" ? cardVersion.map { EditedCard(ref: ref, cardVersion: $0) } : nil
    }

    /// Whether Life kept the ask open after it: a look that saw nothing sure, or a computer menu-bar handoff still
    /// waiting on the computer (he reads its status and the card stays open until resolved), or a message now scheduled.
    public var leavesOpen: Bool {
        scheduledFor != nil || doneSeen.map { $0.state != .seen } ?? (computerHandoff != nil)
    }
    /// A retained result must not hide a draft when the server shows its ID again after Later or Undo.
    public var keepsDraftOpen: Bool { leavesOpen || changed?.answer == "later" || changed?.state == "open" }
}
