import Foundation
import LifeWire
import UIKit
import WidgetKit

/// Shares what the Home Screen widget draws (`HomeGlance`, in the app group's caches). Reloads are budgeted (Apple: 40 to
/// 70 a day), so one is spent only on news (`HomeGlance.isNews`); a read that only confirms it is kept for the widget's
/// own next look (`HomeGlance.looksAgain`).
@MainActor
final class HomeGlancePublisher {
    /// The calendar is asked at most this often: its read goes to Google.
    private static let eventReadsEvery: TimeInterval = 10 * 60

    /// What this run last reloaded the widget with, before the widget says it drew it.
    private var reloaded: HomeGlance?

    func publish(for target: PairingTarget, now: Date, _ change: (inout HomeGlance) -> Void) {
        guard let kept = HomeGlance.store.keep(for: target, now: now, reloaded: reloaded, change) else { return }
        // The age of what it replaces, so his own phone tells whether an hour is the right limit.
        appEvent(
            "home_glance.published",
            [
                "ageS": kept.lastReadAt.map { "\(Int(now.timeIntervalSince($0)))" } ?? "",
                "inFront": "\(UIApplication.shared.applicationState == .active)",
                "reloads": "\(kept.isNews)",
            ])
        guard kept.isNews else { return }
        reloaded = kept.glance
        WidgetCenter.shared.reloadTimelines(ofKind: HomeGlance.widgetKind)
    }

    /// The event the widget shows, for `target` only.
    func nextEvent(for target: PairingTarget?) -> HomeGlance.Event? { nextRead(for: target)?.event }

    func isEventDue(for target: PairingTarget, now: Date) -> Bool {
        guard let next = nextRead(for: target) else { return true }
        return now.timeIntervalSince(next.readAt) >= Self.eventReadsEvery
            || (next.event.map { $0.startsAt <= now } ?? false)
    }

    /// Another Life, or none: nothing of the last one stays on his Home Screen.
    func clear() {
        reloaded = nil
        HomeGlance.store.clear()
        WidgetCenter.shared.reloadTimelines(ofKind: HomeGlance.widgetKind)
    }

    private func nextRead(for target: PairingTarget?) -> HomeGlance.NextEvent? {
        HomeGlance.store.load().flatMap { $0.isFrom(target) ? $0.nextEvent : nil }
    }
}
