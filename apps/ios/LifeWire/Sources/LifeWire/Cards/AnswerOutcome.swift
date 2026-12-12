/// What his answer did, as the ask's header says it until Life's next read: Life's own words first, the phone's only
/// where Life gave none (`RequestForOwner.DoneSeen.line`).
public struct AnswerOutcome: Sendable, Equatable {
    public enum State: Sendable, Equatable { case looking, settled, running, waitingOnSomeone }

    public let state: State
    public let line: String

    /// Nil while the answer neither looks for a step done nor ended with something to say.
    public static func of(
        _ action: ActionState<ActionProof>, option: RequestForOwner.Option?, needs: [RequestForOwner.Need]?,
        doneSeenBy: RequestForOwner.DoneSeenBy? = nil
    ) -> Self? {
        if action.isRunning, option?.looks == true {
            let line = doneSeenBy == .access ? "Checking your computer…" : "Looking in your bank…"
            return Self(state: .looking, line: line)
        }
        guard case .succeeded(.answered(let result), _) = action else { return nil }
        return of(added: result.changed?.added, ran: result.changed?.ran, doneSeen: result.doneSeen, needs: needs)
    }

    /// What the ask's header says: the live answer's outcome (`live`) while there is one, else the closed card's
    /// (`of(closed:asked:)`). A paid run's "Running" holds only until Life's read says its turn on the answer ended: while
    /// the ask reads under way, or before the read with his answer lands; once it reads otherwise, its own state shows.
    public static func shown(live: Self?, ask: RequestThreadItem) -> Self? {
        let outcome = live ?? of(closed: ask.closed, asked: ask.asked)
        guard outcome?.state == .running else { return outcome }
        return switch ask.state {
        case .needsYou, .unknown, .underWay: outcome
        case .later, .waitingOnSomeone, .settled, .outdated: nil
        }
    }

    /// A closed card's outcome as Life's read keeps it (`RequestThreadItem.closed`, the card as asked): what a reopened page
    /// says once the live answer is gone. A withdrawn card says its withdrawal, and a closed card is never still looking,
    /// so only a step seen done carries over.
    public static func of(closed: RequestThreadItem.Closed?, asked: RequestForOwner?) -> Self? {
        guard closed?.withdrawn == nil else { return nil }
        let seen = asked?.doneSeen.flatMap { $0.state == .seen ? $0 : nil }
        return of(added: closed?.added, ran: closed?.ran, doneSeen: seen, needs: asked?.needs)
    }

    private static func of(
        added: AnswerResult.Outcome?, ran: AnswerResult.Outcome?, doneSeen: RequestForOwner.DoneSeen?,
        needs: [RequestForOwner.Need]?
    ) -> Self? {
        let need = { (kind: RequestForOwner.Need.Kind) in needs?.first { $0.kind == kind }?.line }
        if let added, added.error == nil {
            let line = ["In your calendar", need(.event)].compactMap(\.self).joined(separator: " · ")
            return Self(state: .settled, line: line)
        }
        if let ran, ran.error == nil {
            return Self(state: .running, line: need(.apify).map { "Running · \($0)" } ?? "Running")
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
