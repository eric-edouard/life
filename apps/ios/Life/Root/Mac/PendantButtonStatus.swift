import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Mac pendant state for `PendantButton`: server-reported `"pendant"` integration from `IntegrationList`.
struct PendantButtonStatus: DynamicProperty {
    @Environment(ReadStore<IntegrationList>.self) private var integrations

    var integration: Integration? { integrations.value?.integration("pendant") }

    /// Shown whenever a pendant device is paired (including `.waitingOnUser` when the voice server needs attention).
    var isAvailable: Bool {
        guard let integration, integration.state != .off else { return false }
        if let device = integration.requirements.first(where: { $0.kind == "device" }) {
            return device.done
        }
        return integration.state != .waitingOnUser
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
