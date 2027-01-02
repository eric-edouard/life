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
    /// Nothing went: why, and Try again in Send's place. `googleAddress`: the account Google refused, to sign in to first.
    /// `automationTarget`: the Mac app Life must be allowed to use first.
    case notSent(String, googleAddress: String? = nil, automationTarget: AnswerResult.AutomationTarget? = nil)
    /// Some messages went and the rest surely did not: says how far it went. Only the open remainder card offers Send.
    case partlySent(String, canSend: Bool = false)
    /// Life changes its words: the old ones stand until then.
    case redrafting
    /// His Later holds it: when it comes back, and no answer until then.
    case later(until: Date?)
    /// He approved it and it goes at its time: Cancel, or Send now. `failure`: why his Cancel didn't go through.
    case scheduled(at: Date, isCancelling: Bool = false, failure: String? = nil)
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
        notSent: RequestForOwner.NotSent? = nil, scheduledFor: Date? = nil
    ) -> Self {
        let isCancel = tapped == AnswerRequest.unscheduleTap
        if isCancel, let scheduledFor {
            return switch action {
            case .idle, .running: .scheduled(at: scheduledFor, isCancelling: true)
            case .succeeded: .open(failure: nil)
            case .failed(let failure, _): .scheduled(at: scheduledFor, failure: failure.reason)
            }
        }
        // Cancelled, and Life's read says so: his tap has nothing more to say.
        let tapped = isCancel ? nil : tapped
        let isSend = tapped != nil && tapped == send
        if let tapped {
            let delivery = DraftDelivery(action)
            switch action {
            case .running:
                if isSend, delivery == .sent { return .done }
                return isSend ? .sending : .busy(option: tapped)
            case .idle: return isSend ? .sending : .busy(option: tapped)
            case .succeeded(let proof, _):
                if isSend, let at = proof.scheduledFor { return .scheduled(at: at) }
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
                // The same tap could not work (the draft changed): why, over every answer, as for Life's own record.
                guard isSend, failure.canTryAgain else { return .open(failure: failure.reason) }
                guard isAnswerable else { return .notSent(failure.reason) }
                return .notSent(
                    failure.reason, googleAddress: failure.googleAddress,
                    automationTarget: failure.automationTarget?.known)
            }
        }
        if let scheduledFor { return .scheduled(at: scheduledFor) }
        if let laterUntil { return .later(until: laterUntil) }
        if !isAnswerable { return .done }
        if let stopLine { return .partlySent(stopLine, canSend: true) }
        if isRedrafting { return .redrafting }
        guard let notSent, notSent.wrote == nil else { return .open(failure: nil) }
        guard notSent.canRetry else { return .open(failure: notSent.line) }
        return .notSent(
            notSent.line, googleAddress: notSent.googleAddress, automationTarget: notSent.automationTarget?.known)
    }

    /// What the row under the draft offers, in order.
    public enum Control: Sendable, Hashable {
        case stop, discard, edit, change, send, tryAgain, check, dismiss, somethingElse
        case unschedule, sendNow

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
        case .scheduled: [.unschedule, .sendNow]
        case .later, .sending, .done: []
        }
    }
}

/// What changed in a draft between his tap on Send, which Life refused, and the draft as it reads now: said where the
/// failure stood, and the next tap sends this one.
public enum DraftChanged {
    public static func line(
        from old: RequestForOwner.Draft?, to new: RequestForOwner.Draft?, isTimeChanged: Bool
    ) -> String {
        let parts: [(String, Bool)] = [
            (
                "The message",
                old?.bubbleWords != new?.bubbleWords || old?.reaction != new?.reaction || old?.subject != new?.subject
            ),
            ("The files", old?.files != new?.files),
            ("The recipient", old?.to != new?.to || old?.cc != new?.cc || old?.channel != new?.channel),
            ("The time", isTimeChanged),
        ]
        let changed = parts.filter(\.1).map(\.0)
        guard let first = changed.first else { return "Check this draft, then send." }
        return "\(changed.count == 1 ? first : "This draft") changed. Check it, then send."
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

/// When a message goes, in his words and on his phone's clock ("Send at 09:00", "Goes tomorrow at 09:00").
public enum ScheduleWords {
    /// Send's own word before he approves it.
    public static func send(_ label: String, at: Date) -> String { "\(label) at \(at.clock)" }
    /// The day over the draft's answers, which its button leaves out; its room is where `goes` then stands.
    public static func dayBefore(_ at: Date, now: Date) -> String {
        let day = at.relativeDay(now: now)
        return day.prefix(1).uppercased() + day.dropFirst()
    }
    /// Its time came and Life has not said it went: the computer may have been asleep.
    public static let isDue = "Goes as soon as your computer is ready"
    public static func goes(_ at: Date, now: Date) -> String { "Goes \(at.relativeDay(now: now)) at \(at.clock)" }
}
