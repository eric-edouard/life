import LifeNavigation
import LifeThreadState
import LifeWire

/// The card a cover was opened from: answered over that cover, its page underneath goes with it.
extension OutsideThreadDoor {
    func dismissCard(_ ref: String, in cards: ThreadRequests) {
        dismissHiddenPages { isCard($0, ref: ref, in: cards) }
    }

    private func isCard(_ page: OutsideThread, ref: String, in cards: ThreadRequests) -> Bool {
        guard case .ask(let askPage) = page else { return false }
        let matches: (String) -> Bool = { candidate in
            candidate == ref || cards.latestRef(from: candidate) == ref
        }
        if let resolvedRef = cards.resolutions[askPage.id]?.ref, matches(resolvedRef) { return true }
        if cards.openRef(onTop: [askPage.id]) == ref { return true }
        switch askPage.kind {
        case .ref(let pageRef, _, _):
            return matches(pageRef)
        case .notification(_, let kept, _, _):
            guard let kept, let decoded = OwnerRequestNotification.decodeRequestForOwner(kept) else { return false }
            return matches(decoded.ref)
        case .evidence, .voices, .people:
            return false
        }
    }
}
