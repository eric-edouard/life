import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Mac pendant state for `PendantButton`: server-reported `"pendant"` integration from `IntegrationList`.
struct PendantButtonStatus: DynamicProperty {
    @Environment(ReadStore<IntegrationList>.self) private var integrations

    var integration: Integration? { integrations.value?.integration("pendant") }

    /// Hidden when no pendant integration is configured/paired (matching iPhone's `onboarding.pendantState == .paired`).
    var isAvailable: Bool {
        guard let integration else { return false }
        if integration.state == .off || integration.state == .waitingOnUser { return false }
        return !integration.requirements.contains { $0.kind == "device" && $0.done == false }
    }

    var dotColor: Color? {
        switch integration?.state {
        case .working: Palette.ok
        case .broken: Palette.flag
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
