import Foundation
import LifeWire
import UIKit
import WidgetKit

/// Shares what the Home Screen widget draws (`HomeGlance`, in the app group). Reloads are budgeted (Apple: 40 to 70 a
/// day), so one is spent only when what shows now changes; a read that only confirms it is saved for the widget's own
/// next look (`HomeGlance.looksAgain`).
@MainActor
final class HomeGlancePublisher {
    /// The calendar is asked at most this often: its read goes to Google.
    private static let eventReadsEvery: TimeInterval = 10 * 60

    private var written = HomeGlance.load()
    /// What this run last reloaded the widget with, before the widget says it drew it.
    private var reloaded: HomeGlance?

    /// `change` made to `target`'s copy; another pairing's is left behind, never added to.
    func publish(for target: PairingTarget, now: Date, _ change: (inout HomeGlance) -> Void) {
        let kept = written.flatMap { $0.isFrom(target) ? $0 : nil }
        var next = kept ?? HomeGlance(for: target)
        change(&next)
        let shown = next.shown(at: now)
        let isNews = reloaded?.shown(at: now) != shown && HomeGlance.loadDrawn()?.shown(at: now) != shown
        guard isNews || next.isWorthKeeping(over: kept) else { return }
        next.save()
        written = next
        // The age of what it replaces, so his own phone tells whether an hour is the right limit.
        appEvent(
            "home_glance.published",
            [
                "ageS": kept?.cards.map { "\(Int(now.timeIntervalSince($0.readAt)))" } ?? "",
                "inFront": "\(UIApplication.shared.applicationState == .active)",
                "reloads": "\(isNews)",
            ])
        guard isNews else { return }
        reloaded = next
        WidgetCenter.shared.reloadTimelines(ofKind: HomeGlance.widgetKind)
    }

    /// The event the widget shows, for `target` only.
    func nextEvent(for target: PairingTarget?) -> HomeGlance.Event? {
        written.flatMap { $0.isFrom(target) ? $0.nextEvent?.event : nil }
    }

    func isEventDue(for target: PairingTarget, now: Date) -> Bool {
        guard let written, written.isFrom(target), let next = written.nextEvent else { return true }
        return now.timeIntervalSince(next.readAt) >= Self.eventReadsEvery
            || (next.event.map { $0.startsAt <= now } ?? false)
    }

    /// Another Life, or none: nothing of the last one stays on his Home Screen.
    func clear() {
        (written, reloaded) = (nil, nil)
        HomeGlance.clear()
        WidgetCenter.shared.reloadTimelines(ofKind: HomeGlance.widgetKind)
    }
}
