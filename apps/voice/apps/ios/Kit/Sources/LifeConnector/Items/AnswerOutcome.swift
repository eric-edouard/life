import Foundation

/// What his answer did, as the ask's header says it until Life's next read: Life's own words first, the phone's only
/// where Life gave none (`Decision.DoneSeen.line`).
public struct AnswerOutcome: Sendable, Equatable {
    public enum State: Sendable, Equatable { case looking, settled, running, waitingOnSomeone }

    public let state: State
    public let line: String

    /// Nil while the answer neither looks for a step done nor ended with something to say.
    public static func of(
        _ action: ActionState<ActionProof>, option: Decision.Option?, needs: [Decision.Need]?,
        doneSeenBy: Decision.DoneSeenBy? = nil
    ) -> Self? {
        if action.isRunning, option?.looks == true {
            let line = doneSeenBy == .access ? "Checking your computer…" : "Looking in your bank…"
            return Self(state: .looking, line: line)
        }
        guard case .succeeded(.answered(let result), _) = action else { return nil }
        let need = { (kind: Decision.Need.Kind) in needs?.first { $0.kind == kind }?.line }
        if let added = result.changed?.added, added.error == nil {
            let line = ["In your calendar", need(.event)].compactMap(\.self).joined(separator: " · ")
            return Self(state: .settled, line: line)
        }
        if let ran = result.changed?.ran, ran.error == nil {
            return Self(state: .running, line: need(.apify).map { "Running · \($0)" } ?? "Running")
        }
        guard let seen = result.doneSeen else { return nil }
        return switch seen.state {
        case .looking: Self(state: .looking, line: seen.line ?? "Looking…")
        case .seen: Self(state: .settled, line: seen.line ?? "Seen")
        case .notFound: Self(state: .waitingOnSomeone, line: seen.line ?? "Not seen yet. I look again")
        case .maybe: Self(state: .waitingOnSomeone, line: seen.line ?? "Is this your transfer? Tap I've paid")
        case .unknown: nil
        }
    }
}
