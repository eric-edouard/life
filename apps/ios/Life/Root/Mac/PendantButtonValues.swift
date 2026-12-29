import Incidents
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Mac pendant state for `PendantButton`: server-reported `"pendant"` integration from `IntegrationList`.
struct PendantButtonValues: DynamicProperty {
    @Environment(ReadStore<IntegrationList>.self) private var integrations

    var integration: Integration? { integrations.value?.integration("pendant") }

    /// Shown whenever a pendant device is paired (mirroring the server's `isPendantPaired`).
    var isAvailable: Bool {
        guard let integration, integration.state != .off else { return false }
        return integration.requirements.contains {
            $0.kind == "device" && $0.what == "pendant" && $0.done == true
        }
    }

    @Environment(ReportedPendantStore.self) private var pendant: ReportedPendantStore?
    var status: PendantButtonStatus {
        pendant?.status ?? .unknown
    }
}
