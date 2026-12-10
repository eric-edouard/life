import LifeNavigation
import LifeWire
import Foundation

extension DraftLanding where Landing == NotifiedDraft {
    /// Where the tap goes on now; nil while it resolves or waits for reach (spec §9.1: a card out of reach waits too).
    /// A card the read couldn't give, gone or ended, opens as every notified card does, whose page says why.
    public func end(isCard: Bool) -> NotifiedDraft.End? {
        switch (isCard, state) {
        case (_, .landed(let to)): .to(to)
        case (true, .gone), (true, .ended): .to(.card)
        case (false, .gone): .list(line: DraftReadyNotification.handled)
        case (false, .ended(let why)): .list(line: why)
        case (_, .resolving), (_, .outOfReach): nil
        }
    }
}
