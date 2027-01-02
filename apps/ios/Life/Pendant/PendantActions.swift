import CaptureTypes
import Capture
import Incidents
import SourceStore
import SwiftUI

/// What the Pendant screen's controls do, against the stores. References and methods rather than closures, so the
/// screen compares equal to itself while nothing it shows changed.
struct PendantActions {
    let capture: CaptureStore
    var sync: SyncStore?

    /// What came of it: the condition it was for gone ("Reconnected", "Synced"), or still there. Opening iOS Settings
    /// or iOS's Bluetooth question has no answer here: the page changes with what he chose.
    func recover(_ recovery: CaptureCondition.Recovery) async -> RowState {
        switch recovery {
        case .allowBluetooth:
            await capture.askBluetooth()
            return .known
        case .openSettings:
            openAppSettings()
            return .known
        case .reconnect: await capture.reconnect()
        case .syncNow: await refresh()
        }
        let isStill = CaptureCondition.evaluate(capture.status, context: capture.context, now: .now).contains {
            $0.recovery == recovery
        }
        if isStill { return .refused("Still not fixed. Try again in a moment.") }
        return .done(recovery == .reconnect ? "Reconnected" : "Synced")
    }

    /// Settles every incident a card shows, each as its own card would.
    func resolve(_ ids: [IncidentItem.ID], _ resolution: IncidentResolution) async throws {
        try await capture.resolve(capture.openIncidents.filter { ids.contains($0.id) }, keeping: resolution)
    }

    /// His Pause switch: the pendant stops recording, or goes on.
    func setPaused(_ paused: Bool) async { paused ? await capture.pause() : await capture.resume() }

    func refresh() async {
        sync?.run()
        await capture.syncNow()
    }
}
