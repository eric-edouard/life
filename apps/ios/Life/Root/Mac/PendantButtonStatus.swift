import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Mac pendant state for `PendantButton`: server-reported `"pendant"` integration from `IntegrationList`.
struct PendantButtonStatus: DynamicProperty {
    @Environment(ReadStore<IntegrationList>.self) private var integrations

    var integration: Integration? { integrations.value?.integration("pendant") }

    /// Shown whenever a pendant device is paired (mirroring the server's `isPendantPaired`).
    var isAvailable: Bool {
        guard let integration, integration.state != .off else { return false }
        return integration.requirements.contains {
            $0.kind == "device" && $0.what == "pendant" && $0.done == true
        }
    }

    var dotColor: Color? {
        switch integration?.state {
        case .working: Palette.ok
        case .broken, .waitingOnUser: Palette.flag
        default: nil
        }
    }

    var statusText: String {
        switch integration?.state {
        case .working: "Working"
        case .broken: "Needs attention"
        case .connecting: "Connecting"
        case .waitingOnUser: "Waiting for setup"
        case .off: "Off"
        default: "Unknown"
        }
    }

    var isBroken: Bool { integration?.state == .broken }
    var accessibilityLabel: String { "Pendant, \(statusText)" }
}
