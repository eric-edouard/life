import Foundation

/// Where a draft's answer bar stands (`DraftAnswerBar`), the one state machine every surface shares: from his tap (the
/// option he picked), the card's answer action, whether Life is changing it and whether its Later holds it.
public enum DraftBarState: Sendable, Equatable {
    /// Life writes its first words.
    case writing
    /// Nothing obvious to write: Life offers what the message could be about.
    case suggesting
    /// Every answer; `failure` says why his last tap that sends nothing didn't go.
    case open(failure: String?)
    /// Nothing went: why, and Try again in Send's place.
    case notSent(String)
    /// Some messages went and the rest surely did not: says how far it went. Only the open remainder card offers Send.
    case partlySent(String, canSend: Bool = false)
    /// Life changes its words: the old ones stand until then.
    case redrafting
    /// His Later holds it: when it comes back, and no answer until then.
    case later(until: Date?)
    /// His tap on an answer that sends nothing, under way: its pill spins, the others wait.
    case busy(option: String)
    /// His Send, under way: the draft says each step (`DraftView`'s line); nothing to tap.
    case sending
    /// His answer is done: sent (bare "✓ Sent" under the draft), or settled with no send. Nothing to tap.
    case done
    /// His Send may have gone: never a second Send, only looking in its app.
    case mayHaveGone

    /// The bar's state: `tapped` is the option he tapped on this screen (nil: none yet), `send` the card's outgoing
    /// option, `action` the card's answer action as it stands, `notSent` his last Send as Life holds it, for a card
    /// nothing was tapped on here since.
    public static func of(
        action: ActionState<ActionProof>, tapped: String?, send: String?, isRedrafting: Bool,
        laterUntil: Date? = nil, isAnswerable: Bool = true, stopLine: String? = nil,
        notSent: RequestForOwner.NotSent? = nil
    ) -> Self {
        let isSend = tapped != nil && tapped == send
        if let tapped {
            let delivery = DraftDelivery(action)
            switch action {
            case .running:
                if isSend, delivery == .sent { return .done }
                return isSend ? .sending : .busy(option: tapped)
            case .idle: return isSend ? .sending : .busy(option: tapped)
            case .succeeded:
                if isSend { return delivery == .sent ? .done : .mayHaveGone }
                return tapped == OwnerRequestNotification.later ? .later(until: laterUntil) : .done
            case .failed(let failure, _):
                if isSend {
                    switch delivery {
                    case .sent: return .done
                    case .mayHaveGone: return .mayHaveGone
                    case .partlySent: return .partlySent(failure.reason, canSend: false)
                    case .handed, .notSent: break
                    }
                }
                // Someone wrote first: the card says who (`blockedBy`), with every answer.
                if isSend, failure.wrote != nil, failure.stopped == nil { return .open(failure: nil) }
                return isSend ? .notSent(failure.reason) : .open(failure: failure.reason)
            }
        }
        if let laterUntil { return .later(until: laterUntil) }
        if !isAnswerable { return .done }
        if let stopLine { return .partlySent(stopLine, canSend: true) }
        if isRedrafting { return .redrafting }
        guard let notSent, notSent.wrote == nil else { return .open(failure: nil) }
        return notSent.canRetry ? .notSent(notSent.line) : .open(failure: notSent.line)
    }

    /// What the row under the draft offers, in order.
    public enum Control: Sendable, Hashable {
        case stop, discard, edit, change, send, tryAgain, check, dismiss, somethingElse

        /// The tap that sends, in either of its words.
        public var isSend: Bool { self == .send || self == .tryAgain }
    }

    public var controls: [Control] {
        switch self {
        case .writing, .redrafting: [.stop]
        case .suggesting: [.dismiss, .somethingElse]
        case .open, .busy: [.discard, .edit, .change, .send]
        case .notSent: [.discard, .edit, .change, .tryAgain]
        case .partlySent(_, let canSend): canSend ? [.send] : []
        case .mayHaveGone: [.check]
        case .later, .sending, .done: []
        }
    }
}

/// When a Later brings a card back, in his words: "today 18:00", "tomorrow 9:00", "Mon 9:00" (or "9:00 AM" where his
/// phone uses a 12-hour clock). The one formatter of every "Back …" line: under Later, the put-off draft, the card.
public enum LaterWords {
    public static func back(
        _ until: Date, now: Date, calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> String {
        let time = until.formatted(Date.FormatStyle(locale: locale, timeZone: calendar.timeZone).hour().minute())
        if calendar.isDate(until, inSameDayAs: now) { return "today \(time)" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now),
            calendar.isDate(until, inSameDayAs: tomorrow)
        {
            return "tomorrow \(time)"
        }
        let day = until.formatted(Date.FormatStyle(locale: locale, timeZone: calendar.timeZone).weekday(.abbreviated))
        return "\(day) \(time)"
    }

    /// The whole line: "Back tomorrow 9:00".
    public static func backLine(
        _ until: Date, now: Date, calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> String {
        "Back \(back(until, now: now, calendar: calendar, locale: locale))"
    }
}
