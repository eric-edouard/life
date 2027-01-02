import Foundation
import LifeWire
import LifeNavigation

/// Every step that finishes at the computer, as the page and its tile say them: what stopped, what is left, what he
/// skipped and what is done.
public struct ComputerSetup: Hashable, Sendable {
    public enum Mark: Hashable, Sendable {
        case done, left, waiting, stopped, skipped, unknown

        /// Still his to do there.
        public var isLeft: Bool { [.left, .waiting, .stopped].contains(self) }
    }

    public struct Step: Hashable, Sendable, Identifiable {
        public var id: String { step.id }
        public let step: MacStep
        public let mark: Mark
    }

    /// In Life's order. Empty: not read, or the computer said none.
    public let steps: [Step]

    /// - Parameter integrations: with them, a step whose card is red stays red here while its window is open there, when
    ///   the computer itself only says it waits.
    public init(_ view: SettingsView?, integrations: IntegrationList? = nil, now: Date = .now) {
        let red = Set(
            SettingsAlert.inOrder(isOutOfReach: false, view: view, integrations: integrations, now: now)
                .compactMap { alert -> String? in
                    guard case .computerStep(let id) = alert.fix.landing else { return nil }
                    return id
                })
        steps = (view?.macSteps ?? []).map { step in
            let listed = view?.setupStep(at: step.id)?.state
            let mark: Mark =
                switch step.status {
                case .waiting where red.contains(step.id), .needed where red.contains(step.id): .stopped
                case .waiting: .waiting
                case .broken: .stopped
                // Off by his setting leaves nothing to do there, so the computer says done of it too.
                case .done: listed == .broken ? .stopped : listed == .skipped ? .skipped : .done
                case .needed: listed == .skipped ? .skipped : listed == .broken ? .stopped : .left
                case .unknown: .unknown
                }
            return Step(step: step, mark: mark)
        }
    }

    /// What to do there, what stopped first.
    public var left: [Step] {
        steps.filter { $0.mark == .stopped } + steps.filter { [.left, .waiting].contains($0.mark) }
    }
    public var skipped: [Step] { steps.filter { $0.mark == .skipped } }
    public var unknown: [Step] { steps.filter { $0.mark == .unknown } }
    public var done: [Step] { steps.filter { $0.mark == .done } }

    /// Something worked and stopped: only that is red. What was never set up is not.
    public var hasStopped: Bool { stopped > 0 }

    /// Under the page's title.
    public var lead: String {
        guard !steps.isEmpty else { return "Unknown right now." }
        guard !left.isEmpty else {
            return unknown.isEmpty ? "Nothing left to do." : "Life can’t check \(Self.count(unknown.count))."
        }
        let still = left.count - stopped
        guard stopped > 0 else { return "\(Self.count(still)) left." }
        guard still > 0 else { return "\(stopped == 1 ? "One" : "\(stopped)") stopped working." }
        return "\(Self.count(still)) left, \(stopped == 1 ? "one" : "\(stopped)") stopped working."
    }

    /// On its tile and its row.
    public var summary: String {
        if stopped > 0 { return "\(Self.count(stopped)) stopped working" }
        if !left.isEmpty { return "\(Self.count(left.count)) left" }
        return steps.isEmpty || !unknown.isEmpty ? "Unknown" : "All set"
    }

    /// The first two that are done, under how many are.
    public var doneNames: String {
        done.prefix(2).map(\.step.label).joined(separator: ", ") + (done.count > 2 ? " and more" : "")
    }

    private var stopped: Int { steps.count { $0.mark == .stopped } }

    private static func count(_ steps: Int) -> String { steps == 1 ? "1 step" : "\(steps) steps" }
}
