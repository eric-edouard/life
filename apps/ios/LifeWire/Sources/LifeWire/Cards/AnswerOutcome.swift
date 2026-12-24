import Foundation

/// What his answer did, as the ask's header says it until Life's next read: Life's own words first, the phone's only
/// where Life gave none (`RequestForOwner.DoneSeen.line`).
public struct AnswerOutcome: Sendable, Equatable {
    public enum State: Sendable, Equatable { case looking, settled, waitingOnSomeone, later }

    public let state: State
    public let line: String
    /// An admin command that did not end well, drawn as visibly as a done one: what happened, then why.
    public var title: String?
    public var detail: String?

    /// Nil while the answer neither looks for a step done nor ended with something to say.
    public static func of(
        _ action: ActionState<ActionProof>, option: RequestForOwner.Option?, needs: [RequestForOwner.Need]?,
        doneSeenBy: RequestForOwner.DoneSeenBy? = nil, now: Date? = nil,
        locale: Locale = .current, timeZone: TimeZone = .current
    ) -> Self? {
        if action.isRunning {
            if option?.role == .showOnComputer {
                return Self(state: .looking, line: "Waiting for your computer…")
            }
            if option?.role == .runCheck {
                return Self(state: .looking, line: "Checking your computer…")
            }
            if option?.looks == true {
                let line = doneSeenBy == .access ? "Checking your computer…" : "Looking in your bank…"
                return Self(state: .looking, line: line)
            }
        }
        guard case .succeeded(.answered(let result), _) = action else { return nil }
        if let handoff = result.computerHandoff, handoff.state != .unknown, result.doneSeen?.state != .seen {
            switch handoff.state {
            case .pending:
                return Self(state: .looking, line: result.doneSeen?.line ?? "Waiting for your computer…")
            case .shown:
                return Self(state: .waitingOnSomeone, line: result.doneSeen?.line ?? "Shown on your computer")
            case .unknown:
                break
            }
        }
        if let outcome = of(
            added: result.changed?.added, doneSeen: result.doneSeen, needs: needs)
        {
            return outcome
        }
        // Later / Not yet with a server-chosen return instant (`changed.until`): show that exact time immediately
        // ("Back <time>" / "Life asks again <time>"), since it can differ from the `askAgainAt` shown before the tap.
        if let changed = result.changed,
            changed.answer == OwnerRequestNotification.later || option?.role == .notYet || changed.answer == "not-yet",
            let line = changed.askAgainLine(now: now, locale: locale, timeZone: timeZone)
        {
            let badgeLine = line.hasSuffix(".") ? String(line.dropLast()) : line
            return Self(state: .later, line: badgeLine)
        }
        return nil
    }

    /// What the ask's header says: the live answer's outcome (`live`) while there is one, else the closed card's
    /// (`of(closed:asked:)`).
    public static func shown(live: Self?, ask: RequestThreadItem) -> Self? {
        live ?? of(closed: ask.closed, asked: ask.asked)
    }

    /// A closed card's outcome as Life's read keeps it (`RequestThreadItem.closed`, the card as asked): what a reopened page
    /// says once the live answer is gone. A withdrawn card says its withdrawal, and a closed card is never still looking,
    /// so only a step seen done carries over.
    public static func of(closed: RequestThreadItem.Closed?, asked: RequestForOwner?) -> Self? {
        guard closed?.withdrawn == nil else { return nil }
        if let run = run(closed: closed, asked: asked) { return run }
        let seen = asked?.doneSeen.flatMap { $0.state == .seen ? $0 : nil }
        return of(added: closed?.added, doneSeen: seen, needs: asked?.needs)
    }

    /// He approved an admin command that Life has not written as done: his pick shows without the success colour.
    public static func isRunNotDone(closed: RequestThreadItem.Closed?) -> Bool {
        guard let run = run(closed: closed, asked: nil) else { return false }
        return run.state != .settled
    }

    /// An admin command he approved: running until Life wrote how it ended. Never "it ran" for an error: sudo's own
    /// refusal of a command looks the same.
    private static func run(closed: RequestThreadItem.Closed?, asked: RequestForOwner?) -> Self? {
        let picked = closed?.answer?.options ?? []
        guard closed?.options?.contains(where: { $0.runsAdmin == true && picked.contains($0.id) }) == true else {
            return nil
        }
        let computer =
            asked?.needs?.compactMap(\.adminCommand).first?.computer ?? "your computer"
        guard let ran = closed?.ran else { return Self(state: .looking, line: "Running on \(computer)") }
        return switch ran.result {
        case .done: Self(state: .settled, line: "Done on \(computer)")
        case .failed: trouble("It ended with an error", ran.lastLine?.wordsOrNil)
        case .nothing: trouble("Nothing ran", ran.error?.wordsOrNil)
        case .unknown: trouble("No result yet", "It may still be running, or Life stopped")
        }
    }

    private static func trouble(_ title: String, _ detail: String?) -> Self {
        Self(
            state: .waitingOnSomeone, line: [title, detail].compactMap(\.self).joined(separator: ": "),
            title: title, detail: detail)
    }

    private static func of(
        added: AnswerResult.Outcome?, doneSeen: RequestForOwner.DoneSeen?,
        needs: [RequestForOwner.Need]?
    ) -> Self? {
        let need = { (kind: RequestForOwner.Need.Kind) in needs?.first { $0.kind == kind }?.line }
        if let added, added.error == nil, added.eventId != nil {
            let alerts = added.popupsConfirmed.map { $0 ? "Popups set" : "Check popups in Calendar" }
            let line = ["In your calendar", need(.event), alerts].compactMap(\.self).joined(separator: " · ")
            return Self(state: .settled, line: line)
        }
        guard let seen = doneSeen else { return nil }
        return switch seen.state {
        case .looking: Self(state: .looking, line: seen.line ?? "Looking…")
        case .seen: Self(state: .settled, line: seen.line ?? "Seen")
        case .notFound: Self(state: .waitingOnSomeone, line: seen.line ?? "Not seen yet. I look again")
        case .maybe: Self(state: .waitingOnSomeone, line: seen.line ?? "Is this your transfer? Tap I’ve paid")
        case .unknown: nil
        }
    }
}
