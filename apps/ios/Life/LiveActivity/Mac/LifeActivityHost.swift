import Foundation
import Glance

/// Refuse at the existing ActivityKit boundary so an ask never adopts a nonexistent activity.
final class LifeActivityHost {
    enum Gone { case dismissedByHim, ended, replaced }
    enum Event {
        case appeared(LifeActivityState)
        case pushed(LifeActivityState)
        case gone(UUID, Gone)
    }
    enum Start { case started, adopted(LifeActivityState), refused }

    var onEvent: [(Event) -> Void] = []
    var sendToken: (@MainActor (String, UUID?) async -> Void)?
    var clearTokens: (@MainActor () async -> Void)?
    func registrationTokens() -> [(askId: UUID?, hex: String)]? { [] }
    var showing: UUID? { nil }
    var live: [LifeActivityState] { [] }

    func start(_: UUID, _: LifeActivityState.Lead) -> Start { .refused }
    func update(_: UUID, _: LifeActivityState.Lead) {}
    func end(_: UUID, _: LifeActivityState.Lead?, stays _: TimeInterval?) {}
    func endAll(except _: UUID?) {}
}
