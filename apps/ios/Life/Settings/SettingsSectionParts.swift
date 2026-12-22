import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct SettingsSectionParts: View {
    let id: String
    let isBefore: Bool
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(CaptureStore.self) private var capture

    var body: some View {
        let view = life.settings.value
        switch (id, isBefore) {
        case ("appearance", true):
            opening(title: GlanceCopy.textAndSpacing) { .textAndSpacing }
        case ("profile", true):
            if let profile = view?.profile { ProfileRows(profile: profile, path: $path) }
        case ("ai", true):
            if let overview = view?.aiOverview {
                AIAccountsOverviewRows(overview: overview, section: "ai")
            }
        case ("agents", true):
            if let overview = view?.aiOverview {
                AIAccountsOverviewRows(overview: overview, section: "agents")
            }
            YourAgents(path: $path)
        case ("devicesAndPairing", true):
            // First on the page: where an assistant adds Life, the thing he comes here for most.
            if let view { ConnectorAddress(address: view.connectorAddress) }
        case ("pendant", false):
            // Choose the model when none is paired: the guide helps before pairing too.
            VStack(spacing: Metrics.Spacing.zero) {
                Button {
                    door.open(.pendantLightGuide)
                } label: {
                    Row(title: "Light guide", detail: "What its light means", isInList: true) { RowValue() }
                }
                .buttonStyle(.groupedRow())
                .accessibilityIdentifier("pendant.settings.lightGuide")
                if capture.hasKnownPendant {
                    Divider().padding(.leading, Metrics.gutter)
                    Button {
                        door.open(.pendantReplace)
                    } label: {
                        Row(title: "Replace this pendant", detail: "Pair a different pendant", isInList: true) {
                            RowValue()
                        }
                    }
                    .buttonStyle(.groupedRow())
                    .accessibilityIdentifier("pendant.replace")
                }
            }
            .padding(.horizontal, -Metrics.gutter)
        case ("sources", true):
            // First on the page: what Life holds from each source, read or once read.
            YourDataRows()
        case ("host", true):
            // First on the page: what his computer is doing now, and Sleep now.
            if let power = view?.hostPower { HostPowerRows(power: power) }
            if let unlock = view?.hostUnlock, view?.setting("host.unlockFromPhone")?.value == .bool(true) {
                HostUnlockRows(unlock: unlock)
            }
        case ("devicesAndPairing", false):
            if let view { PairedApps(apps: view.pairedApps) }
        default:
            EmptyView()
        }
    }

    /// One row pushing its page.
    private func opening(title: String, detail: String? = nil, _ page: () -> SettingsPath) -> some View {
        SettingsLink(value: page()) {
            Row(title: title, detail: detail, isInList: true) { RowValue() }
        }
        .buttonStyle(.groupedRow())
        .padding(.horizontal, -Metrics.gutter)
    }
}
