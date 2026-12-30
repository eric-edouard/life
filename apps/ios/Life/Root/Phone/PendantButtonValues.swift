import Incidents
import LifeThreadState
import LifeUI
import ServerAPI
import SwiftUI

/// Phone pendant state for `PendantButton`: live `CaptureStore`, `ReportedPendantStore` and `LifeThread.heyLifeBeforeEntry`.
struct PendantButtonValues: DynamicProperty {
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeThread.self) private var thread
    @Environment(ReportedPendantStore.self) private var reported

    private var place: ReportedPendant.Place {
        reported.place(isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant)
    }

    var isAvailable: Bool {
        switch place {
        case .here, .elsewhere: true
        case .none: false
        }
    }

    var status: PendantButtonStatus {
        switch place {
        case .elsewhere:
            reported.status
        case .here, .none:
            .init(isRecording: capture.isRecording, isListening: thread.heyLifeBeforeEntry != nil)
        }
    }
}
