import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How this phone reaches the computer: whether it works, his two settings for it, each connection's own checks, and
/// what else connects.
struct ComputerConnectionPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: "Connection", question: "How this phone reaches Life", ask: .computer) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                RemindAgain(ids: ["outOfReach", "offline"], about: "When it can’t be reached")
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if let remote = view?.setting("connector.origin") {
                        SettingsRowButton(title: remote.label, detail: remote.now, id: AID.settingsRow(remote.key)) {
                            door.openSetting(remote)
                        }
                    }
                    if let connector = view?.setting("connector") {
                        SettingsLiveSwitch(setting: connector, detail: "Turning it off disconnects this phone too")
                    }
                    ForEach(view?.macSteps(in: "devicesAndPairing") ?? []) { ComputerStepRow(step: $0) }
                }
                ForEach(connections) { connection in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        SettingsGroupTitle(title: connection.name)
                        ConnectionPage(connection: connection) { door.openSettings(.phone(.pair)) }
                    }
                }
                if let view {
                    ConnectorAddress(address: view.connectorAddress)
                    let apps = ConnectedAppsPage.grouped(view.pairedApps).count
                    SettingsRowButton(
                        title: "Connected apps", detail: apps == 0 ? "None" : apps == 1 ? "1 app" : "\(apps) apps",
                        id: AID.settingsSection("privacy.connectedApps")
                    ) { door.openSettings(.privacy(.connectedApps)) }
                }
            }
        }
        .notesOpening(.connection)
        .task { await life.refreshSettings() }
    }

    /// Life and the pendant's server, the one that doesn't answer first.
    private var connections: [Connection] {
        life.link.mark.glyph != .flag && sync.link.mark.glyph == .flag ? [.server, .life] : [.life, .server]
    }
}
